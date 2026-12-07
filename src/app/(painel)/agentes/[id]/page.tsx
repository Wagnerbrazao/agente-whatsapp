import { notFound } from "next/navigation";
import { AgentForm } from "@/components/AgentForm";
import { ACTIONS } from "@/lib/agent/tools";
import { PLATFORM_RULES } from "@/lib/agent/prompt";
import { prisma } from "@/lib/db";
import { requireSession } from "@/lib/session";

export default async function AgentPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  const agent = await prisma.agent.findFirst({ where: { id, companyId: session.companyId }, include: { units: true } });
  if (!agent) notFound();
  const units = await prisma.unit.findMany({ where: { companyId: session.companyId }, orderBy: { name: "asc" } });
  const channels = await prisma.channelAccount.findMany({ where: { companyId: session.companyId, agentId: agent.id } });
  return (
    <>
      <h1>{agent.name}</h1>
      <p className="sub">
        Canais: {channels.map((c) => `${c.displayName ?? c.provider} (${c.externalId})`).join(", ") || "nenhum"} · simulador sempre disponível
      </p>
      <AgentForm
        canEdit={session.role === "ADMIN"}
        agent={{
          id: agent.id,
          name: agent.name,
          role: agent.role,
          teamRole: agent.teamRole,
          handoffWhen: agent.handoffWhen,
          instructions: agent.instructions,
          active: agent.active,
          llmProvider: agent.llmProvider,
          llmModel: agent.llmModel,
          allowedActions: agent.allowedActions,
          unitIds: agent.units.map((u) => u.unitId),
          workingHours: agent.workingHours as Array<{ weekday: number; start: string; end: string }>,
          outOfHoursMessage: agent.outOfHoursMessage,
        }}
        units={units.map((u) => ({ id: u.id, name: u.name, city: u.city }))}
        actions={ACTIONS.map((a) => ({ key: a.key, label: a.label }))}
        platformRules={PLATFORM_RULES}
      />
    </>
  );
}
