import { json, withSession } from "@/lib/api";
import { updateBranding } from "@/lib/services/branding";

export const PUT = withSession(async (req, session) => {
  await updateBranding(session, await req.json());
  return json({ ok: true });
});
