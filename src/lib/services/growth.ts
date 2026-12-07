// Operações do painel para o time de agentes, o funil e o follow-up.
// Mesma regra do resto do painel: tudo filtra pela empresa da sessão.

import type { TeamRole } from "@prisma/client";
import { z } from "zod";
import { ALL_ACTION_KEYS } from "../agent/tools";
import type { Session } from "../auth";
import { prisma } from "../db";
import { now } from "../time";
import { NotFoundError } from "./handoff";
import { ForbiddenError } from "./panel";
import { ensureStages, moveLead } from "./pipeline";

function requireAdmin(session: Session) {
  if (session.role !== "ADMIN") throw new ForbiddenError("Apenas administradores");
}

const TEAM_ROLES = ["RECEPCAO", "VENDAS", "FOLLOWUP", "POS_VENDA", "GERAL"] as const;
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

// ---------------- time: novo agente a partir de um papel ----------------

export const ROLE_TEMPLATES: Record<TeamRole, { role: string; handoffWhen: string; instructions: string; actions: string[] }> = {
  RECEPCAO: {
    role: "recepcionista virtual",
    handoffWhen: "Primeiro contato, dúvidas gerais e qualificação.",
    instructions:
      "Objetivo: receber o cliente, responder dúvidas simples consultando o sistema e descobrir o que ele precisa (qualificação). Quando ele quiser agendar ou fechar, passe para vendas.",
    actions: ["consultar_unidades", "consultar_precos", "qualificar_lead", "buscar_documentos", "transferir_agente", "transferir_humano"],
  },
  VENDAS: {
    role: "consultor(a) de vendas",
    handoffWhen: "Cliente quer ver horários, agendar ou fechar um serviço.",
    instructions:
      "Objetivo: transformar o interesse em agendamento. Mostre preços e horários do sistema, monte a proposta, peça confirmação e só confirme quando a agenda retornar sucesso.",
    actions: [
      "consultar_unidades",
      "consultar_precos",
      "consultar_agenda",
      "solicitar_agendamento",
      "qualificar_lead",
      "buscar_documentos",
      "transferir_agente",
      "transferir_humano",
    ],
  },
  FOLLOWUP: {
    role: "consultor(a) de relacionamento",
    handoffWhen: "Escreve os follow-ups de conversas paradas.",
    instructions:
      "Objetivo: retomar conversas paradas sem ser insistente. Mensagens curtas, lembrando o que o cliente queria, com uma pergunta simples. Nunca invente preço, horário ou promoção.",
    actions: ["consultar_precos", "qualificar_lead", "transferir_agente", "transferir_humano"],
  },
  POS_VENDA: {
    role: "atendente de pós-venda",
    handoffWhen: "Cliente que já comprou ou agendou: remarcar, cancelar, garantia, avaliação.",
    instructions:
      "Objetivo: cuidar de quem já é cliente. Tire dúvidas sobre o agendamento e as políticas (documentos). Reclamações e reembolsos vão para um atendente com resumo.",
    actions: ["consultar_unidades", "consultar_agenda", "buscar_documentos", "transferir_agente", "transferir_humano"],
  },
  GERAL: {
    role: "atendente virtual",
    handoffWhen: "",
    instructions: "Objetivo: atender o cliente do começo ao fim, consultando o sistema antes de informar qualquer dado.",
    actions: ALL_ACTION_KEYS,
  },
};

export async function createAgent(session: Session, input: unknown) {
  requireAdmin(session);
  const data = z.object({ name: z.string().trim().min(2).max(60), teamRole: z.enum(TEAM_ROLES) }).parse(input);
  const tpl = ROLE_TEMPLATES[data.teamRole];
  const units = await prisma.unit.findMany({ where: { companyId: session.companyId, active: true } });
  return prisma.agent.create({
    data: {
      companyId: session.companyId,
      name: data.name,
      teamRole: data.teamRole,
      role: tpl.role,
      handoffWhen: tpl.handoffWhen,
      instructions: tpl.instructions,
      allowedActions: tpl.actions,
      units: { create: units.map((u) => ({ unitId: u.id, companyId: session.companyId })) },
    },
  });
}

/** Agente de entrada do canal (onde as conversas novas começam). */
export async function setEntryAgent(session: Session, agentId: string) {
  requireAdmin(session);
  const agent = await prisma.agent.findFirst({ where: { id: agentId, companyId: session.companyId } });
  if (!agent) throw new NotFoundError("Agente não encontrado");
  await prisma.channelAccount.updateMany({ where: { companyId: session.companyId }, data: { agentId: agent.id } });
}

