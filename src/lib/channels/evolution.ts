// WhatsApp via Evolution API v2 (número de teste conectado por QR Code).
import { sendHumanized } from "./humanize";

import { normalizePhone } from "../util";

export interface ParsedInbound {
  externalId: string;
  phone: string;
  name: string | null;
  text: string;
}

interface EvolutionKey {
  id?: string;
  remoteJid?: string;
  remoteJidAlt?: string;
  senderPn?: string;
  fromMe?: boolean;
}

interface EvolutionMessageData {
  key?: EvolutionKey;
  pushName?: string;
  message?: Record<string, any>;
  messageType?: string;
}

export function isMessageUpsert(event: unknown): boolean {
  return typeof event === "string" && event.toLowerCase().replace("_", ".") === "messages.upsert";
}

function extractText(message: Record<string, any> | undefined, messageType?: string): string | null {
  if (!message) return null;
  const text =
    message.conversation ??
    message.extendedTextMessage?.text ??
    message.imageMessage?.caption ??
    message.videoMessage?.caption ??
    message.buttonsResponseMessage?.selectedDisplayText ??
    message.listResponseMessage?.title ??
    message.templateButtonReplyMessage?.selectedDisplayText;
  if (typeof text === "string" && text.trim()) return text.trim();
  if (messageType) return `[${messageType} recebido: a agente só entende texto por enquanto]`;
  return null;
}

function jidToPhone(key: EvolutionKey): string | null {
  const candidates = [key.remoteJid, key.remoteJidAlt, key.senderPn].filter(Boolean) as string[];
  for (const jid of candidates) {
    if (!jid.endsWith("@s.whatsapp.net")) continue; // ignora @g.us (grupos), @lid, status@broadcast
    const phone = normalizePhone(jid.split("@")[0]);
    if (phone) return phone;
  }
  return null;
}

/** Extrai as mensagens de clientes de um evento messages.upsert. Ignora enviadas pelo próprio número e grupos. */
export function parseEvolutionMessages(body: { data?: unknown }): ParsedInbound[] {
  const list = (Array.isArray(body.data) ? body.data : [body.data]) as EvolutionMessageData[];
  const out: ParsedInbound[] = [];
  for (const item of list) {
    const key = item?.key;
    if (!key?.id || key.fromMe) continue;
    const phone = jidToPhone(key);
    const text = extractText(item.message, item.messageType);
    if (!phone || !text) continue;
    out.push({ externalId: key.id, phone, name: item.pushName ?? null, text });
  }
  return out;
}

/** Tempo de "digitando" proporcional ao tamanho da resposta (1,2 s a 6 s). EVOLUTION_TYPING_DELAY=false desliga. */

/** Markdown comum dos modelos → formatação do WhatsApp (**negrito** → *negrito*, títulos # → *título*). */
export function toWhatsAppFormat(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/__(.+?)__/g, "_$1_")
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*");
}

export async function sendEvolutionText(
  instance: string,
  phone: string,
  raw: string,
  opts: { humanize?: boolean } = {},
): Promise<void> {
  const text = toWhatsAppFormat(raw);
  const base = process.env.EVOLUTION_API_URL;
  const apikey = process.env.EVOLUTION_API_KEY;
  if (!base || !apikey) throw new Error("EVOLUTION_API_URL/EVOLUTION_API_KEY não configurados");
  const send = async (bubble: string, delay: number) => {
    const res = await fetch(`${base.replace(/\/$/, "")}/message/sendText/${encodeURIComponent(instance)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey },
      // "delay": a Evolution mostra "digitando..." por esse tempo antes de enviar o balão
      body: JSON.stringify({ number: phone, text: bubble, delay }),
      signal: AbortSignal.timeout(delay + 20_000),
    });
    if (!res.ok) throw new Error(`Evolution respondeu ${res.status}: ${(await res.text()).slice(0, 300)}`);
  };
  if (opts.humanize === false) return send(text, 0);
  await sendHumanized(text, { send, typingInsideSend: true });
}
