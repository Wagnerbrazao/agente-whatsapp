import { json, withSession } from "@/lib/api";
import { updateQualificationFields } from "@/lib/services/growth";

export const PUT = withSession(async (req, session) => {
  await updateQualificationFields(session, await req.json());
  return json({ ok: true });
});
