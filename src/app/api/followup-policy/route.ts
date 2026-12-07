import { json, withSession } from "@/lib/api";
import { updateFollowUpPolicy } from "@/lib/services/growth";

export const PUT = withSession(async (req, session) => {
  await updateFollowUpPolicy(session, await req.json());
  return json({ ok: true });
});
