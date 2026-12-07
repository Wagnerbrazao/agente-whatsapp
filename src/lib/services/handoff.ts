// Encaminhamento para humano e pausa das respostas automáticas.
// Toda função recebe companyId e só enxerga conversas daquela empresa.

import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { formatDateTimeBR, now } from "../time";
import { formatBRL } from "../util";
import { qualificationFieldsOf } from "./pipeline";

export class NotFoundError extends Error {
  constructor(message = "Não encontrado") {
    super(message);
    this.name = "NotFoundError";
  }
}

async function getConversation(companyId: string, conversationId: string) {
  const conv = await prisma.conversation.findFirst({ where: { id: conversationId, companyId } });
  if (!conv) throw new NotFoundError("Conversa não encontrada");
  return conv;
}

const ACTION_LABELS: Record<string, string> = {
  listar_unidades: "consultou unidades",
  consultar_servicos_precos: "consultou preços",
  consultar_disponibilidade: "consultou horários",
  preparar_agendamento: "montou proposta de agendamento",
  confirmar_agendamento: "enviou agendamento para a agenda",
  qualificar_lead: "registrou qualificação",
  marcar_perda: "marcou lead como perdido",
  buscar_documentos: "consultou documentos",
  transferir_para_agente: "passou para outro agente",
  transferir_para_humano: "pediu atendente",
};

export interface HandoffSummary {
  cliente: string;
  telefone: string;
  agente: string;
  motivo: string;
  /** Escrito pelo agente (null em falha técnica) */
  resumo: string | null;
  proximo_passo: string | null;
  interesse: string | null;
  unidade: string | null;
  etapa: string | null;
  pontuacao: number | null;
  valor: string | null;
  qualificacao: Array<{ campo: string; valor: string }>;
  agendamentos: string[];
  acoes: string[];
  ultima_mensagem_cliente: string | null;
}

/**
 * Resumo para o atendente: fatos que o backend sabe (não dependem do modelo) e,
 * quando houver, o resumo e o próximo passo escritos pelo agente.
 */
