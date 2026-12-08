// Worker da fila de envio do WhatsApp não oficial (WAHA / Evolution).
//
// Regras, por número de WhatsApp (ChannelAccount):
//  - nunca dois envios ao mesmo tempo: o worker pega uma trava no banco (sendingUntil) e só
//    então envia, um item por vez. Vale também com várias instâncias do servidor;
//  - uma pessoa por vez: entre o fim de uma resposta e o início da resposta para OUTRA pessoa,
//    espera pelo menos OUTBOX_GAP_SECONDS (padrão 45 s). Balões e respostas seguidas para a
//    mesma pessoa não esperam esse intervalo;
//  - ordem de chegada: quem entrou primeiro na fila é atendido primeiro, ninguém fica para trás;
//  - falha no envio: tenta de novo até 3 vezes (10 s, 1 min) antes de marcar a mensagem como falha.

import type { ChannelAccount, OutboundMessage } from "@prisma/client";
import { sendNow } from "../channels/send";
import { prisma } from "../db";
import { logEvent } from "../logs";
import { now } from "../time";
import { errorMessage } from "../util";

export const gapMs = () => Number(process.env.OUTBOX_GAP_SECONDS ?? 45) * 1000;
/** Tempo máximo da trava; renovado a cada item. Maior que o envio mais longo (4 balões ≈ 50 s). */
const LEASE_MS = 3 * 60_000;
const MAX_ATTEMPTS = 3;
const RETRY_MS = [10_000, 60_000];

export type OutboxSender = (account: ChannelAccount, item: OutboundMessage) => Promise<void>;

const defaultSender: OutboxSender = (account, item) => sendNow(account, item.chatKey, item.text, { humanize: item.humanize });

export interface OutboxRun {
  sent: number;
  failed: number;
  retried: number;
  /** itens esperando o intervalo entre pessoas */
  waiting: number;
}

async function claim(accountId: string): Promise<boolean> {
  const t = now();
  const res = await prisma.channelAccount.updateMany({
    where: { id: accountId, OR: [{ sendingUntil: null }, { sendingUntil: { lt: t } }] },
    data: { sendingUntil: new Date(t.getTime() + LEASE_MS) },
  });
  return res.count === 1;
}

async function release(accountId: string) {
  await prisma.channelAccount.update({ where: { id: accountId }, data: { sendingUntil: null } });
}

async function setDelivery(item: OutboundMessage, delivery: string) {
  if (item.messageId) await prisma.message.updateMany({ where: { id: item.messageId }, data: { delivery } });
}

/** Envia o que estiver liberado na fila de um número. Retorna quando a fila esvazia ou precisa esperar. */
async function drainAccount(account: ChannelAccount, send: OutboxSender, run: OutboxRun) {
  // item preso em SENDING (servidor caiu no meio do envio) volta para a fila
  await prisma.outboundMessage.updateMany({
    where: { channelAccountId: account.id, status: "SENDING", startedAt: { lt: new Date(now().getTime() - LEASE_MS) } },
    data: { status: "QUEUED" },
  });

  for (;;) {
    const head = await prisma.outboundMessage.findFirst({
      where: { channelAccountId: account.id, status: "QUEUED" },
      orderBy: { createdAt: "asc" },
    });
    if (!head) return;
    if (head.availableAt > now()) return; // aguardando nova tentativa: a ordem da fila é mantida

    const last = await prisma.outboundMessage.findFirst({
      where: { channelAccountId: account.id, sentAt: { not: null } },
      orderBy: { sentAt: "desc" },
      select: { chatKey: true, sentAt: true },
    });
    if (last?.sentAt && last.chatKey !== head.chatKey && now().getTime() - last.sentAt.getTime() < gapMs()) {
      run.waiting++;
      return; // outra pessoa: espera completar o intervalo
    }

    await prisma.channelAccount.update({ where: { id: account.id }, data: { sendingUntil: new Date(now().getTime() + LEASE_MS) } });
    const claimed = await prisma.outboundMessage.updateMany({
      where: { id: head.id, status: "QUEUED" },
      data: { status: "SENDING", startedAt: now(), attempts: { increment: 1 } },
    });
    if (claimed.count === 0) continue; // descartada no meio do caminho
    try {
      await send(account, head);
      await prisma.outboundMessage.update({ where: { id: head.id }, data: { status: "SENT", sentAt: now(), error: null } });
      await setDelivery(head, "SENT");
      run.sent++;
    } catch (err) {
      const attempts = head.attempts + 1;
      const final = attempts >= MAX_ATTEMPTS;
      await prisma.outboundMessage.update({
        where: { id: head.id },
        data: {
          status: final ? "FAILED" : "QUEUED",
          error: errorMessage(err).slice(0, 500),
          // tentativa conta como "envio" para o intervalo entre pessoas (nada de rajadas)
          sentAt: now(),
          availableAt: final ? undefined : new Date(now().getTime() + RETRY_MS[attempts - 1]),
        },
      });
      await logEvent({
        companyId: head.companyId,
        conversationId: head.conversationId,
        level: final ? "error" : "warn",
        source: "outbox",
        message: `${final ? "Falha ao enviar" : `Envio falhou (tentativa ${attempts}), tentando de novo`}: ${errorMessage(err)}`,
      });
      if (final) {
        await setDelivery(head, "FAILED");
        run.failed++;
      } else {
        run.retried++;
        return;
      }
    }
  }
}

