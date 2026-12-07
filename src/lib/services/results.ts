// Relatório de resultados: o que o time de agentes entregou no período.
// Conta só conversas reais (exclui o simulador) e só dados da empresa da sessão.

import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import type { Session } from "../auth";
import { now } from "../time";

export const PERIODS = [7, 30, 90] as const;
export type PeriodDays = (typeof PERIODS)[number];

export function periodOf(value: string | undefined): PeriodDays {
  const n = Number(value);
  return (PERIODS as readonly number[]).includes(n) ? (n as PeriodDays) : 7;
}

export interface AgentResult {
  agentId: string;
  name: string;
  teamRole: string;
  conversations: number;
  replies: number;
  bookings: number;
  transfersOut: number;
  handoffs: number;
}

export interface ResultsReport {
  days: PeriodDays;
  since: Date;
  conversations: number;
  newLeads: number;
  bookings: number;
  bookedCents: number;
  /** agendamentos / leads novos, 0-100 */
  conversionPct: number;
  /** mediana, em segundos, da 1ª mensagem do cliente até a 1ª resposta do agente sair */
  firstReplyMedianSec: number | null;
  handoffsOpened: number;
  handoffsResolved: number;
  followUpsSent: number;
  followUpsAnswered: number;
  /** respostas que saíram pela fila / falharam de vez */
  delivered: number;
  deliveryFailed: number;
  lostReasons: Array<{ reason: string; count: number }>;
  agents: AgentResult[];
}

const num = (v: unknown) => Number(v ?? 0);

