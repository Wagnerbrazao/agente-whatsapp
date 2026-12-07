import Link from "next/link";
import { QaCaseForm, QaDefaultsButton, QaDeleteCase, QaRunButton } from "@/components/QaPanel";
import { dt } from "@/components/ui";
import { ACTIONS, ENDPOINT_PREFIX } from "@/lib/agent/tools";
import { prisma } from "@/lib/db";
import { expectOf, lastRuns, listCases, type QaExpect } from "@/lib/services/qa";
import { requireSession } from "@/lib/session";

function describe(e: QaExpect) {
  const parts: string[] = [];
  if (e.tool) parts.push(`chama ${e.tool}`);
  if (e.noTool) parts.push(`não chama ${e.noTool}`);
  if (e.handoff === true) parts.push("encaminha para humano");
  if (e.handoff === false) parts.push("não encaminha");
  if (e.contains?.length) parts.push(`contém ${e.contains.map((t) => `"${t}"`).join(", ")}`);
  if (e.notContains?.length) parts.push(`não contém ${e.notContains.map((t) => `"${t}"`).join(", ")}`);
  return parts.join(" · ") || "só precisa responder";
}

export default async function QualityPage() {
  const session = await requireSession();
  const [cases, runs, endpoints] = await Promise.all([
    listCases(session.companyId),
    lastRuns(session.companyId),
    prisma.apiEndpoint.findMany({ where: { companyId: session.companyId }, select: { toolName: true, name: true } }),
  ]);
  const admin = session.role === "ADMIN";
  const tools = [
    ...ACTIONS.flatMap((a) => a.tools.map((t) => ({ name: t, label: t }))),
    ...endpoints.map((e) => ({ name: `${ENDPOINT_PREFIX}${e.toolName}`, label: `${e.name} (integração)` })),
  ];
  const last = runs[0];

  return (
    <>
      <div className="spread">
        <h1>Controle de qualidade</h1>
        {admin && <QaRunButton disabled={!cases.length} />}
      </div>
      <p className="sub">
        Casos de teste rodados contra o time de agentes no modo simulador: cada caso abre uma conversa de teste, manda a mensagem e
        confere as ações chamadas, o encaminhamento e o texto da resposta. Rode depois de mudar instruções, preços ou integrações.
      </p>

      {last && (
        <div className="grid kpis">
          <div className={`card kpi ${last.failed === 0 ? "highlight" : ""}`}>
            <div className="label">Última rodada</div>
            <div className="value">{last.passed}/{last.passed + last.failed}</div>
            <div className="small">{last.finishedAt ? dt(last.finishedAt) : "em andamento"}</div>
          </div>
        </div>
      )}

      {last && (
        <table style={{ marginBottom: 22 }}>
          <thead>
            <tr><th>Caso</th><th>Resultado</th><th>O que o agente fez</th><th></th></tr>
          </thead>
          <tbody>
            {last.results.map((r) => (
              <tr key={r.caseId}>
                <td><strong>{r.name}</strong></td>
                <td>
                  <span className={`badge ${r.ok ? "ok" : "danger"}`}>{r.ok ? "Passou" : "Falhou"}</span>
                  {!r.ok && <div className="small" style={{ marginTop: 4 }}>{r.reasons.join("; ")}</div>}
                </td>
                <td className="small">
                  {r.tools.length ? <div className="muted">Ações: {r.tools.join(", ")}</div> : null}
                  {r.reply.slice(0, 220)}{r.reply.length > 220 ? "…" : ""}
                </td>
                <td>{r.conversationId && <Link href={`/conversas/${r.conversationId}`}>Ver conversa</Link>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="spread">
        <h2 style={{ margin: 0 }}>Casos ({cases.length})</h2>
        {admin && <QaDefaultsButton />}
      </div>
      {cases.length === 0 ? (
        <div className="notice info">Nenhum caso ainda. Comece pelos 6 casos padrão: caminho feliz, fora do escopo, pede humano, reclamação, dado inválido e manipulação.</div>
      ) : (
        <table style={{ marginBottom: 22 }}>
          <thead><tr><th>Caso</th><th>Mensagem</th><th>Esperado</th><th></th></tr></thead>
          <tbody>
            {cases.map((c) => (
              <tr key={c.id}>
                <td><strong>{c.name}</strong></td>
                <td className="small">{c.message}</td>
                <td className="small">{describe(expectOf(c.expect))}</td>
                <td>{admin && <QaDeleteCase id={c.id} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {runs.length > 1 && (
        <>
          <h2>Rodadas anteriores</h2>
          <ul className="plain card" style={{ marginBottom: 22 }}>
            {runs.slice(1).map((r) => (
              <li key={r.id} className="spread"><span>{dt(r.startedAt)}</span><strong>{r.passed}/{r.passed + r.failed} passaram</strong></li>
            ))}
          </ul>
        </>
      )}

      {admin && <QaCaseForm tools={tools} />}
    </>
  );
}
