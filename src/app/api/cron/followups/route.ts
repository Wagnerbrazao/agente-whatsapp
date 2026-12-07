// Processa os follow-ups vencidos. Para um agendador externo (cron do servidor, Vercel Cron):
//   POST /api/cron/followups  com  Authorization: Bearer $CRON_SECRET
// O worker interno (src/instrumentation.ts) faz o mesmo a cada 30 s quando FOLLOWUP_WORKER=true.
import { timingSafeEqual } from "node:crypto";
import { json } from "@/lib/api";
import { getSessionFromRequest } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { processDueFollowUps } from "@/lib/services/followup";

function validSecret(req: Request) {
  const secret = process.env.CRON_SECRET;
  const got = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || !got) return false;
  const a = Buffer.from(secret);
  const b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  if (validSecret(req)) return json(await processDueFollowUps({ limit: 50 }));

  // Admin no painel: processa só as conversas da própria empresa
  const session = getSessionFromRequest(req);
  if (!session) return json({ error: "não autenticado" }, 401);
  if (session.role !== "ADMIN") return json({ error: "Apenas administradores" }, 403);
  const due = await prisma.followUp.findMany({
    where: { companyId: session.companyId, status: "SCHEDULED", dueAt: { lte: new Date() } },
    select: { conversationId: true },
    distinct: ["conversationId"],
    take: 50,
  });
  const total = { sent: 0, skipped: 0, closed: 0, failed: 0, deferred: 0 };
  for (const d of due) {
    const r = await processDueFollowUps({ conversationId: d.conversationId });
    for (const k of Object.keys(total) as Array<keyof typeof total>) total[k] += r[k];
  }
  return json(total);
}
