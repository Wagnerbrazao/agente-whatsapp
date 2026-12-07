import { json, withSession } from "@/lib/api";
import { verifyDomain } from "@/lib/services/branding";

export const POST = withSession(async (_req, session) => json(await verifyDomain(session)));
