import { json, withSession } from "@/lib/api";
import { whatsappAction, whatsappStatus } from "@/lib/services/whatsapp";

export const GET = withSession(async (_req, session) => json(await whatsappStatus(session)));

export const POST = withSession(async (req, session) => {
  const { action } = (await req.json().catch(() => ({}))) as { action?: string };
  await whatsappAction(session, String(action ?? ""));
  return json({ ok: true });
});
