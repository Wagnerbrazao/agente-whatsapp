import { prisma } from "@/lib/db";
import { resolveProviderName } from "@/lib/llm";

export async function GET() {
  await prisma.$queryRaw`SELECT 1`;
  return Response.json({ ok: true, llm: resolveProviderName() });
}
