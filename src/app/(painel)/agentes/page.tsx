import Link from "next/link";
import { NewAgentForm } from "@/components/NewAgentForm";
import { EntryAgentSelect } from "@/components/EntryAgentSelect";
import { AgentAvatar, roleColor } from "@/components/AgentAvatar";
import { Badge } from "@/components/ui";
import { TEAM_ROLE_LABELS } from "@/lib/agent/prompt";
import { prisma } from "@/lib/db";
import { requireSession } from "@/lib/session";

const ORDER = ["RECEPCAO", "VENDAS", "FOLLOWUP", "POS_VENDA", "GERAL"];

export default async function TeamPage() {
  const session = await requireSession();
  const [agents, channels, policy, convCounts] = await Promise.all([
    prisma.agent.findMany({ where: { companyId: session.companyId }, include: { units: true } }),
    prisma.channelAccount.findMany({ where: { companyId: session.companyId } }),
    prisma.followUpPolicy.findUnique({ where: { companyId: session.companyId } }),
    prisma.conversation.groupBy({ by: ["agentId"], where: { companyId: session.companyId, status: { not: "CLOSED" } }, _count: true }),
  ]);
  agents.sort((a, b) => ORDER.indexOf(a.teamRole) - ORDER.indexOf(b.teamRole) || a.name.localeCompare(b.name));
  const entryId = channels[0]?.agentId ?? null;
  const open = new Map(convCounts.map((c) => [c.agentId, c._count]));

  return (
    <>
      <h1>Time de agentes</h1>
      <p className="sub">
        Cada agente tem um papel. A conversa começa no agente de entrada e passa entre os colegas (ação “Passar para outro agente”)
        conforme o que o cliente precisa; o cliente fala com um número só. Atendentes humanos entram pelo encaminhamento.
      </p>
      <div className="team">
        {agents.map((a) => (
          <div key={a.id} className="card" style={{ ["--av" as string]: roleColor(a.teamRole) }}>
            <div className="spread" style={{ margin: "4px 0 0" }}>
              <span className="ident">
                <AgentAvatar name={a.name} role={a.teamRole} size={44} live={a.active} />
                <span>
                  <h2>{a.name}</h2>
                  <span className="role">{TEAM_ROLE_LABELS[a.teamRole]}</span>
                </span>
              </span>
              {!a.active && <Badge value="warn" label="Pausado" />}
            </div>
            <div className="small">
              {a.id === entryId && <span className="tag">entrada do WhatsApp</span>}
              {policy?.agentId === a.id && <span className="tag">escreve os follow-ups</span>}
            </div>
            <p className="small muted" style={{ minHeight: 40, margin: 0 }}>{a.handoffWhen || a.role}</p>
            <div className="small muted">
              {a.allowedActions.length} ações · {a.units.length} unidades · {open.get(a.id) ?? 0} conversas abertas · <span className="mono">{a.llmProvider}</span>
            </div>
            <div style={{ marginTop: "auto" }}><Link href={`/agentes/${a.id}`} className="btn">Configurar</Link></div>
          </div>
        ))}
      </div>
      {session.role === "ADMIN" && (
        <div className="grid" style={{ gridTemplateColumns: "1fr 1fr", alignItems: "start" }}>
          <div className="card">
            <h2>Novo agente</h2>
            <p className="small muted">Começa com instruções e ações do papel escolhido; depois ajuste em Configurar.</p>
            <NewAgentForm roles={ORDER.map((r) => ({ key: r, label: TEAM_ROLE_LABELS[r] }))} />
          </div>
          <div className="card">
            <h2>Agente de entrada</h2>
            <p className="small muted">Quem atende as conversas novas que chegam pelos números da empresa.</p>
            <EntryAgentSelect agents={agents.map((a) => ({ id: a.id, name: a.name }))} entryId={entryId} disabled={!channels.length} />
          </div>
        </div>
      )}
    </>
  );
}
