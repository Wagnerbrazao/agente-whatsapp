// Um turno da agente: lê o histórico, chama o modelo, executa ferramentas autorizadas
// e responde pelo canal. As regras de negócio ficam nas ferramentas (tools.ts).

import { Prisma } from "@prisma/client";
import { deliver } from "../channels/send";
import { prisma } from "../db";
import { getProvider } from "../llm";
import type { LlmMessage, ToolCall, ToolResult } from "../llm/types";
import { logEvent } from "../logs";
import { requestHandoff } from "../services/handoff";
import { localParts, now, toMinutes } from "../time";
import { errorMessage } from "../util";
import { scheduleFollowUp } from "../services/followup";
import { qualificationFieldsOf } from "../services/pipeline";
import { NOTE_PREFIX, renderCustomerMessage } from "./context";
import { buildSystemPrompt } from "./prompt";
import { executeTool, toolsForAgent, type ToolContext } from "./tools";

const MAX_STEPS = 8;
const HISTORY_LIMIT = 200;
/** Passagens seguidas entre agentes num mesmo turno do cliente */
const MAX_TRANSFERS = 2;

export const FALLBACK_TECH =
  "Desculpe, tive um problema técnico agora. Vou chamar um atendente para continuar com você.";
const FALLBACK_REFUSAL = "Desculpe, não posso ajudar com isso. Posso te ajudar com serviços, preços e agendamentos.";

// ---------- fila por conversa (uma resposta por vez, na ordem) ----------

const queues = new Map<string, Promise<unknown>>();

export function runExclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  queues.set(key, next);
  next.finally(() => {
    if (queues.get(key) === next) queues.delete(key);
  }).catch(() => undefined);
  return next;
}

// ---------- histórico ----------
//
// O histórico é montado sempre do mesmo jeito para as mesmas linhas do banco, para que a
// conversa enviada ao modelo só cresça no fim (cache de prompt e "preserved thinking").
// Regras quando há um time de agentes:
//  - ações (ferramentas) de outro agente não entram: o agente atual vê as respostas de
//    texto dos colegas e uma nota interna de cada passagem de conversa;
//  - blocos originais do provedor (com raciocínio) só são repassados nas mensagens do
//    próprio agente desde a última passagem; antes disso vão como texto simples.
//  - mensagens do cliente que chegam no meio de um turno entram depois da resposta daquele turno.

interface StoredToolCall {
  calls: ToolCall[];
  raw?: { provider: string; content: unknown };
}

// O jsonb do Postgres reordena as chaves dos objetos. O que volta para o provedor (argumentos
// das ferramentas, blocos originais) é guardado como texto JSON para voltar byte a byte igual.
function storedPayload(data: Record<string, any>): StoredToolCall {
  if (typeof data.payload === "string") return JSON.parse(data.payload) as StoredToolCall;
  return { calls: data.calls ?? [], raw: data.raw };
}
function storedResults(data: Record<string, any>): ToolResult[] {
  return typeof data.payload === "string" ? (JSON.parse(data.payload) as ToolResult[]) : (data.results ?? []);
}
function storedRaw(data: Record<string, any>) {
  return typeof data.rawJson === "string" ? (JSON.parse(data.rawJson) as StoredToolCall["raw"]) : data.raw;
}

