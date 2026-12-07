import { json, withSession, type IdParams } from "@/lib/api";
import { getConversationDetail } from "@/lib/services/panel";

export const GET = withSession<IdParams>(async (_req, session, { params }) => {
  const { id } = await params;
  return json(await getConversationDetail(session, id));
});
