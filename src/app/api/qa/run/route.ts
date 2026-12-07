import { json, withSession } from "@/lib/api";
import { runSuite } from "@/lib/services/qa";

// Cada caso é uma conversa completa com o modelo: a suíte pode levar alguns minutos.
export const maxDuration = 300;

export const POST = withSession(async (_req, session) => {
  const run = await runSuite(session);
  return json({ id: run.id, passed: run.passed, failed: run.failed });
});