export async function loadHistory(conversationId: string, agentId: string): Promise<LlmMessage[]> {
  const rows = (
    await prisma.message.findMany({
      where: { conversationId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: HISTORY_LIMIT,
    })
  ).reverse();

  const dataOf = (m: (typeof rows)[number]) => (m.data ?? {}) as Record<string, any>;
  let segmentStart = -1;
  rows.forEach((m, i) => {
    if (m.role === "SYSTEM" && dataOf(m).kind === "transfer") segmentStart = i;
  });
  const resultByCallId = new Map<string, (typeof rows)[number]>();
  for (const m of rows) {
    if (m.role !== "TOOL_RESULT") continue;
    for (const r of storedResults(dataOf(m))) resultByCallId.set(r.toolCallId, m);
  }

  const out: LlmMessage[] = [];
  const buffered: string[] = [];
  let inTurn = false;
  const pushUser = (text: string) => {
    const last = out[out.length - 1];
    if (last?.role === "user") last.text += `\n${text}`;
    else out.push({ role: "user", text });
  };
  const flush = () => {
    inTurn = false;
    for (const t of buffered.splice(0)) pushUser(t);
  };
  const isOwn = (data: Record<string, any>) => !data.agentId || data.agentId === agentId;

  for (let i = 0; i < rows.length; i++) {
    const m = rows[i];
    const data = dataOf(m);
    const canReplayRaw = i > segmentStart && isOwn(data);
    if (m.role === "CUSTOMER") {
      const text = renderCustomerMessage(m.text ?? "", data.ctx);
      if (inTurn) buffered.push(text);
      else pushUser(text);
    } else if (m.role === "AGENT" && m.delivery === "CANCELED") {
      // nunca chegou ao cliente: o modelo precisa saber para não presumir que o cliente leu
      out.push({ role: "assistant", text: `[Rascunho NÃO enviado: o cliente escreveu de novo antes do envio] ${m.text ?? ""}` });
      flush();
    } else if (m.role === "AGENT") {
      out.push({ role: "assistant", text: m.text ?? "", raw: canReplayRaw ? storedRaw(data) : undefined });
      flush();
    } else if (m.role === "HUMAN") {
      out.push({ role: "assistant", text: `[Mensagem do atendente humano] ${m.text ?? ""}` });
      flush();
    } else if (m.role === "SYSTEM" && data.kind === "transfer") {
      pushUser(`${NOTE_PREFIX} ${m.text ?? "Conversa passada para outro agente."}`);
      flush();
    } else if (m.role === "TOOL_CALL") {
      inTurn = true;
      if (!isOwn(data)) continue; // ação de outro agente do time
      const stored = storedPayload(data);
      out.push({
        role: "assistant",
        text: m.text ?? undefined,
        toolCalls: stored.calls,
        raw: canReplayRaw ? stored.raw : undefined,
      });
      const resultRow = stored.calls.length ? resultByCallId.get(stored.calls[0].id) : undefined;
      const results = resultRow ? storedResults(dataOf(resultRow)) : [];
      out.push({
        role: "tool",
        results: stored.calls.map(
          (c) =>
            results.find((r) => r.toolCallId === c.id) ?? {
              // Turno interrompido entre a chamada e o resultado: fecha o par para a API aceitar.
              toolCallId: c.id,
              name: c.name,
              content: '{"erro":"interrompido"}',
              isError: true,
            },
        ),
      });
    }
  }
  flush();
  // A conversa enviada ao modelo começa sempre por uma mensagem do cliente
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}

// ---------- horário da agente ----------

export function isWithinWorkingHours(workingHours: unknown, timezone: string): boolean {
  const list = Array.isArray(workingHours) ? (workingHours as Array<{ weekday: number; start: string; end: string }>) : [];
  if (!list.length) return true;
  const local = localParts(now(), timezone);
  const minute = toMinutes(local.time);
  return list.some((w) => w.weekday === local.weekday && minute >= toMinutes(w.start) && minute < toMinutes(w.end));
}

// ---------- turno ----------

export interface TurnResult {
  outcome: "replied" | "paused" | "out_of_hours" | "error" | "inactive" | "grouped";
  reply?: string;
}

export async function sendAgentMessage(
  conversationId: string,
  companyId: string,
  text: string,
  meta: { agentId: string; agentName: string; raw?: unknown; kind?: string; followUpId?: string },
  template?: { name: string; language?: string; params?: string[] } | null,
) {
  const msg = await prisma.message.create({
    data: {
      companyId,
      conversationId,
      role: "AGENT",
      text,
      data: {
        agentId: meta.agentId,
        agentName: meta.agentName,
        ...(meta.kind ? { kind: meta.kind } : {}),
        ...(meta.followUpId ? { followUpId: meta.followUpId } : {}),
        ...(meta.raw ? { rawJson: JSON.stringify(meta.raw) } : {}),
      } as Prisma.InputJsonValue,
    },
  });
  const delivery = await deliver(conversationId, text, template, { messageId: msg.id });
  await prisma.message.update({ where: { id: msg.id }, data: { delivery } });
  await prisma.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: now() } });
  return delivery;
}

