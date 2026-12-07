import { json, withSession } from "@/lib/api";
import { createCase } from "@/lib/services/qa";

export const POST = withSession(async (req, session) => {
  const c = await createCase(session, await req.json());
  return json({ id: c.id }, 201);
});
