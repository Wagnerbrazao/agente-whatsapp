import { json, withSession, type IdParams } from "@/lib/api";
import { deleteEndpoint, updateEndpoint } from "@/lib/services/endpoints";

export const PATCH = withSession<IdParams>(async (req, session, { params }) => {
  await updateEndpoint(session, (await params).id, await req.json());
  return json({ ok: true });
});

export const DELETE = withSession<IdParams>(async (_req, session, { params }) => {
  await deleteEndpoint(session, (await params).id);
  return json({ ok: true });
});
