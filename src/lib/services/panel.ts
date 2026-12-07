// Operações do painel. Todas recebem a sessão e filtram por empresa (e por unidade,
// quando o atendente é de uma unidade só). Um id de outra empresa responde "não encontrado".

import type { AgendaMode, ConversationStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { ALL_ACTION_KEYS } from "../agent/tools";
import type { Session } from "../auth";
import { deliver } from "../channels/send";
import { prisma } from "../db";
import { now } from "../time";
import { NotFoundError, assumeConversation } from "./handoff";
import { saveDocument } from "./knowledge";

export class ForbiddenError extends Error {}

export function conversationScope(session: Session): Prisma.ConversationWhereInput {
  return {
    companyId: session.companyId,
    ...(session.unitId ? { OR: [{ unitId: session.unitId }, { unitId: null }] } : {}),
  };
}

export function requireAdmin(session: Session) {
  if (session.role !== "ADMIN") throw new ForbiddenError("Apenas administradores");
}

export async function listConversations(session: Session, status?: ConversationStatus) {
  return prisma.conversation.findMany({
    where: { ...conversationScope(session), ...(status ? { status } : {}) },
    include: {
      contact: true,
      agent: { select: { name: true } },
      messages: { orderBy: { createdAt: "desc" }, take: 1, where: { role: { in: ["CUSTOMER", "AGENT", "HUMAN"] } } },
    },
    orderBy: { lastMessageAt: "desc" },
    take: 200,
  });
}

export async function getConversationDetail(session: Session, id: string) {
  const conv = await prisma.conversation.findFirst({
    where: { id, ...conversationScope(session) },
    include: {
      contact: true,
      agent: { select: { id: true, name: true } },
      messages: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!conv) throw new NotFoundError("Conversa não encontrada");
  const [unit, handoffs, appointments, actions, lead] = await Promise.all([
    conv.unitId ? prisma.unit.findFirst({ where: { id: conv.unitId, companyId: session.companyId } }) : null,
    prisma.handoff.findMany({ where: { conversationId: conv.id, companyId: session.companyId }, orderBy: { createdAt: "desc" } }),
    prisma.appointment.findMany({
      where: { conversationId: conv.id, companyId: session.companyId },
      include: { unit: true, service: true },
    }),
    prisma.actionLog.findMany({
      where: { conversationId: conv.id, companyId: session.companyId },
      orderBy: { createdAt: "asc" },
    }),
    prisma.lead.findUnique({
      where: { companyId_contactId: { companyId: session.companyId, contactId: conv.contactId } },
      include: { stage: true },
    }),
  ]);
  return { conv, unit, handoffs, appointments, actions, lead };
}

async function ensureConversation(session: Session, id: string) {
  const conv = await prisma.conversation.findFirst({ where: { id, ...conversationScope(session) } });
  if (!conv) throw new NotFoundError("Conversa não encontrada");
  return conv;
}

export async function assume(session: Session, id: string) {
  await ensureConversation(session, id);
  await assumeConversation({ companyId: session.companyId, conversationId: id, userId: session.userId });
}

export async function replyAsHuman(session: Session, id: string, text: string) {
  const body = z.string().trim().min(1).max(4000).parse(text);
  const conv = await ensureConversation(session, id);
  if (conv.status !== "HUMAN" || conv.assignedUserId !== session.userId) {
    await assumeConversation({ companyId: session.companyId, conversationId: id, userId: session.userId });
  }
  const msg = await prisma.message.create({
    data: { companyId: session.companyId, conversationId: id, role: "HUMAN", text: body, authorUserId: session.userId },
  });
  const delivery = await deliver(id, body, null, { humanize: false, messageId: msg.id });
  await prisma.message.update({ where: { id: msg.id }, data: { delivery } });
  await prisma.conversation.update({ where: { id }, data: { lastMessageAt: now() } });
}

export async function closeConversation(session: Session, id: string) {
  await ensureConversation(session, id);
  await prisma.handoff.updateMany({
    where: { conversationId: id, status: { in: ["OPEN", "ACCEPTED"] } },
    data: { status: "RESOLVED", resolvedAt: now() },
  });
  await prisma.conversation.update({ where: { id }, data: { status: "CLOSED" } });
}

// ---------------- agentes ----------------

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const agentUpdateSchema = z.object({
  name: z.string().trim().min(2).max(60),
  role: z.string().trim().min(2).max(80),
  teamRole: z.enum(["RECEPCAO", "VENDAS", "FOLLOWUP", "POS_VENDA", "GERAL"]).default("GERAL"),
  handoffWhen: z.string().trim().max(300).default(""),
  instructions: z.string().trim().min(20).max(8000),
  active: z.boolean(),
  llmProvider: z.enum(["auto", "anthropic", "openai", "gemini", "demo"]),
  llmModel: z.string().trim().max(80).nullable(),
  allowedActions: z.array(z.string()).refine((a) => a.every((x) => ALL_ACTION_KEYS.includes(x)), "ação desconhecida"),
  unitIds: z.array(z.string()),
  workingHours: z.array(z.object({ weekday: z.number().int().min(0).max(6), start: hhmm, end: hhmm })),
  outOfHoursMessage: z.string().trim().min(5).max(500),
});

export async function getAgent(session: Session, id: string) {
  const agent = await prisma.agent.findFirst({ where: { id, companyId: session.companyId }, include: { units: true } });
  if (!agent) throw new NotFoundError("Agente não encontrada");
  return agent;
}

export async function updateAgent(session: Session, id: string, input: unknown) {
  requireAdmin(session);
  await getAgent(session, id); // escopo antes da validação: id de outra empresa = 404
  const data = agentUpdateSchema.parse(input);
  const units = await prisma.unit.findMany({ where: { id: { in: data.unitIds }, companyId: session.companyId } });
  if (units.length !== data.unitIds.length) throw new NotFoundError("Unidade não encontrada");

  await prisma.$transaction([
    prisma.agent.update({
      where: { id },
      data: {
        name: data.name,
        role: data.role,
        teamRole: data.teamRole,
        handoffWhen: data.handoffWhen,
        instructions: data.instructions,
        active: data.active,
        llmProvider: data.llmProvider,
        llmModel: data.llmModel || null,
        allowedActions: data.allowedActions,
        workingHours: data.workingHours,
        outOfHoursMessage: data.outOfHoursMessage,
      },
    }),
    prisma.agentUnit.deleteMany({ where: { agentId: id } }),
    prisma.agentUnit.createMany({
      data: units.map((u) => ({ agentId: id, unitId: u.id, companyId: session.companyId })),
    }),
  ]);
}

// ---------------- unidades e documentos ----------------

export async function setUnitAgendaMode(session: Session, unitId: string, mode: AgendaMode) {
  requireAdmin(session);
  const parsed = z.enum(["ONLINE", "OFFLINE", "NOT_INTEGRATED"]).parse(mode);
  const res = await prisma.unit.updateMany({ where: { id: unitId, companyId: session.companyId }, data: { agendaMode: parsed } });
  if (!res.count) throw new NotFoundError("Unidade não encontrada");
}

export async function createDocument(session: Session, input: unknown) {
  requireAdmin(session);
  const data = z
    .object({
      title: z.string().trim().min(3).max(120),
      content: z.string().trim().min(10).max(50000),
      unitId: z.string().nullable().optional(),
    })
    .parse(input);
  if (data.unitId) {
    const unit = await prisma.unit.findFirst({ where: { id: data.unitId, companyId: session.companyId } });
    if (!unit) throw new NotFoundError("Unidade não encontrada");
  }
  return saveDocument({ companyId: session.companyId, unitId: data.unitId ?? null, ...data });
}

export async function deleteDocument(session: Session, id: string) {
  requireAdmin(session);
  const res = await prisma.document.deleteMany({ where: { id, companyId: session.companyId } });
  if (!res.count) throw new NotFoundError("Documento não encontrado");
}

// ---------------- painel inicial ----------------

export async function dashboard(session: Session) {
  const companyId = session.companyId;
  const since = new Date(now().getTime() - 7 * 24 * 3600_000);
  const [conversations, withBooking, leads, appts, handoffsOpen, errors] = await Promise.all([
    prisma.conversation.count({ where: { companyId, createdAt: { gte: since } } }),
    prisma.appointment.groupBy({
      by: ["conversationId"],
      where: { companyId, createdAt: { gte: since }, status: { in: ["CONFIRMED", "PENDING"] } },
    }),
    prisma.lead.count({ where: { companyId, createdAt: { gte: since } } }),
    prisma.appointment.groupBy({ by: ["status"], where: { companyId, createdAt: { gte: since } }, _count: true }),
    prisma.handoff.count({ where: { companyId, status: { in: ["OPEN", "ACCEPTED"] } } }),
    prisma.eventLog.count({ where: { companyId, level: "error", createdAt: { gte: since } } }),
  ]);
  const byStatus = Object.fromEntries(appts.map((a) => [a.status, a._count]));
  return {
    conversations,
    converted: withBooking.length,
    conversion: conversations ? Math.round((withBooking.length / conversations) * 100) : 0,
    leads,
    confirmed: byStatus.CONFIRMED ?? 0,
    pending: byStatus.PENDING ?? 0,
    failed: byStatus.FAILED ?? 0,
    handoffsOpen,
    errors,
  };
}