/**
 * Uma rodada do worker: para cada número com fila, pega a trava e envia o que estiver liberado.
 * Números diferentes não se bloqueiam entre si.
 */
export async function processOutbox(opts: { send?: OutboxSender; accountId?: string } = {}): Promise<OutboxRun> {
  const send = opts.send ?? defaultSender;
  const run: OutboxRun = { sent: 0, failed: 0, retried: 0, waiting: 0 };
  if (process.env.WHATSAPP_PAUSED === "true") return run; // pausado: a fila espera
  const pending = await prisma.outboundMessage.findMany({
    where: { status: "QUEUED", ...(opts.accountId ? { channelAccountId: opts.accountId } : {}) },
    distinct: ["channelAccountId"],
    select: { channelAccountId: true },
  });
  await Promise.all(
    pending.map(async ({ channelAccountId }) => {
      const account = await prisma.channelAccount.findUnique({ where: { id: channelAccountId } });
      if (!account?.active) return; // canal desativado: a fila espera
      if (!(await claim(account.id))) return; // outro worker já está enviando por este número
      try {
        await drainAccount(account, send, run);
      } finally {
        await release(account.id);
      }
    }),
  );
  return run;
}

/**
 * O cliente escreveu de novo antes de a resposta anterior do agente sair (ex.: ela esperava o
 * intervalo entre pessoas). Essa resposta ficou velha: é descartada e o próximo turno responde
 * tudo de uma vez. Só descarta o que ainda não começou a sair (nenhuma tentativa) e nunca
 * mensagens do atendente humano.
 */
export async function supersedeQueuedReplies(conversationId: string): Promise<number> {
  const items = await prisma.outboundMessage.findMany({
    where: { conversationId, status: "QUEUED", attempts: 0, messageId: { not: null } },
    select: { id: true, messageId: true },
  });
  if (!items.length) return 0;
  const agentMsgs = new Set(
    (await prisma.message.findMany({ where: { id: { in: items.map((i) => i.messageId!) }, role: "AGENT" }, select: { id: true } })).map((m) => m.id),
  );
  let canceled = 0;
  for (const item of items) {
    if (!agentMsgs.has(item.messageId!)) continue;
    const res = await prisma.outboundMessage.updateMany({ where: { id: item.id, status: "QUEUED", attempts: 0 }, data: { status: "CANCELED" } });
    if (res.count === 1) {
      await prisma.message.update({ where: { id: item.messageId! }, data: { delivery: "CANCELED" } });
      canceled++;
    }
  }
  return canceled;
}

/** Resumo da fila de um número, para o painel. */
export async function outboxSummary(channelAccountId: string) {
  const [queued, last] = await Promise.all([
    prisma.outboundMessage.count({ where: { channelAccountId, status: { in: ["QUEUED", "SENDING"] } } }),
    prisma.outboundMessage.findFirst({ where: { channelAccountId, sentAt: { not: null } }, orderBy: { sentAt: "desc" }, select: { sentAt: true } }),
  ]);
  return { queued, lastSentAt: last?.sentAt ?? null, gapSeconds: gapMs() / 1000 };
}
