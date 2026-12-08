// Entrada única de mensagens de clientes (WhatsApp e simulador).
// Idempotência: InboundEvent(provider, externalId) é único. Um reenvio do webhook
// bate na constraint e é descartado antes de criar mensagem, lead ou agendamento.

import { Prisma, type ChannelKind } from "@prisma/client";
import { buildTurnContext } from "../agent/context";
import { runAgentTurn, runExclusive, sendAgentMessage, type TurnResult } from "../agent/runtime";
import { prisma } from "../db";
import { logEvent } from "../logs";
import { now } from "../time";
import { errorMessage } from "../util";
import { OPT_OUT_REPLY, cancelFollowUps, isOptOut } from "./followup";
import { requestHandoff } from "./handoff";
import { supersedeQueuedReplies } from "./outbox";
import { ensureLead } from "./pipeline";

const LOOP_LIMIT = Number(process.env.ANTI_LOOP_MAX_REPLIES ?? 10);
const LOOP_WINDOW_MIN = Number(process.env.ANTI_LOOP_WINDOW_MINUTES ?? 2);

/** Espera o cliente terminar de escrever. true = chegou mensagem mais nova durante a espera. */
async function customerStillTyping(conversationId: string, messageId: string): Promise<boolean> {
  const wait = Number(process.env.HUMANIZE_DEBOUNCE_MS ?? 4000);
  if (!(wait > 0)) return false;
  await new Promise((r) => setTimeout(r, wait));
  const latest = await prisma.message.findFirst({
    where: { conversationId, role: "CUSTOMER" },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  return !!latest && latest.id !== messageId;
}

/** Já houve respostas demais do agente nesta conversa na janela recente? */
async function looksLikeBotLoop(conversationId: string): Promise<boolean> {
  const since = new Date(now().getTime() - LOOP_WINDOW_MIN * 60_000);
  const replies = await prisma.message.count({ where: { conversationId, role: "AGENT", createdAt: { gte: since } } });
  return replies >= LOOP_LIMIT;
}

export interface InboundInput {
  provider: "evolution" | "waha" | "meta" | "simulator";
  externalId: string;
  companyId: string;
  agentId: string;
  channel: ChannelKind;
  channelAccountId?: string | null;
  phone: string;
  name?: string | null;
  /** id do chat no WhatsApp não oficial, para responder no mesmo chat */
  waChatId?: string | null;
  text: string;
  payload?: unknown;
}

export type InboundResult =
  | { status: "duplicate" }
  | { status: "paused" }
  | { status: "processed"; conversationId: string; turn: TurnResult };

/** Chave geral: WHATSAPP_PAUSED=true desliga o atendimento automático no WhatsApp (o simulador segue). */
export const whatsappPaused = () => process.env.WHATSAPP_PAUSED === "true";

export async function receiveInbound(input: InboundInput): Promise<InboundResult> {
  if (input.channel === "WHATSAPP" && whatsappPaused()) return { status: "paused" };
  let eventId: string;
  try {
    const ev = await prisma.inboundEvent.create({
      data: {
        provider: input.provider,
        externalId: input.externalId,
        companyId: input.companyId,
        payload: (input.payload ?? { text: input.text }) as Prisma.InputJsonValue,
      },
    });
    eventId = ev.id;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      await logEvent({
        companyId: input.companyId,
        level: "info",
        source: `webhook:${input.provider}`,
        message: `Mensagem duplicada ignorada (${input.externalId})`,
      });
      return { status: "duplicate" };
    }
    throw err;
  }

  try {
    const contact = await prisma.contact.upsert({
      where: { companyId_phone: { companyId: input.companyId, phone: input.phone } },
      create: { companyId: input.companyId, phone: input.phone, name: input.name ?? null, waChatId: input.waChatId ?? null },
      update: { ...(input.name ? { name: input.name } : {}), ...(input.waChatId ? { waChatId: input.waChatId } : {}) },
    });

    // A conversa aberta continua com quem estiver atendendo (o time passa a conversa
    // entre agentes); uma conversa nova começa pelo agente de entrada do canal.
    let conversation = await prisma.conversation.findFirst({
      where: {
        companyId: input.companyId,
        contactId: contact.id,
        channel: input.channel,
        status: { not: "CLOSED" },
      },
      orderBy: { lastMessageAt: "desc" },
    });
    if (!conversation) {
      conversation = await prisma.conversation.create({
        data: {
          companyId: input.companyId,
          agentId: input.agentId,
          contactId: contact.id,
          channel: input.channel,
          channelAccountId: input.channelAccountId ?? null,
          isTest: input.channel === "SIMULATOR",
        },
      });
    }

    const [agent, unit] = await Promise.all([
      prisma.agent.findUniqueOrThrow({ where: { id: conversation.agentId } }),
      conversation.unitId ? prisma.unit.findUnique({ where: { id: conversation.unitId } }) : null,
    ]);
    const customerMsg = await prisma.message.create({
      data: {
        companyId: input.companyId,
        conversationId: conversation.id,
        role: "CUSTOMER",
        text: input.text,
        externalId: input.externalId,
        // Contexto congelado no momento da mensagem (o histórico do modelo só cresce no fim)
        data: { ctx: buildTurnContext({ timezone: agent.timezone, unitName: unit?.name, profileName: contact.name }) },
      },
    });
    // A resposta sai pela conta que recebeu a mensagem (ex.: o número trocou de Evolution para WAHA)
    await prisma.conversation.update({
      where: { id: conversation.id },
      data: { lastMessageAt: now(), ...(input.channelAccountId ? { channelAccountId: input.channelAccountId } : {}) },
    });
    await cancelFollowUps(conversation.id, "cliente respondeu");
    await ensureLead({
      companyId: input.companyId,
      contactId: contact.id,
      conversationId: conversation.id,
      phone: contact.phone,
      name: contact.name,
      source: input.provider === "simulator" ? "simulador" : "whatsapp",
    });

    const convId = conversation.id;
    let turn: TurnResult;
    if (isOptOut(input.text)) {
      // Opt-out é regra do backend, não depende do modelo.
      await prisma.contact.update({ where: { id: contact.id }, data: { optedOutAt: now() } });
      await logEvent({
        companyId: input.companyId,
        conversationId: convId,
        level: "info",
        source: "followup",
        message: "Cliente pediu para não receber mensagens de acompanhamento",
      });
      await sendAgentMessage(convId, input.companyId, OPT_OUT_REPLY, { agentId: agent.id, agentName: agent.name, kind: "optout" });
      turn = { outcome: "replied", reply: OPT_OUT_REPLY };
    } else if (input.channel !== "SIMULATOR" && (await customerStillTyping(convId, customerMsg.id))) {
      // O cliente mandou outra mensagem logo em seguida: quem responde é o turno da última,
      // que já vê todas no histórico. Uma resposta só, como uma pessoa faria.
      turn = { outcome: "grouped" };
    } else if (input.channel !== "SIMULATOR" && (await looksLikeBotLoop(convId))) {
      // Muitas mensagens em pouco tempo: provável robô do outro lado. Responder alimentaria um
      // loop robô↔robô (risco de bloqueio do número). Pausa o agente e chama um humano.
      await requestHandoff({
        companyId: input.companyId,
        conversationId: convId,
        reason: "Possível robô do outro lado: muitas mensagens seguidas em pouco tempo",
        summary: `Pausado automaticamente: mais de ${LOOP_LIMIT} respostas do agente em ${LOOP_WINDOW_MIN} minutos.`,
        nextStep: "Verificar se é uma pessoa. Se for, devolver a conversa para o agente.",
      });
      await logEvent({ companyId: input.companyId, conversationId: convId, level: "warn", source: "anti-loop", message: "Agente pausado: possível conversa com outro robô" });
      turn = { outcome: "paused" };
    } else {
      turn = await runExclusive(convId, async () => {
        // Resposta anterior ainda na fila: ficou velha, o turno novo responde tudo junto
        const canceled = await supersedeQueuedReplies(convId);
        if (canceled) {
          await logEvent({ companyId: input.companyId, conversationId: convId, level: "info", source: "outbox", message: `Resposta na fila descartada: o cliente escreveu de novo antes do envio (${canceled})` });
        }
        return runAgentTurn(convId);
      });
    }
    await prisma.inboundEvent.update({
      where: { id: eventId },
      data: { status: "PROCESSED", processedAt: now() },
    });
    return { status: "processed", conversationId: convId, turn };
  } catch (err) {
    await prisma.inboundEvent.update({ where: { id: eventId }, data: { status: "FAILED", error: errorMessage(err) } });
    await logEvent({
      companyId: input.companyId,
      level: "error",
      source: `inbound:${input.provider}`,
      message: errorMessage(err),
    });
    throw err;
  }
}
