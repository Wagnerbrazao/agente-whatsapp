import { json, withSession, type IdParams } from "@/lib/api";
import { getAgent, updateAgent } from "@/lib/services/panel";

export const GET = withSession<IdParams>(async (_req, session, { params }) => {
  const { id } = await params;
  return json(await getAgent(session, id));
});

export const PUT = withSession<IdParams>(async (req, session, { params }) => {
  const { id } = await params;
  await updateAgent(session, id, await req.json());
  return json({ ok: true });
});
