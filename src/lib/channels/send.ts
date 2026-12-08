import type { ChannelAccount } from "@prisma/client";
import { prisma } from "../db";
import { logEvent } from "../logs";
import { now } from "../time";
import { errorMessage } from "../util";
import { sendEvolutionText } from "./evolution";
import { sendMetaTemplate, sendMetaText } from "./meta";
import { sendWahaText } from "./waha";

type Template = { name: string; language?: string; params?: string[] };

/** Canais não oficiais (um número de WhatsApp pareado): passam pela fila com intervalo entre pessoas. */
export function usesOutbox(account: Pick<ChannelAccount, "provider">): boolean {
  return (account.provider === "WAHA" || account.provider === "EVOLUTION") && process.env.OUTBOX !== "false";
}

/** Destino no canal: id do chat na WAHA (pode ser @lid) ou telefone na Evolution. */
export function chatKeyOf(account: Pick<ChannelAccount, "provider">, contact: { phone: string; waChatId: string | null }) {
  return account.provider === "WAHA" ? (contact.waChatId ?? `${contact.phone}@c.us`) : contact.phone;
}

/** Envio direto pelo canal (usado pelo worker da fila e pela API oficial). */
export async function sendNow(
  account: Pick<ChannelAccount, "provider" | "externalId">,
  chatKey: string,
  text: string,
  opts: { humanize?: boolean; template?: Template | null } = {},
): Promise<void> {
  if (account.provider === "EVOLUTION") await sendEvolutionText(account.externalId, chatKey, text, opts);
  else if (account.provider === "WAHA") await sendWahaText(account.externalId, chatKey, text, opts);
  else if (opts.template) await sendMetaTemplate(account.externalId, chatKey, opts.template);
  else await sendMetaText(account.externalId, chatKey, text);
}

/**
 * Entrega uma mensagem ao cliente pelo canal da conversa. Retorna SIMULATED | QUEUED | SENT | FAILED.
 * WAHA/Evolution: entra na fila do número (worker em outbox.ts) e volta QUEUED na hora.
 * Com template: a API oficial (Meta) envia o template aprovado; Evolution e WAHA enviam o texto.
 */
export async function deliver(
  conversationId: string,
  text: string,
  template?: Template | null,
  /** humanize=false: mensagem de atendente humano, enviada como foi escrita, sem simular digitação */
  opts: { humanize?: boolean; messageId?: string } = {},
): Promise<string> {
  const conv = await prisma.conversation.findUniqueOrThrow({
    where: { id: conversationId },
    include: { contact: true },
  });
  if (conv.channel === "SIMULATOR") return "SIMULATED";
  // WhatsApp pausado (WHATSAPP_PAUSED=true): nada sai, nem resposta, nem follow-up, nem mensagem de atendente
  if (process.env.WHATSAPP_PAUSED === "true") return "PAUSED";

  try {
    const account = conv.channelAccountId
      ? await prisma.channelAccount.findFirst({ where: { id: conv.channelAccountId, companyId: conv.companyId } })
      : null;
    if (!account) throw new Error("Conversa sem conta de canal");
    const chatKey = account.provider === "META_CLOUD" ? conv.contact.phone : chatKeyOf(account, conv.contact);
    if (usesOutbox(account)) {
      await prisma.outboundMessage.create({
        data: {
          companyId: conv.companyId,
          channelAccountId: account.id,
          conversationId,
          messageId: opts.messageId ?? null,
          chatKey,
          text,
          humanize: opts.humanize !== false,
          availableAt: now(), // relógio do app (não o do banco): a fila e os testes usam o mesmo tempo
        },
      });
      return "QUEUED";
    }
    await sendNow(account, chatKey, text, { humanize: opts.humanize, template });
    return "SENT";
  } catch (err) {
    await logEvent({
      companyId: conv.companyId,
      conversationId,
      level: "error",
      source: "channel",
      message: `Falha ao enviar mensagem: ${errorMessage(err)}`,
    });
    return "FAILED";
  }
}
