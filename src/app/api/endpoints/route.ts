import { json, withSession } from "@/lib/api";
import { createEndpoint } from "@/lib/services/endpoints";

export const POST = withSession(async (req, session) => {
  const ep = await createEndpoint(session, await req.json());
  return json({ id: ep.id }, 201);
});
