import { json, withSession, type IdParams } from "@/lib/api";
import { deleteDocument } from "@/lib/services/panel";

export const DELETE = withSession<IdParams>(async (_req, session, { params }) => {
  const { id } = await params;
  await deleteDocument(session, id);
  return json({ ok: true });
});