export async function resultsReport(session: Session, days: PeriodDays): Promise<ResultsReport> {
  const companyId = session.companyId;
  const since = new Date(now().getTime() - days * 24 * 3600_000);

  // conversas reais do período (não-simulador)
  const realConv = Prisma.sql`select id from "Conversation" where "companyId" = ${companyId} and "isTest" = false`;

  const [
    conversations,
    newLeads,
    booked,
    firstReply,
    handoffs,
    followUps,
    delivery,
    lost,
    agents,
    perAgentMsgs,
    perAgentActions,
    perAgentHandoffs,
  ] = await Promise.all([
    prisma.conversation.count({ where: { companyId, isTest: false, createdAt: { gte: since } } }),
    prisma.lead.count({ where: { companyId, createdAt: { gte: since }, NOT: { source: "simulador" } } }),
    prisma.$queryRaw<Array<{ n: bigint; cents: bigint | null }>>`
      select count(*) as n, sum("priceCents") as cents from "Appointment"
      where "companyId" = ${companyId} and "createdAt" >= ${since}
        and status in ('CONFIRMED','PENDING') and "conversationId" in (${realConv})`,
    prisma.$queryRaw<Array<{ median: number | null }>>`
      with firsts as (
        select c.id,
          (select min(m."createdAt") from "Message" m where m."conversationId" = c.id and m.role = 'CUSTOMER') as asked,
          (select coalesce(min(o."sentAt"), min(m."createdAt"))
             from "Message" m left join "OutboundMessage" o on o."messageId" = m.id and o.status = 'SENT'
            where m."conversationId" = c.id and m.role = 'AGENT') as answered
        from "Conversation" c
        where c."companyId" = ${companyId} and c."isTest" = false and c."createdAt" >= ${since}
      )
      select percentile_cont(0.5) within group (order by extract(epoch from answered - asked)) as median
      from firsts where asked is not null and answered is not null and answered >= asked`,
    prisma.handoff.groupBy({ by: ["status"], where: { companyId, createdAt: { gte: since }, conversationId: { in: await realConvIds(companyId, since) } }, _count: true }),
    prisma.$queryRaw<Array<{ sent: bigint; answered: bigint }>>`
      select
        count(*) filter (where status = 'SENT' and kind in ('free','template')) as sent,
        count(*) filter (where status = 'CANCELLED' and reason = 'cliente respondeu' and step > 0) as answered
      from "FollowUp" where "companyId" = ${companyId} and "createdAt" >= ${since}`,
    prisma.outboundMessage.groupBy({ by: ["status"], where: { companyId, createdAt: { gte: since } }, _count: true }),
    prisma.lead.groupBy({
      by: ["lostReason"],
      where: { companyId, lostAt: { gte: since }, NOT: { source: "simulador" } },
      _count: true,
      orderBy: { _count: { lostReason: "desc" } },
      take: 6,
    }),
    prisma.agent.findMany({ where: { companyId }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, teamRole: true } }),
    prisma.$queryRaw<Array<{ agent: string; convs: bigint; replies: bigint }>>`
      select m.data->>'agentId' as agent, count(distinct m."conversationId") as convs, count(*) as replies
      from "Message" m
      where m."companyId" = ${companyId} and m.role = 'AGENT' and m."createdAt" >= ${since}
        and m."conversationId" in (${realConv})
      group by 1`,
    prisma.$queryRaw<Array<{ agent: string; bookings: bigint; transfers: bigint }>>`
      select a."agentId" as agent,
        count(*) filter (where a.action = 'confirmar_agendamento') as bookings,
        count(*) filter (where a.action = 'transferir_para_agente') as transfers
      from "ActionLog" a
      where a."companyId" = ${companyId} and a.status = 'SUCCESS' and a."createdAt" >= ${since}
        and a."conversationId" in (${realConv})
      group by 1`,
    prisma.$queryRaw<Array<{ agent: string; n: bigint }>>`
      select a."agentId" as agent, count(*) as n
      from "ActionLog" a
      where a."companyId" = ${companyId} and a.status = 'SUCCESS' and a.action = 'transferir_para_humano'
        and a."createdAt" >= ${since} and a."conversationId" in (${realConv})
      group by 1`,
  ]);

  const bookings = num(booked[0]?.n);
  const byStatus = (rows: Array<{ status: string; _count: number }>, ...s: string[]) =>
    rows.filter((r) => s.includes(r.status)).reduce((a, r) => a + r._count, 0);
  const msgs = new Map(perAgentMsgs.map((r) => [r.agent, r]));
  const acts = new Map(perAgentActions.map((r) => [r.agent, r]));
  const hands = new Map(perAgentHandoffs.map((r) => [r.agent, num(r.n)]));

  return {
    days,
    since,
    conversations,
    newLeads,
    bookings,
    bookedCents: num(booked[0]?.cents),
    conversionPct: newLeads ? Math.round((bookings / newLeads) * 100) : 0,
    firstReplyMedianSec: firstReply[0]?.median == null ? null : Math.round(Number(firstReply[0].median)),
    handoffsOpened: byStatus(handoffs, "OPEN", "ACCEPTED", "RESOLVED"),
    handoffsResolved: byStatus(handoffs, "RESOLVED"),
    followUpsSent: num(followUps[0]?.sent),
    followUpsAnswered: num(followUps[0]?.answered),
    delivered: byStatus(delivery, "SENT"),
    deliveryFailed: byStatus(delivery, "FAILED"),
    lostReasons: lost.map((l) => ({ reason: l.lostReason ?? "Sem motivo", count: l._count })),
    agents: agents.map((a) => ({
      agentId: a.id,
      name: a.name,
      teamRole: a.teamRole,
      conversations: num(msgs.get(a.id)?.convs),
      replies: num(msgs.get(a.id)?.replies),
      bookings: num(acts.get(a.id)?.bookings),
      transfersOut: num(acts.get(a.id)?.transfers),
      handoffs: hands.get(a.id) ?? 0,
    })),
  };
}

async function realConvIds(companyId: string, since: Date) {
  const rows = await prisma.handoff.findMany({ where: { companyId, createdAt: { gte: since } }, select: { conversationId: true } });
  if (!rows.length) return [];
  const real = await prisma.conversation.findMany({
    where: { id: { in: [...new Set(rows.map((r) => r.conversationId))] }, isTest: false },
    select: { id: true },
  });
  return real.map((r) => r.id);
}
