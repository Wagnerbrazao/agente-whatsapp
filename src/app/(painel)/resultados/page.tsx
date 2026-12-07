import Link from "next/link";
import { AgentAvatar } from "@/components/AgentAvatar";
import { brl } from "@/components/ui";
import { TEAM_ROLE_LABELS } from "@/lib/agent/prompt";
import { PERIODS, periodOf, resultsReport } from "@/lib/services/results";
import { requireSession } from "@/lib/session";

function duration(sec: number | null) {
  if (sec == null) return "—";
  if (sec < 90) return `${sec} s`;
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  return `${(sec / 3600).toFixed(1).replace(".", ",")} h`;
}

export default async function ResultsPage({ searchParams }: { searchParams: Promise<{ dias?: string }> }) {
  const session = await requireSession();
  const days = periodOf((await searchParams).dias);
  const r = await resultsReport(session, days);
  const answeredPct = r.followUpsSent ? Math.round((r.followUpsAnswered / r.followUpsSent) * 100) : 0;

  return (
    <>
      <div className="spread">
        <h1>Resultados</h1>
        <nav className="row" aria-label="Período">
          {PERIODS.map((p) => (
            <Link key={p} href={`/resultados?dias=${p}`} className={`btn ${p === days ? "primary" : ""}`} aria-current={p === days ? "page" : undefined}>
              {p} dias
            </Link>
          ))}
        </nav>
      </div>
      <p className="sub">
        O que o time de agentes entregou nos últimos {days} dias, só com conversas reais do WhatsApp (o simulador fica de fora).
      </p>

      <div className="grid kpis">
        <div className="card kpi highlight">
          <div className="label">Contatos que agendaram</div>
          <div className="value">{r.conversionPct}%</div>
          <div className="small">{r.bookings} de {r.newLeads} contatos novos</div>
        </div>
        <div className="card kpi">
          <div className="label">Valor agendado</div>
          <div className="value">{brl(r.bookedCents)}</div>
        </div>
        <div className="card kpi">
          <div className="label">Conversas novas</div>
          <div className="value">{r.conversations}</div>
        </div>
        <div className="card kpi">
          <div className="label">Tempo até a 1ª resposta (mediana)</div>
          <div className="value">{duration(r.firstReplyMedianSec)}</div>
          <div className="small muted">inclui digitação simulada e fila</div>
        </div>
        <div className="card kpi">
          <div className="label">Follow-ups respondidos</div>
          <div className="value">{r.followUpsSent ? `${answeredPct}%` : "—"}</div>
          <div className="small muted">{r.followUpsAnswered} de {r.followUpsSent} enviados</div>
        </div>
        <div className="card kpi">
          <div className="label">Encaminhados a humano</div>
          <div className="value">{r.handoffsOpened}</div>
          <div className="small muted">{r.handoffsResolved} resolvidos</div>
        </div>
      </div>

      <h2>Por agente</h2>
      <table>
        <thead>
          <tr>
            <th>Agente</th>
            <th className="num">Conversas</th>
            <th className="num">Mensagens</th>
            <th className="num">Agendamentos</th>
            <th className="num">Passou para colega</th>
            <th className="num">Chamou humano</th>
          </tr>
        </thead>
        <tbody>
          {r.agents.map((a) => (
            <tr key={a.agentId}>
              <td>
                <div className="row" style={{ gap: 10, flexWrap: "nowrap" }}>
                  <AgentAvatar name={a.name} role={a.teamRole} size={28} />
                  <div>
                    <Link href={`/agentes/${a.agentId}`}><strong>{a.name}</strong></Link>
                    <div className="small muted">{TEAM_ROLE_LABELS[a.teamRole] ?? a.teamRole}</div>
                  </div>
                </div>
              </td>
              <td className="num">{a.conversations}</td>
              <td className="num">{a.replies}</td>
              <td className="num">{a.bookings}</td>
              <td className="num">{a.transfersOut}</td>
              <td className="num">{a.handoffs}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", marginTop: 22 }}>
        <section className="card">
          <h2>Por que os leads se perderam</h2>
          {r.lostReasons.length ? (
            <ul className="plain">
              {r.lostReasons.map((l) => (
                <li key={l.reason} className="spread">
                  <span>{l.reason}</span>
                  <strong>{l.count}</strong>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Nenhum lead perdido no período.</p>
          )}
        </section>
        <section className="card">
          <h2>Entrega no WhatsApp</h2>
          <ul className="plain">
            <li className="spread"><span>Mensagens entregues pela fila</span><strong>{r.delivered}</strong></li>
            <li className="spread"><span>Falharam depois de 3 tentativas</span><strong>{r.deliveryFailed}</strong></li>
          </ul>
          {r.deliveryFailed > 0 && (
            <p className="small">
              Veja o motivo em <Link href="/registros">Ações e erros</Link>. Normalmente é o número desconectado: reconecte em{" "}
              <Link href="/whatsapp">WhatsApp</Link>.
            </p>
          )}
        </section>
      </div>
    </>
  );
}
