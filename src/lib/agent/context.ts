// Contexto de cada mensagem do cliente (data/hora, unidade escolhida, nome no perfil).
//
// Ele é calculado UMA vez, quando a mensagem chega, e guardado em Message.data.ctx.
// Assim o histórico enviado ao modelo é sempre igual para as mensagens antigas
// (só cresce no fim) e o prompt de sistema de cada agente fica estável. Isso mantém o
// cache de prompt e é exigido pelo "preserved thinking" da Anthropic, que invalida o
// raciocínio anterior quando o começo da conversa muda.

import { WEEKDAYS_PT, addDays, formatDateBR, localParts, now } from "../time";

export const CTX_PREFIX = "[contexto]";
export const NOTE_PREFIX = "[nota interna]";

export function buildTurnContext(params: { timezone: string; unitName?: string | null; profileName?: string | null }) {
  const local = localParts(now(), params.timezone);
  return (
    `${CTX_PREFIX} agora: ${WEEKDAYS_PT[local.weekday]}, ${formatDateBR(local.date)} ${local.time}; ` +
    `hoje = ${local.date}, amanhã = ${addDays(local.date, 1)}; ` +
    `unidade escolhida: ${params.unitName ?? "nenhuma"}; nome no perfil: ${params.profileName || "desconhecido"}`
  );
}

/** Mensagem do cliente como o modelo a vê: linha de contexto + texto. */
export function renderCustomerMessage(text: string, ctx?: string | null) {
  return ctx ? `${ctx}\n${text}` : text;
}

/** Separa o texto do cliente das linhas de contexto e notas internas (usado pelo provedor demo). */
export function splitUserTurn(raw: string) {
  const lines = raw.split("\n");
  const ctxLines = lines.filter((l) => l.startsWith(CTX_PREFIX));
  const notes = lines.filter((l) => l.startsWith(NOTE_PREFIX));
  const text = lines.filter((l) => !l.startsWith(CTX_PREFIX) && !l.startsWith(NOTE_PREFIX)).join("\n").trim();
  const ctx = ctxLines.at(-1) ?? "";
  const field = (re: RegExp) => ctx.match(re)?.[1];
  const unit = field(/unidade escolhida: ([^;]+)/);
  const name = field(/nome no perfil: ([^;]+)/);
  return {
    text,
    notes,
    today: field(/hoje = (\d{4}-\d{2}-\d{2})/),
    tomorrow: field(/amanhã = (\d{4}-\d{2}-\d{2})/),
    unitName: unit && unit !== "nenhuma" ? unit.trim() : undefined,
    profileName: name && name !== "desconhecido" ? name.trim() : undefined,
  };
}
