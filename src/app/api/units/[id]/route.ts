import type { AgendaMode } from "@prisma/client";
import { json, withSession, type IdParams } from "@/lib/api";
import { setUnitAgendaMode } from "@/lib/services/panel";

export const PATCH = withSession<IdParams>(async (req, session, { params }) => {
  const { id } = await params;
  const body = (await req.json()) as { agendaMode?: AgendaMode };
  await setUnitAgendaMode(session, id, body.agendaMode as AgendaMode);
  return json({ ok: true });
});
