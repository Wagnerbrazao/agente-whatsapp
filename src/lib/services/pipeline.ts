// Funil de vendas e qualificação.
//
// Todo contato vira lead na primeira mensagem (etapa "novo"). As ferramentas dos agentes
// geram sinais (consultou preço, viu horários, recebeu proposta, agendou) e o backend
// recalcula a pontuação e avança a etapa. O modelo não escolhe a etapa: só informa
// respostas de qualificação (qualificar_lead) ou uma perda com motivo (marcar_perda).

import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "../db";
import { now } from "../time";

export interface QualificationField {
  key: string;
  label: string;
  question: string;
}

export const DEFAULT_STAGES = [
  { key: "novo", name: "Novo contato", order: 1, kind: "OPEN" as const },
  { key: "qualificado", name: "Qualificado", order: 2, kind: "OPEN" as const },
  { key: "proposta", name: "Proposta enviada", order: 3, kind: "OPEN" as const },
  { key: "agendado", name: "Agendado", order: 4, kind: "WON" as const },
  { key: "perdido", name: "Perdido", order: 5, kind: "LOST" as const },
];

export type Signal = "preco" | "disponibilidade" | "proposta" | "agendado";

const SIGNAL_POINTS: Record<Exclude<Signal, "agendado">, number> = { preco: 15, disponibilidade: 20, proposta: 15 };
const POINTS_PER_FIELD = 10;
const MAX_FIELD_POINTS = 40;

type Db = PrismaClient | Prisma.TransactionClient;

export async function ensureStages(companyId: string, db: Db = prisma) {
  const existing = await db.pipelineStage.findMany({ where: { companyId }, orderBy: { order: "asc" } });
  if (existing.length) return existing;
  await db.pipelineStage.createMany({ data: DEFAULT_STAGES.map((s) => ({ ...s, companyId })), skipDuplicates: true });
  return db.pipelineStage.findMany({ where: { companyId }, orderBy: { order: "asc" } });
}

export function qualificationFieldsOf(value: unknown): QualificationField[] {
  return Array.isArray(value)
    ? (value as QualificationField[]).filter((f) => f && typeof f.key === "string" && typeof f.label === "string")
    : [];
}

/** Pontuação 0-100: respostas de qualificação + sinais de compra. Agendado = 100. */
export function computeScore(qualification: Record<string, string>, signals: string[], fieldKeys: string[]) {
  if (signals.includes("agendado")) return 100;
  const answered = fieldKeys.filter((k) => (qualification[k] ?? "").trim()).length;
  let score = Math.min(answered * POINTS_PER_FIELD, MAX_FIELD_POINTS);
  for (const [sig, pts] of Object.entries(SIGNAL_POINTS)) if (signals.includes(sig)) score += pts;
  return Math.min(score, 99);
}

/** Etapa automática a partir dos sinais. Só avança (nunca volta); ganho e perdido são finais para a automação. */
function autoStageKey(score: number, signals: string[]): string {
  if (signals.includes("agendado")) return "agendado";
  if (signals.includes("proposta")) return "proposta";
  if (signals.includes("disponibilidade") || score >= 30) return "qualificado";
  return "novo";
}

/** Lead do contato (cria na primeira mensagem). Idempotente: um lead por contato e empresa. */
export async function ensureLead(params: {
  companyId: string;
  contactId: string;
  conversationId: string;
  phone: string;
  name?: string | null;
  source: string;
}) {
  const existing = await prisma.lead.findUnique({
    where: { companyId_contactId: { companyId: params.companyId, contactId: params.contactId } },
  });
  if (existing) {
    if (existing.conversationId !== params.conversationId) {
      return prisma.lead.update({ where: { id: existing.id }, data: { conversationId: params.conversationId } });
    }
    return existing;
  }
  const stages = await ensureStages(params.companyId);
  const novo = stages.find((s) => s.key === "novo") ?? stages[0];
  return prisma.lead.upsert({
    where: { companyId_contactId: { companyId: params.companyId, contactId: params.contactId } },
    create: {
      companyId: params.companyId,
      contactId: params.contactId,
      conversationId: params.conversationId,
      stageId: novo.id,
      phone: params.phone,
      name: params.name ?? null,
      source: params.source,
      signals: [],
    },
    update: {},
  });
}

async function leadForConversation(companyId: string, conversationId: string) {
  const conv = await prisma.conversation.findFirst({
    where: { id: conversationId, companyId },
    include: { contact: true },
  });
  if (!conv) return null;
  return ensureLead({
    companyId,
    contactId: conv.contactId,
    conversationId: conv.id,
    phone: conv.contact.phone,
    name: conv.contact.name,
    source: conv.channel === "SIMULATOR" ? "simulador" : "whatsapp",
  });
}