// ---------------- funil ----------------

export async function pipelineBoard(session: Session) {
  const stages = await ensureStages(session.companyId);
  const leads = await prisma.lead.findMany({
    where: {
      companyId: session.companyId,
      ...(session.unitId ? { OR: [{ unitId: session.unitId }, { unitId: null }] } : {}),
    },
    orderBy: [{ score: "desc" }, { updatedAt: "desc" }],
    take: 500,
  });
  return { stages, leads };
}

export async function setLeadStage(session: Session, leadId: string, input: unknown) {
  const data = z.object({ stageId: z.string(), lostReason: z.string().trim().max(300).nullable().optional() }).parse(input);
  const lead = await prisma.lead.findFirst({
    where: {
      id: leadId,
      companyId: session.companyId,
      ...(session.unitId ? { OR: [{ unitId: session.unitId }, { unitId: null }] } : {}),
    },
  });
  if (!lead) throw new NotFoundError("Lead não encontrado");
  const updated = await moveLead(session.companyId, lead.id, data.stageId, data.lostReason);
  if (!updated) throw new NotFoundError("Etapa não encontrada");
  return updated;
}

const fieldKey = z.string().trim().regex(/^[a-z][a-z0-9_]{1,30}$/, "use letras minúsculas, números e _");

export async function updateQualificationFields(session: Session, input: unknown) {
  requireAdmin(session);
  const data = z
    .object({
      fields: z
        .array(z.object({ key: fieldKey, label: z.string().trim().min(2).max(60), question: z.string().trim().min(5).max(200) }))
        .max(10)
        .refine((f) => new Set(f.map((x) => x.key)).size === f.length, "chaves repetidas"),
    })
    .parse(input);
  await prisma.company.update({ where: { id: session.companyId }, data: { qualificationFields: data.fields } });
}

// ---------------- follow-up ----------------

export const followUpPolicySchema = z.object({
  enabled: z.boolean(),
  agentId: z.string().nullable(),
  closeAfterMinutes: z.number().int().min(30).max(60 * 24 * 30),
  quietStart: hhmm,
  quietEnd: hhmm,
  steps: z
    .array(
      z.object({
        delayMinutes: z.number().int().min(5).max(60 * 24 * 30),
        goal: z.string().trim().min(5).max(300),
        template: z.string().trim().max(600).optional().transform((v) => v || undefined),
        templateName: z.string().trim().max(80).optional().transform((v) => v || undefined),
      }),
    )
    .max(6),
});

export async function updateFollowUpPolicy(session: Session, input: unknown) {
  requireAdmin(session);
  const data = followUpPolicySchema.parse(input);
  if (data.agentId) {
    const agent = await prisma.agent.findFirst({ where: { id: data.agentId, companyId: session.companyId } });
    if (!agent) throw new NotFoundError("Agente não encontrado");
  }
  await prisma.followUpPolicy.upsert({
    where: { companyId: session.companyId },
    create: { companyId: session.companyId, ...data },
    update: data,
  });
}

// ---------------- números do crescimento (visão geral) ----------------

export async function growthStats(companyId: string) {
  const since = new Date(now().getTime() - 7 * 24 * 3600_000);
  const [stages, byStage, followSent, recovered, lostNoReply] = await Promise.all([
    ensureStages(companyId),
    prisma.lead.groupBy({ by: ["stageId"], where: { companyId }, _count: true, _sum: { valueCents: true } }),
    prisma.followUp.count({ where: { companyId, status: "SENT", kind: { in: ["free", "template"] }, sentAt: { gte: since } } }),
    // follow-ups seguidos de resposta do cliente (cancelados porque o cliente respondeu depois de um envio)
    prisma.followUp.count({ where: { companyId, status: "CANCELLED", reason: "cliente respondeu", step: { gt: 0 }, createdAt: { gte: since } } }),
    prisma.lead.count({ where: { companyId, lostReason: "Sem resposta ao follow-up", lostAt: { gte: since } } }),
  ]);
  const count = new Map(byStage.map((b) => [b.stageId, b._count]));
  const value = new Map(byStage.map((b) => [b.stageId, b._sum.valueCents ?? 0]));
  return {
    funnel: stages.map((s) => ({ key: s.key, name: s.name, kind: s.kind, count: count.get(s.id) ?? 0, valueCents: value.get(s.id) ?? 0 })),
    followSent,
    recovered,
    lostNoReply,
  };
}
