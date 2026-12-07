import Link from "next/link";
import { AgentAvatar } from "@/components/AgentAvatar";
import { brl } from "@/components/ui";
import { TEAM_ROLE_LABELS } from "@/lib/agent/prompt";
import { prisma } from "@/lib/db";
import { resolveProviderName } from "@/lib/llm";
import { growthStats } from "@/lib/services/growth";
import { dashboard } from "@/lib/services/panel";
import { requireSession } from "@/lib/session";

const ORDER = ["RECEPCAO", "VENDAS", "FOLLOWUP", "POS_VENDA", "GERAL"];
const OPEN_SHADES = ["#b9c2f5", "#7d8ff0", "#2a43d9", "#1d31b0"];

export default async function Home() {
  const session = await requireSession();
  const [d, g, agents, load] = await Promise.all([
    dashboard(session),
    growthStats(session.companyId),
    prisma.agent.findMany({ where: { companyId: session.companyId }, select: { id: true, name: true, teamRole: true, active: true, role: true } }),
    prisma.conversation.groupBy({
      by: ["agentId"],
      where: { companyId: session.companyId, status: { not: "CLOSED" } },
      _count: true,
    }),
  ]);
  agents.sort((a, b) => ORDER.indexOf(a.teamRole) - ORDER.indexOf(b.teamRole));
  const openBy = new Map(load.map((l) => [l.agentId, l._count]));
  const openTotal = g.funnel.filter((s) => s.kind === "OPEN").reduce((sum, s) => sum + s.valueCents, 0);
  const leadsTotal = g.funnel.reduce((s, f) => s + f.count, 0);
  let shade = 0;
  const funnel = g.funnel.map((s) => ({
    ...s,
    color: s.kind === "WON" ? "var(--ok)" : s.kind === "LOST" ? "var(--danger)" : OPEN_SHADES[Math.min(shade++, OPEN_SHADES.length - 1)],
  }));
  const llm = resolveProviderName();

  return (
    <>
      <h1>Visão geral</h1>
      <p className="sub">Últimos 7 dias de atendimento. O número que importa: quantas conversas viraram agendamento.</p>

      <section className="hero">
        <div className="card headline">
          <div>
            <div className="eyebrow">Conversão em agendamento</div>
            <div className="bignum">
              {d.conversion}
              <small>%</small>
            </div>
            <p>
              {d.converted} de {d.conversations} {d.conversations === 1 ? "conversa terminou" : "conversas terminaram"} com horário marcado.
            </p>
          </div>
          <div className="facts">
            <div><strong>{d.confirmed}</strong>confirmados</div>
            <div><strong>{d.pending}</strong>aguardando unidade</div>
            <div><strong>{d.leads}</strong>leads novos</div>
          </div>
        </div>

        <div className="card">
          <div className="spread" style={{ marginBottom: 8 }}>
            <h2 style={{ margin: 0 }}>Seu time agora</h2>
            <Link href="/agentes" className="small">Gerenciar time</Link>
          </div>
          <div className="roster">
            {agents.map((a) => (
              <Link key={a.id} href={`/agentes/${a.id}`} className="member">
                <AgentAvatar name={a.name} role={a.teamRole} size={38} live={a.active} />
                <span className="who">
                  <strong>{a.name}</strong>
                  <span>{TEAM_ROLE_LABELS[a.teamRole]}{a.active ? "" : " · pausado"}</span>
                </span>
                <span className="load">
                  <b>{openBy.get(a.id) ?? 0}</b>
                  em conversa
                </span>
              </Link>
            ))}
          </div>
        </div>
      </section>

      <section className="card">
        <div className="spread" style={{ marginBottom: 4 }}>
          <h2 style={{ margin: 0 }}>Funil agora</h2>
          <span className="small muted">
            {leadsTotal} leads · {brl(openTotal)} em negociação · <Link href="/funil">abrir funil</Link>
          </span>
        </div>
        <div className="funnelbar" role="img" aria-label={funnel.map((s) => `${s.name}: ${s.count}`).join(", ")}>
          {leadsTotal > 0 && funnel.filter((s) => s.count > 0).map((s) => <span key={s.key} style={{ flex: s.count, background: s.color }} />)}
        </div>
        <div className="funnellegend">
          {funnel.map((s) => (
            <div key={s.key}>
              <b>{s.count}</b>
              <span><i style={{ background: s.color }} />{s.name}</span>
            </div>
          ))}
        </div>
      </section>

      <div className="stat-row">
        <div className="stat"><div className="label">Conversas</div><div className="value">{d.conversations}</div></div>
        <div className="stat"><div className="label">Follow-ups enviados</div><div className="value">{g.followSent}</div></div>
        <div className="stat"><div className="label">Responderam ao follow-up</div><div className="value">{g.recovered}</div></div>
        <div className="stat"><div className="label">Perdidos sem resposta</div><div className="value">{g.lostNoReply}</div></div>
        <Link href="/encaminhamentos" className="stat" style={{ color: "inherit", textDecoration: "none" }}>
          <div className="label">Esperando um humano</div>
          <div className="value">{d.handoffsOpen}</div>
        </Link>
        <Link href="/registros" className={`stat ${d.errors ? "alert" : ""}`} style={{ color: "inherit", textDecoration: "none" }}>
          <div className="label">Erros · reservas falhas</div>
          <div className="value">{d.errors} · {d.failed}</div>
        </Link>
      </div>

      <p className="small muted">
        Modelo de IA em uso: <span className="badge accent">{llm}</span>
        {llm === "demo" && " · sem chave configurada, o modo demonstração responde. Configure ANTHROPIC_API_KEY, OPENAI_API_KEY ou GEMINI_API_KEY no .env."}
        {" "}· Teste qualquer fluxo no <Link href="/simulador">simulador</Link>.
      </p>
    </>
  );
}
