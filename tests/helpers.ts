import { prisma } from "@/lib/db";
import { setProviderOverride } from "@/lib/llm";
import type { LlmProvider, LlmRequest, LlmResponse, ToolCall } from "@/lib/llm/types";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth";
import { receiveInbound } from "@/lib/services/inbound";
import { seedDatabase } from "../prisma/seed-data";

export async function seed() {
  setProviderOverride(null);
  return seedDatabase(prisma);
}

let counter = 0;

export async function say(agentId: string, phone: string, text: string, externalId?: string) {
  const agent = await prisma.agent.findUniqueOrThrow({ where: { id: agentId } });
  return receiveInbound({
    provider: "simulator",
    externalId: externalId ?? `t-${Date.now()}-${++counter}`,
    companyId: agent.companyId,
    agentId,
    channel: "SIMULATOR",
    phone,
    name: "Marina Souza",
    text,
  });
}

export async function conversationOf(phone: string) {
  return prisma.conversation.findFirstOrThrow({ where: { contact: { phone } }, orderBy: { createdAt: "desc" } });
}

export async function messages(conversationId: string) {
  return prisma.message.findMany({ where: { conversationId }, orderBy: { createdAt: "asc" } });
}

export async function lastAgentText(conversationId: string) {
  const m = await prisma.message.findFirst({
    where: { conversationId, role: "AGENT" },
    orderBy: { createdAt: "desc" },
  });
  return m?.text ?? "";
}

export async function toolResults(conversationId: string) {
  const rows = await prisma.message.findMany({ where: { conversationId, role: "TOOL_RESULT" }, orderBy: { createdAt: "asc" } });
  return rows.flatMap((r) => (r.data as any).results as Array<{ name: string; content: string; isError?: boolean }>);
}

export function cookieFor(session: { userId: string; companyId: string; role: "ADMIN" | "ATTENDANT"; unitId: string | null; name: string }) {
  return `${SESSION_COOKIE}=${createSessionToken(session)}`;
}

/** Provedor roteirizado: cada chamada consome o próximo passo (função do request). */
export class ScriptedProvider implements LlmProvider {
  name = "scripted";
  constructor(private steps: Array<(req: LlmRequest) => LlmResponse | Promise<LlmResponse>>) {}
  async generate(req: LlmRequest): Promise<LlmResponse> {
    const step = this.steps.shift();
    if (!step) return { text: "fim", toolCalls: [], stopReason: "end_turn" };
    return step(req);
  }
}

let seq = 0;
export const callTool = (name: string, args: Record<string, unknown>): LlmResponse => ({
  text: "",
  toolCalls: [{ id: `tc_${++seq}`, name, args } as ToolCall],
  stopReason: "tool_use",
});
export const reply = (text: string): LlmResponse => ({ text, toolCalls: [], stopReason: "end_turn" });

export function useScript(steps: Array<(req: LlmRequest) => LlmResponse | Promise<LlmResponse>>) {
  setProviderOverride(new ScriptedProvider(steps));
}

export function tomorrowLocal(): string {
  const d = new Date(Date.now() + 24 * 3600_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(d);
}