export async function buildHandoffSummary(
  companyId: string,
  conversationId: string,
  input: { reason: string; summary?: string | null; nextStep?: string | null },
): Promise<HandoffSummary> {
  const conv = await prisma.conversation.findFirstOrThrow({
    where: { id: conversationId, companyId },
    include: { contact: true, agent: true },
  });
  const [lead, unit, company, appts, actions, lastCustomer] = await Promise.all([
    prisma.lead.findUnique({
      where: { companyId_contactId: { companyId, contactId: conv.contactId } },
      include: { stage: true },
    }),
    conv.unitId ? prisma.unit.findFirst({ where: { id: conv.unitId, companyId } }) : null,
    prisma.company.findUniqueOrThrow({ where: { id: companyId } }),
    prisma.appointment.findMany({
      where: { conversationId, companyId },
      include: { service: true, unit: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.actionLog.findMany({
      where: { conversationId, companyId, status: "SUCCESS" },
      orderBy: { createdAt: "asc" },
      select: { action: true },
    }),
    prisma.message.findFirst({ where: { conversationId, role: "CUSTOMER" }, orderBy: { createdAt: "desc" } }),
  ]);
  const answers = (lead?.qualification ?? {}) as Record<string, string>;
  const fields = qualificationFieldsOf(company.qualificationFields);
  const statusPt = { CONFIRMED: "confirmado", PENDING: "pendente", FAILED: "falhou", CANCELLED: "cancelado" } as const;
  return {
    cliente: lead?.name ?? conv.contact.name ?? "Não informado",
    telefone: conv.contact.phone,
    agente: conv.agent.name,
    motivo: input.reason.slice(0, 300),
    resumo: input.summary?.trim() || null,
    proximo_passo: input.nextStep?.trim() || null,
    interesse: lead?.interest ?? null,
    unidade: unit?.name ?? null,
    etapa: lead?.stage.name ?? null,
    pontuacao: lead?.score ?? null,
    valor: lead?.valueCents != null ? formatBRL(lead.valueCents) : null,
    qualificacao: fields.filter((f) => answers[f.key]).map((f) => ({ campo: f.label, valor: answers[f.key] })),
    agendamentos: appts.map(
      (a) => `${a.service.name} · ${a.unit.name} · ${formatDateTimeBR(a.startsAt, a.unit.timezone)} · ${statusPt[a.status]}`,
    ),
    acoes: [...new Set(actions.map((a) => ACTION_LABELS[a.action] ?? a.action))],
    ultima_mensagem_cliente: lastCustomer?.text?.slice(0, 300) ?? null,
  };
}

/** Agente (ou sistema) pede atendimento humano: pausa o bot até alguém devolver. Idempotente. */
export async function requestHandoff(params: {
  companyId: string;
  conversationId: string;
  reason: string;
  summary?: string | null;
  nextStep?: string | null;
}) {
  const conv = await getConversation(params.companyId, params.conversationId);
  const summary = (await buildHandoffSummary(conv.companyId, conv.id, {
    reason: params.reason,
    summary: params.summary,
    nextStep: params.nextStep,
  })) as unknown as Prisma.InputJsonValue;
  let handoff = await prisma.handoff.findFirst({
    where: { conversationId: conv.id, status: { in: ["OPEN", "ACCEPTED"] } },
  });
  if (!handoff) {
    handoff = await prisma.handoff.create({
      data: { companyId: conv.companyId, conversationId: conv.id, reason: params.reason.slice(0, 500), summary },
    });
  } else if (params.summary) {
    handoff = await prisma.handoff.update({ where: { id: handoff.id }, data: { summary } });
  }
  await prisma.followUp.updateMany({
    where: { conversationId: conv.id, status: "SCHEDULED" },
    data: { status: "CANCELLED", reason: "encaminhado para humano" },
  });
  if (conv.status === "BOT") {
    await prisma.conversation.update({ where: { id: conv.id }, data: { status: "WAITING_HUMAN" } });
  }
  return handoff;
}

/** Atendente assume: respostas automáticas ficam pausadas. */
export async function assumeConversation(params: { companyId: string; conversationId: string; userId: string }) {
  const conv = await getConversation(params.companyId, params.conversationId);
  const open = await prisma.handoff.findFirst({
    where: { conversationId: conv.id, status: { in: ["OPEN", "ACCEPTED"] } },
  });
  if (open) {
    await prisma.handoff.update({ where: { id: open.id }, data: { status: "ACCEPTED", acceptedById: params.userId } });
  } else {
    await prisma.handoff.create({
      data: {
        companyId: conv.companyId,
        conversationId: conv.id,
        reason: "Assumida pelo atendente",
        status: "ACCEPTED",
        acceptedById: params.userId,
      },
    });
  }
  await prisma.conversation.update({
    where: { id: conv.id },
    data: { status: "HUMAN", assignedUserId: params.userId },
  });
  await prisma.followUp.updateMany({
    where: { conversationId: conv.id, status: "SCHEDULED" },
    data: { status: "CANCELLED", reason: "atendente assumiu" },
  });
  await prisma.message.create({
    data: { companyId: conv.companyId, conversationId: conv.id, role: "SYSTEM", text: "Atendente assumiu a conversa. Agente pausada." },
  });
}

/** Atendente devolve a conversa para a agente. */
export async function returnToAgent(params: { companyId: string; conversationId: string }) {
  const conv = await getConversation(params.companyId, params.conversationId);
  await prisma.handoff.updateMany({
    where: { conversationId: conv.id, status: { in: ["OPEN", "ACCEPTED"] } },
    data: { status: "RESOLVED", resolvedAt: now() },
  });
  await prisma.conversation.update({ where: { id: conv.id }, data: { status: "BOT", assignedUserId: null } });
  await prisma.message.create({
    data: { companyId: conv.companyId, conversationId: conv.id, role: "SYSTEM", text: "Conversa devolvida para a agente." },
  });
}
