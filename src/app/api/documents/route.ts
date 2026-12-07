import { json, withSession } from "@/lib/api";
import { createDocument } from "@/lib/services/panel";

export const POST = withSession(async (req, session) => {
  const doc = await createDocument(session, await req.json());
  return json({ id: doc.id }, 201);
});
