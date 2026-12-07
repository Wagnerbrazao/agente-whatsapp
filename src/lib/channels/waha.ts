// WhatsApp via WAHA (WhatsApp HTTP API), motor WEBJS: um Chromium com o WhatsApp Web de verdade.
// Envio no ritmo recomendado pela própria WAHA contra bloqueio:
// marcar como lida → "digitando..." → espera proporcional ao texto → parar de digitar → enviar.

import { normalizePhone } from "../util";
import { toWhatsAppFormat } from "./evolution";
import { sendHumanized } from "./humanize";

export interface WahaInbound {
  externalId: string;
  chatId: string;
  /** dígitos do telefone; quando o WhatsApp só informa o LID e não há como resolver, os dígitos do LID */
  phone: string;
  name: string | null;
  text: string;
}

interface WahaMessagePayload {
  id?: string;
  from?: string;
  fromMe?: boolean;
  body?: string;
  hasMedia?: boolean;
  type?: string;
  _data?: { notifyName?: string; pushName?: string; type?: string };
}

export interface WahaEvent {
  event?: string;
  session?: string;
  payload?: WahaMessagePayload;
}

function cfg() {
  const base = (process.env.WAHA_API_URL ?? "http://localhost:3101").replace(/\/$/, "");
  const apiKey = process.env.WAHA_API_KEY ?? "";
  if (!apiKey) throw new Error("WAHA_API_KEY não configurada");
  return { base, apiKey };
}

export async function wahaApi(method: string, path: string, body?: unknown, timeoutMs = 15_000) {
  const { base, apiKey } = cfg();
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Accept: "application/json", "X-Api-Key": apiKey },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* texto puro */
  }
  return { ok: res.ok, status: res.status, data };
}

const IGNORED_CHATS = ["@g.us", "@newsletter", "@broadcast"];
/** Tipos de mensagem que só robôs da Meta enviam (respostas ricas da IA, avisos de assinatura). */
const BOT_TYPES = new Set(["rich_response", "bot_invoke_response", "bot_feedback"]);
/** Nomes de perfil das IAs da própria Meta dentro do WhatsApp / WhatsApp Business. */
const BOT_NAMES = /^(meta ai|meta business agent|meta business ai)$/i;

/** Chats que nunca recebem resposta automática (WAHA_IGNORE_CHATS="123@lid,5562...@c.us"). */
function blockedChats(): Set<string> {
  return new Set((process.env.WAHA_IGNORE_CHATS ?? "").split(",").map((s) => s.trim()).filter(Boolean));
}

/** Mensagem de robô da Meta (Meta AI, "Meta Business Agent"): responder cria um loop robô↔robô. */
export function isMetaBot(p: WahaMessagePayload): boolean {
  const name = p._data?.notifyName ?? p._data?.pushName ?? "";
  const kind = p.type ?? p._data?.type ?? "";
  return BOT_NAMES.test(name.trim()) || BOT_TYPES.has(kind);
}

/** Mensagem de cliente de um evento "message" da WAHA, ou null (própria, grupo, status, vazia). */
export function parseWahaMessage(evt: WahaEvent): Omit<WahaInbound, "phone"> & { rawFrom: string } | null {
  if (evt.event !== "message") return null;
  const p = evt.payload;
  if (!p?.id || !p.from || p.fromMe) return null;
  if (IGNORED_CHATS.some((s) => p.from!.endsWith(s))) return null;
  if (blockedChats().has(p.from) || isMetaBot(p)) return null;
  const body = (p.body ?? "").trim();
  const kind = p.type ?? p._data?.type;
  const text = body || (p.hasMedia || kind ? `[${kind ?? "mídia"} recebido: a agente só entende texto por enquanto]` : "");
  if (!text) return null;
  return {
    externalId: p.id,
    chatId: p.from,
    rawFrom: p.from,
    name: p._data?.notifyName ?? p._data?.pushName ?? null,
    text,
  };
}

/** Telefone do remetente. Chats @c.us já trazem o número; @lid é resolvido pela WAHA quando possível. */
export async function resolveWahaPhone(session: string, chatId: string): Promise<string> {
  const digits = chatId.split("@")[0].replace(/\D/g, "");
  if (chatId.endsWith("@c.us")) return normalizePhone(digits) ?? digits;
  if (chatId.endsWith("@lid")) {
    try {
      const r = await wahaApi("GET", `/api/${encodeURIComponent(session)}/lids/${digits}`);
      const pn: string | undefined = r.ok ? r.data?.pn : undefined;
      if (pn) {
        const d = pn.split("@")[0].replace(/\D/g, "");
        return normalizePhone(d) ?? d;
      }
    } catch {
      /* sem resolução: segue com os dígitos do LID */
    }
  }
  return digits;
}

/** Envia a resposta em ritmo humano: lida → "digitando..." → balões curtos com pausas (ver humanize.ts). */
export async function sendWahaText(
  session: string,
  chatId: string,
  raw: string,
  opts: { humanize?: boolean } = {},
): Promise<void> {
  const text = toWhatsAppFormat(raw);
  const s = encodeURIComponent(session);
  const send = async (bubble: string) => {
    const r = await wahaApi("POST", "/api/sendText", { session, chatId, text: bubble }, 30_000);
    if (!r.ok) throw new Error(`WAHA respondeu ${r.status}: ${JSON.stringify(r.data).slice(0, 300)}`);
  };
  if (opts.humanize === false) return send(text);
  await sendHumanized(text, {
    markSeen: async () => void (await wahaApi("POST", "/api/sendSeen", { session, chatId })),
    setTyping: async (on) => void (await wahaApi("POST", `/api/${s}/presence`, { chatId, presence: on ? "typing" : "paused" })),
    send: (bubble) => send(bubble),
  });
}
