import { Simulator } from "@/components/Simulator";
import { prisma } from "@/lib/db";
import { requireSession } from "@/lib/session";

export default async function SimulatorPage() {
  const session = await requireSession();
  const [agents, units, channel] = await Promise.all([
    prisma.agent.findMany({ where: { companyId: session.companyId, active: true }, orderBy: { name: "asc" } }),
    prisma.unit.findMany({ where: { companyId: session.companyId }, orderBy: { name: "asc" } }),
    prisma.channelAccount.findFirst({ where: { companyId: session.companyId } }),
  ]);
  return (
    <>
      <h1>Simulador de conversa</h1>
      <p className="sub">
        Usa o mesmo fluxo do WhatsApp (ingestão, time de agentes, ações, funil e follow-up), sem enviar nada para fora. As
        conversas ficam marcadas como teste. O cabeçalho mostra quem do time está com a conversa.
      </p>
      <Simulator
        agents={agents.map((a) => ({ id: a.id, name: a.name, teamRole: a.teamRole }))}
        entryId={channel?.agentId ?? null}
        units={units.map((u) => ({ id: u.id, name: u.name, agendaMode: u.agendaMode }))}
      />
    </>
  );
}