/** Aplica uma mudança ao lead e recalcula pontuação e etapa automática. */
async function applyUpdate(
  companyId: string,
  leadId: string,
  change: {
    signal?: Signal;
    qualification?: Record<string, string>;
    name?: string;
    interest?: string;
    unitId?: string;
    valueCents?: number | null;
  },
) {
  return prisma.$transaction(async (tx) => {
    const lead = await tx.lead.findFirstOrThrow({ where: { id: leadId, companyId }, include: { stage: true } });
    const company = await tx.company.findUniqueOrThrow({ where: { id: companyId } });
    const fieldKeys = qualificationFieldsOf(company.qualificationFields).map((f) => f.key);
    const stages = await ensureStages(companyId, tx);

    const qualification = { ...((lead.qualification ?? {}) as Record<string, string>), ...(change.qualification ?? {}) };
    const signals = change.signal && !lead.signals.includes(change.signal) ? [...lead.signals, change.signal] : lead.signals;
    const score = computeScore(qualification, signals, fieldKeys);

    // Lead perdido que volta a comprar (proposta/agendamento) reabre; ganho continua ganho.
    let stage = lead.stage;
    const target = stages.find((s) => s.key === autoStageKey(score, signals));
    const reopen = lead.stage.kind === "LOST" && (change.signal === "proposta" || change.signal === "agendado");
    if (target && (lead.stage.kind === "OPEN" || reopen) && (target.order > lead.stage.order || reopen)) stage = target;

    const data: Prisma.LeadUncheckedUpdateInput = {
      qualification,
      signals,
      score,
      ...(change.name ? { name: change.name } : {}),
      ...(change.interest ? { interest: change.interest } : {}),
      ...(change.unitId ? { unitId: change.unitId } : {}),
      ...(change.valueCents != null ? { valueCents: change.valueCents } : {}),
    };
    if (stage.id !== lead.stageId) {
      Object.assign(data, {
        stageId: stage.id,
        stageChangedAt: now(),
        ...(stage.kind === "WON" ? { wonAt: now(), lostAt: null, lostReason: null } : {}),
        ...(reopen ? { lostAt: null, lostReason: null } : {}),
      });
    }
    return tx.lead.update({ where: { id: lead.id }, data, include: { stage: true } });
  });
}

/** Sinal de compra vindo de uma ferramenta executada com sucesso. */
export async function recordSignal(
  companyId: string,
  conversationId: string,
  signal: Signal,
  extra: { interest?: string; unitId?: string; valueCents?: number | null; name?: string } = {},
) {
  const lead = await leadForConversation(companyId, conversationId);
  if (!lead) return null;
  return applyUpdate(companyId, lead.id, { signal, ...extra });
}

export async function qualifyLead(
  companyId: string,
  conversationId: string,
  input: { name?: string; interest?: string; unitId?: string; answers: Record<string, string> },
) {
  const lead = await leadForConversation(companyId, conversationId);
  if (!lead) return null;
  return applyUpdate(companyId, lead.id, {
    qualification: input.answers,
    name: input.name,
    interest: input.interest,
    unitId: input.unitId,
  });
}

/** Move o lead para "perdido" com motivo (agente, follow-up sem resposta ou atendente). */
export async function markLost(companyId: string, leadId: string, reason: string) {
  const stages = await ensureStages(companyId);
  const lost = stages.find((s) => s.kind === "LOST");
  if (!lost) return null;
  const lead = await prisma.lead.findFirst({ where: { id: leadId, companyId }, include: { stage: true } });
  if (!lead || lead.stage.kind === "WON") return lead;
  return prisma.lead.update({
    where: { id: lead.id },
    data: { stageId: lost.id, lostReason: reason.slice(0, 300), lostAt: now(), stageChangedAt: now() },
    include: { stage: true },
  });
}

/** Movimento manual no painel (qualquer direção). */
export async function moveLead(companyId: string, leadId: string, stageId: string, lostReason?: string | null) {
  const stage = await prisma.pipelineStage.findFirst({ where: { id: stageId, companyId } });
  const lead = await prisma.lead.findFirst({ where: { id: leadId, companyId } });
  if (!stage || !lead) return null;
  return prisma.lead.update({
    where: { id: lead.id },
    data: {
      stageId: stage.id,
      stageChangedAt: now(),
      wonAt: stage.kind === "WON" ? (lead.wonAt ?? now()) : null,
      lostAt: stage.kind === "LOST" ? now() : null,
      lostReason: stage.kind === "LOST" ? (lostReason?.slice(0, 300) ?? "Marcado no painel") : null,
    },
  });
}
