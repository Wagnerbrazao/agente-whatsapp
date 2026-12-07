import Link from "next/link";
import { FollowUpPolicyForm } from "@/components/FollowUpPolicyForm";
import { dt, phoneFmt } from "@/components/ui";
import { prisma } from "@/lib/db";
import { stepsOf } from "@/lib/services/followup";
import { requireSession } from "@/lib/session";

const STATUS: Record<string, [string, string]> = {
  SCHEDULED: ["Agendado", "accent"],
  SENT: ["Enviado", "ok"],
  SKIPPED: ["Pulado", ""],
  CANCELLED: ["Cancelado", ""],
  FAILED: ["Falhou", "danger"],
};

export default async function FollowUpPage() {
  const session = await requireSession();
  const [policy, agents, items] = await Promise.all([
    prisma.followUpPolicy.findUnique({ where: { companyId: session.companyId } }),
    prisma.agent.findMany({ where: { companyId: session.companyId }, orderBy: { name: "asc" } }),
    prisma.followUp.findMany({ where: { companyId: session.companyId }, orderBy: { createdAt: "desc" }, take: 100 }),
  ]);
  const convs = await prisma.conversation.findMany({
    where: { id: { in: [...new Set(items.map((i) => i.conversationId))] }, companyId: session.companyId },
    include: { contact: true },
  });
  const contactOf = new Map(convs.map((c) => [c.id, c.contact]));
  const steps = stepsOf(policy?.steps);

  return (
    <>
      <h1>Follow-up automático</h1>
      <p className="sub">
        Quando o cliente para de responder, o agente de follow-up retoma a conversa. Dentro de 24h da última mensagem do cliente,
        o agente escreve uma mensagem livre; depois disso o WhatsApp só aceita template aprovado. Se o cliente responder, a régua
        para. Depois da última tentativa, o lead vai para “Perdido: sem resposta”. Ninguém recebe follow-up no horário de silêncio,
        depois de pedir para parar (PARAR, SAIR), com atendente humano ou com o lead ganho/perdido.
      </p>
      <div className="grid" style={{ gridTemplateColumns: "1fr 1fr", alignItems: "start" }}>
        <div className="card">
          <h2>Régua</h2>
          <FollowUpPolicyForm
            canEdit={session.role === "ADMIN"}
            agents={agents.map((a) => ({ id: a.id, name: a.name, teamRole: a.teamRole }))}
            initial={{
              enabled: policy?.enabled ?? false,
              agentId: policy?.agentId ?? null,
              closeAfterMinutes: policy?.closeAfterMinutes ?? 1440,
              quietStart: policy?.quietStart ?? "21:00",
              quietEnd: policy?.quietEnd ?? "08:00",
              steps: steps.map((s) => ({ delayMinutes: s.delayMinutes, goal: s.goal, template: s.template ?? "", templateName: s.templateName ?? "" })),
            }}
          />
        </div>
        <div className="card">
          <h2>Últimos follow-ups</h2>
          <table>
            <thead><tr><th>Cliente</th><th>Passo</th><th>Status</th><th>Quando</th></tr></thead>
            <tbody>
              {items.map((f) => {
                const contact = contactOf.get(f.conversationId);
                const [label, tone] = STATUS[f.status];
                return (
                  <tr key={f.id}>
                    <td>
                      <Link href={`/conversas/${f.conversationId}`}>{contact?.name ?? (contact ? phoneFmt(contact.phone) : "—")}</Link>
                      {f.text && <div className="small muted">{f.text.length > 90 ? `${f.text.slice(0, 90)}…` : f.text}</div>}
                    </td>
                    <td className="small">
                      {f.kind === "close" || f.step >= steps.length ? "encerramento" : `${f.step + 1}º`}
                      {f.kind === "template" && <span className="tag">template</span>}
                    </td>
                    <td>
                      <span className={`badge ${tone}`}>{label}</span>
                      {f.reason && <div className="small muted">{f.reason}</div>}
                    </td>
                    <td className="small">{dt(f.status === "SCHEDULED" ? f.dueAt : (f.sentAt ?? f.createdAt))}</td>
                  </tr>
                );
              })}
              {!items.length && <tr><td colSpan={4} className="muted">Nenhum follow-up ainda.</td></tr>}
            </tbody>
          </table>
          {session.role === "ADMIN" && <ProcessNowHint />}
        </div>
      </div>
    </>
  );
}

function ProcessNowHint() {
  return (
    <p className="small muted" style={{ marginTop: 10 }}>
      O envio roda sozinho com <code>FOLLOWUP_WORKER=true</code> (a cada 30 s) ou por um cron externo em{" "}
      <code>POST /api/cron/followups</code>. Para testar sem esperar, abra a conversa e use “Disparar próximo follow-up”.
    </p>
  );
}
