import Link from "next/link";
import { LeadStageSelect } from "@/components/LeadStageSelect";
import { QualificationFieldsForm } from "@/components/QualificationFieldsForm";
import { brl, dt, phoneFmt } from "@/components/ui";
import { prisma } from "@/lib/db";
import { pipelineBoard } from "@/lib/services/growth";
import { qualificationFieldsOf } from "@/lib/services/pipeline";
import { requireSession } from "@/lib/session";

const TONE: Record<string, string> = { OPEN: "accent", WON: "ok", LOST: "danger" };

export default async function FunnelPage() {
  const session = await requireSession();
  const [{ stages, leads }, company, units] = await Promise.all([
    pipelineBoard(session),
    prisma.company.findUniqueOrThrow({ where: { id: session.companyId } }),
    prisma.unit.findMany({ where: { companyId: session.companyId } }),
  ]);
  const unitName = new Map(units.map((u) => [u.id, u.name]));
  const fields = qualificationFieldsOf(company.qualificationFields);
  const stageOptions = stages.map((s) => ({ id: s.id, name: s.name, kind: s.kind }));

  return (
    <>
      <h1>Funil de vendas</h1>
      <p className="sub">
        Todo contato entra como lead. Os agentes registram a qualificação e o sistema avança a etapa pelos sinais de compra
        (consultou preço, viu horários, recebeu proposta, agendou). Pontuação: respostas de qualificação até 40, preço 15,
        horários 20, proposta 15; agendado = 100.
      </p>
      <div className="board">
        {stages.map((stage) => {
          const list = leads.filter((l) => l.stageId === stage.id);
          const total = list.reduce((sum, l) => sum + (l.valueCents ?? 0), 0);
          return (
            <section key={stage.id} className="column">
              <header>
                <span className={`badge ${TONE[stage.kind]}`}>{stage.name}</span>
                <span className="small muted">
                  {list.length} {total ? `· ${brl(total)}` : ""}
                </span>
              </header>
              {list.map((l) => {
                const q = (l.qualification ?? {}) as Record<string, string>;
                return (
                  <article key={l.id} className="lead">
                    <div className="spread" style={{ marginBottom: 2 }}>
                      <strong>
                        {l.conversationId ? <Link href={`/conversas/${l.conversationId}`}>{l.name ?? phoneFmt(l.phone)}</Link> : (l.name ?? phoneFmt(l.phone))}
                      </strong>
                      <span className="score" title="Pontuação">{l.score}</span>
                    </div>
                    <div className="small muted">
                      {l.interest ?? "interesse não informado"}
                      {l.unitId ? ` · ${unitName.get(l.unitId)}` : ""}
                      {l.valueCents != null ? ` · ${brl(l.valueCents)}` : ""}
                    </div>
                    {fields.some((f) => q[f.key]) && (
                      <div className="small" style={{ marginTop: 4 }}>
                        {fields.filter((f) => q[f.key]).map((f) => (
                          <div key={f.key}><span className="muted">{f.label}:</span> {q[f.key]}</div>
                        ))}
                      </div>
                    )}
                    {l.lostReason && <div className="small" style={{ color: "var(--danger)", marginTop: 4 }}>Motivo: {l.lostReason}</div>}
                    <div className="row small" style={{ marginTop: 6, justifyContent: "space-between" }}>
                      <span className="muted">{dt(l.stageChangedAt)}</span>
                      <LeadStageSelect leadId={l.id} stageId={l.stageId} stages={stageOptions} />
                    </div>
                  </article>
                );
              })}
              {!list.length && <p className="small muted">Nenhum lead.</p>}
            </section>
          );
        })}
      </div>

      <div className="card" style={{ marginTop: 22, maxWidth: 820 }}>
        <h2>Perguntas de qualificação</h2>
        <p className="small muted">
          Os agentes perguntam ao longo da conversa (uma por vez) e registram com a ação “Qualificar o lead”. Cada resposta vale 10 pontos (até 40).
        </p>
        <QualificationFieldsForm initial={fields} canEdit={session.role === "ADMIN"} />
      </div>
    </>
  );
}
