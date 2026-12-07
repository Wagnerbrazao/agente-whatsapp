import { Prisma } from "@prisma/client";
import { prisma } from "./db";

export async function logEvent(input: {
  companyId?: string | null;
  conversationId?: string | null;
  level: "error" | "warn" | "info";
  source: string;
  message: string;
  data?: unknown;
}) {
  try {
    await prisma.eventLog.create({
      data: {
        companyId: input.companyId ?? null,
        conversationId: input.conversationId ?? null,
        level: input.level,
        source: input.source,
        message: input.message.slice(0, 2000),
        data: (input.data ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
  } catch (err) {
    console.error("[logEvent] falhou", err, input);
  }
}
