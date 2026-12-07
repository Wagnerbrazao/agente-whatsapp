import Link from "next/link";
import { HandoffSummaryView } from "@/components/HandoffSummary";
import { Badge, dt } from "@/components/ui";
import { prisma } from "@/lib/db";
import { requireSession } from "@/lib/session";

export default async function HandoffsPage() {
  const session = await requireSession();
  const list = await prisma.handoff.findMany({ where: { companyId: session.companyId }, orderBy: [{ status: "asc" }, { createdAt: "desc" }], take: 200 });
  const users = new Map((await prisma.user.findMany({ where: { companyId: session.companyId } })).map((u) => [u.id, u.name]));
  return (
    <>
      <h1>Encaminhamentos para humano</h1>
      <p className="sub">
        Cada encaminhamento chega com um resumo: o que o agente escreveu (situação e próximo passo) e os fatos do sistema
        (funil, qualificação, agendamentos, ações). Enquanto estiver aberto ou aceito, os agentes não respondem naquela conversa.
      </p>
      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(360px, 1fr))" }}>
        {list.map((h) => (
          <div key={h.id} className="card">
            <div className="spread" style={{ marginBottom: 8 }}>
              <Badge value={h.status} label={{ OPEN: "Aguardando", ACCEPTED: "Em atendimento", RESOLVED: "Resolvido" }[h.status]} />
              <span className="small muted">{dt(h.createdAt)}{h.acceptedById ? ` · ${users.get(h.acceptedById) ?? "atendente"}` : ""}</span>
            </div>
            <div className="small" style={{ marginBottom: 8 }}><strong>Motivo:</strong> {h.reason}</div>
            <HandoffSummaryView summary={h.summary} />
            <div style={{ marginTop: 10 }}><Link href={`/conversas/${h.conversationId}`}>Abrir conversa</Link></div>
          </div>
        ))}
        {!list.length && <p className="muted">Nenhum encaminhamento.</p>}
      </div>
    </>
  );
}
