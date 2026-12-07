import { json, withSession, type IdParams } from "@/lib/api";
import { testEndpoint } from "@/lib/services/endpoints";

export const POST = withSession<IdParams>(async (req, session, { params }) => {
  return json(await testEndpoint(session, (await params).id, await req.json().catch(() => ({}))));
});
