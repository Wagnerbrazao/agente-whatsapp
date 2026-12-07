import { z } from "zod";
import { json, withSession } from "@/lib/api";
import { setEntryAgent } from "@/lib/services/growth";

/** Define o agente de entrada dos números da empresa (onde as conversas novas começam). */
export const POST = withSession(async (req, session) => {
  const { agentId } = z.object({ agentId: z.string() }).parse(await req.json());
  await setEntryAgent(session, agentId);
  return json({ ok: true });
});
