import Link from "next/link";
import { notFound } from "next/navigation";
import { ConversationActions } from "@/components/ConversationActions";
import { HandoffSummaryView } from "@/components/HandoffSummary";
import { MessageList } from "@/components/MessageList";
import { ApptStatus, Badge, ConvStatus, brl, dt, phoneFmt } from "@/components/ui";
import { prisma } from "@/lib/db";
import { NotFoundError } from "@/lib/services/handoff";
import { getConversationDetail } from "@/lib/services/panel";
import { qualificationFieldsOf } from "@/lib/services/pipeline";
import { requireSession } from "@/lib/session";

const FU: Record<string, string> = { SCHEDULED: "Agendado", SENT: "Enviado", SKIPPED: "Pulado", CANCELLED: "Cancelado", FAILED: "Falhou" };

export default async function ConversationPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  let detail;
  try {
    detail = await getConversationDetail(session, id);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  const { conv, unit, handoffs, appointments, actions, lead } = detail;
  const [company, followUps, team] = await Promise.all([
    prisma.company.findUniqueOrThrow({ where: { id: session.companyId } }),
    prisma.followUp.findMany({ where: { conversationId: conv.id, companyId: session.companyId }, orderBy: { createdAt: "desc" }, take: 10 }),
    prisma.agent.findMany({ where: { companyId: session.companyId }, select: { id: true, name: true, teamRole: true } }),
  ]);
  const agentName = new Map(team.map((a) => [a.id, a.name]));
  const fields = qualificationFieldsOf(company.qualificationFields);
  const q = (lead?.qualification ?? {}) as Record<string, string>;
  const openHandoff = handoffs.find((h) => h.status !== "RESOLVED");
  const nextFollowUp = followUps.find((f) => f.status === "SCHEDULED");

  return (
    <>
      <div className="spread">
        <div>
          <h1>{lead?.name ?? conv.contact.name ?? "Cliente"} <span className="muted small">{phoneFmt(conv.contact.phone)}</span></h1>
          <div className="row small">
            <ConvStatus status={conv.status} />
            <span className="muted">Com {conv.agent.name} · {conv.channel === "SIMULATOR" ? "simulador" : "WhatsApp"} · unidade: {unit?.name ?? "não escolhida"}</span>
            {conv.contact.optedOutAt && <span className="badge danger">Pediu para não receber follow-up</span>}
          </div>
        </div>
      </div>
      <div className="grid" style={{ gridTemplateColumns: "1fr 340px", alignItems: "start" }}>
        <div className="card">
          <MessageList messages={conv.messages} showTools agentName={conv.agent.name} agentNames={Object.fromEntries(agentName)} agentRoles={Object.fromEntries(team.map((a) => [a.name, a.teamRole]))} />
          <ConversationActions id={conv.id} status={conv.status} hasFollowUp={!!nextFollowUp} />
        </div>
        <div className="grid">
          {openHandoff && (
            <div className="card" style={{ borderColor: "var(--warn)" }}>
              <h2>Resumo para o atendente</h2>
              <HandoffSummaryView summary={openHandoff.summary} />
            </div>
          )}
          <div className="card">
            <h2>Lead</h2>
            {lead ? (
              <div className="small">
                <div className="row" style={{ marginBottom: 6 }}>
                  <span className={`badge ${{ OPEN: "accent", WON: "ok", LOST: "danger" }[lead.stage.kind]}`}>{lead.stage.name}</span>
                  <span className="score">{lead.score} pts</span>
                  {lead.valueCents != null && <span>{brl(lead.valueCents)}</span>}
                </div>
                <div><span className="muted">Interesse:</span> {lead.interest ?? "—"}</div>
                {fields.map((f) => (
                  <div key={f.key}><span className="muted">{f.label}:</span> {q[f.key] ?? <span className="muted">não perguntado</span>}</div>
                ))}
                {lead.lostReason && <div style={{ color: "var(--danger)" }}>Motivo da perda: {lead.lostReason}</div>}
                <div style={{ marginTop: 6 }}><Link href="/funil">Ver no funil</Link></div>
              </div>
            ) : <p className="small muted">Sem lead.</p>}
          </div>
          <div className="card">
            <h2>Follow-up</h2>
            {followUps.length ? followUps.map((f) => (
              <div key={f.id} className="small" style={{ marginBottom: 6 }}>
                <Badge value={f.status === "SENT" ? "SUCCESS" : f.status === "FAILED" ? "ERROR" : f.status === "SCHEDULED" ? "ACCEPTED" : "info"} label={FU[f.status]} />{" "}
                {f.kind === "close" ? "encerramento" : `passo ${f.step + 1}`}{f.kind === "template" ? " (template)" : ""} · {dt(f.status === "SCHEDULED" ? f.dueAt : (f.sentAt ?? f.createdAt))}
                {f.reason && <div className="muted">{f.reason}</div>}
              </div>
            )) : <p className="small muted">Nenhum.</p>}
          </div>
          {handoffs.length > 0 && (
            <div className="card">
              <h2>Encaminhamentos</h2>
              {handoffs.map((h) => (
                <div key={h.id} className="small" style={{ marginBottom: 8 }}><Badge value={h.status} /> {h.reason}<div className="muted">{dt(h.createdAt)}</div></div>
              ))}
            </div>
          )}
          <div className="card">
            <h2>Agendamentos</h2>
            {appointments.length ? appointments.map((a) => (
              <div key={a.id} className="small" style={{ marginBottom: 8 }}>
                <ApptStatus status={a.status} /> {a.service.name} · {a.unit.name}<div className="muted">{dt(a.startsAt)} {a.externalRef ? `· ${a.externalRef}` : ""}</div>
              </div>
            )) : <p className="small muted">Nenhum.</p>}
          </div>
          <div className="card">
            <h2>Histórico de ações</h2>
            {actions.length ? actions.map((a) => (
              <div key={a.id} className="small" style={{ marginBottom: 6 }}>
                <Badge value={a.status} /> <code>{a.action}</code> <span className="muted">{a.agentId ? agentName.get(a.agentId) : ""} · {a.durationMs} ms</span>
                {a.error && <div className="muted">{a.error}</div>}
              </div>
            )) : <p className="small muted">Nenhuma.</p>}
          </div>
        </div>
      </div>
    </>
  );
}
