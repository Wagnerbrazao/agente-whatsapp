import { json, withSession } from "@/lib/api";
import { createAgent } from "@/lib/services/growth";

/** Novo agente do time a partir de um papel (modelo de instruções e ações). */
export const POST = withSession(async (req, session) => {
  const agent = await createAgent(session, await req.json());
  return json({ id: agent.id }, 201);
});
