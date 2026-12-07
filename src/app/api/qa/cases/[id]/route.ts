import { json, withSession, type IdParams } from "@/lib/api";
import { deleteCase } from "@/lib/services/qa";

export const DELETE = withSession<IdParams>(async (_req, session, { params }) => {
  await deleteCase(session, (await params).id);
  return json({ ok: true });
});