export async function runAgentTurn(conversationId: string, depth = 0): Promise<TurnResult> {
  const conversation = await prisma.conversation.findUniqueOrThrow({
    where: { id: conversationId },
    include: { agent: { include: { company: true, units: true } }, contact: true },
  });
  const { agent, contact } = conversation;
  const companyId = conversation.companyId;
  const who = { agentId: agent.id, agentName: agent.name };

  if (conversation.status !== "BOT") return { outcome: "paused" };
  if (!agent.active) return { outcome: "inactive" };

  if (!isWithinWorkingHours(agent.workingHours, agent.timezone)) {
    await sendAgentMessage(conversation.id, companyId, agent.outOfHoursMessage, who);
    return { outcome: "out_of_hours", reply: agent.outOfHoursMessage };
  }

  const [units, team, endpoints] = await Promise.all([
    prisma.unit.findMany({
      where: { companyId, id: { in: agent.units.map((u) => u.unitId) }, active: true },
      orderBy: { name: "asc" },
    }),
    prisma.agent.findMany({ where: { companyId }, orderBy: { createdAt: "asc" } }),
    prisma.apiEndpoint.findMany({ where: { companyId, active: true, agentIds: { has: agent.id } }, orderBy: { name: "asc" } }),
  ]);
  const ctx: ToolContext = {
    companyId,
    agentId: agent.id,
    conversationId: conversation.id,
    contactId: contact.id,
    allowedActions: agent.allowedActions,
    unitIds: units.map((u) => u.id),
    endpoints,
  };

  const provider = getProvider(agent.llmProvider);
  const tools = toolsForAgent(agent.allowedActions, endpoints);
  // Estável durante a conversa: muda só se a empresa editar o agente, o time ou as unidades.
  const system = buildSystemPrompt({
    company: agent.company,
    agent,
    units,
    team,
    qualificationFields: qualificationFieldsOf(agent.company.qualificationFields),
  });
  const history = await loadHistory(conversation.id, agent.id);
  let transferred = false;

  const failSafe = async (reason: string) => {
    await requestHandoff({ companyId, conversationId: conversation.id, reason });
    await sendAgentMessage(conversation.id, companyId, FALLBACK_TECH, who);
    return { outcome: "error" as const, reply: FALLBACK_TECH };
  };

  try {
    let finalText = "";
    let finalRaw: unknown;
    for (let step = 0; step < MAX_STEPS; step++) {
      const res = await provider.generate({ system, messages: history, tools, model: agent.llmModel });

      if (res.stopReason === "refusal") {
        finalText = FALLBACK_REFUSAL;
        break;
      }
      if (!res.toolCalls.length) {
        finalText = res.text;
        finalRaw = res.raw;
        break;
      }

      await prisma.message.create({
        data: {
          companyId,
          conversationId: conversation.id,
          role: "TOOL_CALL",
          text: res.text || null,
          data: {
            agentId: agent.id,
            calls: res.toolCalls, // para o painel
            payload: JSON.stringify({ calls: res.toolCalls, raw: res.raw }),
          } as unknown as Prisma.InputJsonValue,
        },
      });
      history.push({ role: "assistant", text: res.text || undefined, toolCalls: res.toolCalls, raw: res.raw });

      const results: ToolResult[] = [];
      for (const call of res.toolCalls) {
        const exec = await executeTool(call.name, call.args, ctx);
        results.push({ toolCallId: call.id, name: call.name, content: exec.content, isError: !exec.ok });
        if (call.name === "transferir_para_humano" && exec.ok) transferred = true;
      }
      await prisma.message.create({
        data: {
          companyId,
          conversationId: conversation.id,
          role: "TOOL_RESULT",
          data: { agentId: agent.id, results, payload: JSON.stringify(results) } as unknown as Prisma.InputJsonValue,
        },
      });
      history.push({ role: "tool", results });

      // Passou para um colega do time: este agente para aqui e o colega responde agora.
      if (ctx.transferredTo) {
        if (depth + 1 > MAX_TRANSFERS) {
          await logEvent({
            companyId,
            conversationId: conversation.id,
            level: "warn",
            source: "agent",
            message: "Muitas passagens seguidas entre agentes; encaminhado para humano",
          });
          return failSafe("Agentes passaram a conversa entre si sem concluir");
        }
        return runAgentTurn(conversation.id, depth + 1);
      }
    }

    if (!finalText) {
      await logEvent({
        companyId,
        conversationId: conversation.id,
        level: "warn",
        source: "agent",
        message: "Agente não concluiu o turno (limite de passos ou resposta vazia)",
      });
      return failSafe("Agente não concluiu a resposta");
    }

    // Se um atendente assumiu enquanto a agente pensava, não responde por cima dele.
    const latest = await prisma.conversation.findUniqueOrThrow({ where: { id: conversation.id } });
    if (latest.status !== "BOT" && !transferred) {
      await logEvent({
        companyId,
        conversationId: conversation.id,
        level: "info",
        source: "agent",
        message: "Resposta descartada: conversa assumida por humano durante o turno",
        data: { text: finalText },
      });
      return { outcome: "paused" };
    }

    await sendAgentMessage(conversation.id, companyId, finalText, { ...who, raw: finalRaw });
    if (!transferred) await scheduleFollowUp(conversation.id);
    return { outcome: "replied", reply: finalText };
  } catch (err) {
    await logEvent({
      companyId,
      conversationId: conversation.id,
      level: "error",
      source: `llm:${provider.name}`,
      message: errorMessage(err),
    });
    return failSafe("Falha técnica da agente");
  }
}
