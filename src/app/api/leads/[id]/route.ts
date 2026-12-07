import { json, withSession, type IdParams } from "@/lib/api";
import { setLeadStage } from "@/lib/services/growth";

/** Move o lead de etapa no funil (painel). */
export const PATCH = withSession<IdParams>(async (req, session, { params }) => {
  const { id } = await params;
  await setLeadStage(session, id, await req.json());
  return json({ ok: true });
});
