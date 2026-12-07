// WhatsApp Cloud API oficial (Meta). Valida X-Hub-Signature-256 com o App Secret.

import { createHmac, timingSafeEqual } from "node:crypto";
import { normalizePhone } from "../util";
import type { ParsedInbound } from "./evolution";

export function verifyMetaSignature(rawBody: string, header: string | null, appSecret: string): boolean {
  if (!header?.startsWith("sha256=") || !appSecret) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");
  const given = header.slice("sha256=".length);
  if (given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(expected, "hex"));
}

export interface MetaInbound extends ParsedInbound {
  phoneNumberId: string;
}

export function parseMetaWebhook(body: any): MetaInbound[] {
  const out: MetaInbound[] = [];
  for (const entry of body?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      const value = change?.value;
      const phoneNumberId = value?.metadata?.phone_number_id;
      const names = new Map<string, string>(
        (value?.contacts ?? []).map((c: any) => [c.wa_id, c.profile?.name]),
      );
      for (const m of value?.messages ?? []) {
        const phone = normalizePhone(String(m.from ?? ""));
        if (!phone || !m.id || !phoneNumberId) continue;
        const text =
          m.type === "text"
            ? m.text?.body
            : m.type === "interactive"
              ? (m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title)
              : m.type === "button"
                ? m.button?.text
                : `[${m.type} recebido: a agente só entende texto por enquanto]`;
        if (!text) continue;
        out.push({ externalId: m.id, phone, name: names.get(m.from) ?? null, text, phoneNumberId });
      }
    }
  }
  return out;
}

export async function sendMetaText(phoneNumberId: string, to: string, text: string): Promise<void> {
  const token = process.env.META_ACCESS_TOKEN;
  if (!token) throw new Error("META_ACCESS_TOKEN não configurado");
  const version = process.env.META_GRAPH_VERSION || "v21.0";
  const res = await fetch(`https://graph.facebook.com/${version}/${phoneNumberId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body: text } }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Meta respondeu ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

/**
 * Template aprovado (mensagem fora da janela de 24h). Os parâmetros preenchem {{1}}, {{2}}...
 * do corpo do template, na ordem.
 */
export async function sendMetaTemplate(
  phoneNumberId: string,
  to: string,
  template: { name: string; language?: string; params?: string[] },
): Promise<void> {
  const token = process.env.META_ACCESS_TOKEN;
  if (!token) throw new Error("META_ACCESS_TOKEN não configurado");
  const version = process.env.META_GRAPH_VERSION || "v21.0";
  const res = await fetch(`https://graph.facebook.com/${version}/${phoneNumberId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "template",
      template: {
        name: template.name,
        language: { code: template.language ?? "pt_BR" },
        ...(template.params?.length
          ? { components: [{ type: "body", parameters: template.params.map((text) => ({ type: "text", text })) }] }
          : {}),
      },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Meta respondeu ${res.status}: ${(await res.text()).slice(0, 300)}`);
}
