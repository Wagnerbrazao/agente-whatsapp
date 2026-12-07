import { json, withSession } from "@/lib/api";
import { addDefaultCases } from "@/lib/services/qa";

export const POST = withSession(async (_req, session) => json({ added: await addDefaultCases(session) }));
