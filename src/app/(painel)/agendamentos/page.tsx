import Link from "next/link";
import { ApptStatus, brl, dt } from "@/components/ui";
import { prisma } from "@/lib/db";
import { requireSession } from "@/lib/session";

export default async function AppointmentsPage() {
  const session = await requireSession();
  const list = await prisma.appointment.findMany({
    where: { companyId: session.companyId, ...(session.unitId ? { unitId: session.unitId } : {}) },
    include: { unit: true, service: true },
    orderBy: { createdAt: "desc" },
    take: 300,
  });
  return (
    <>
      <h1>Agendamentos solicitados</h1>
      <p className="sub">Confirmado = a agenda da unidade retornou sucesso. Pendente = unidade sem integração, precisa confirmar. Falhou = agenda fora do ar.</p>
      <table>
        <thead><tr><th>Cliente</th><th>Serviço</th><th>Unidade</th><th>Horário</th><th>Valor</th><th>Status</th><th>Ref.</th></tr></thead>
        <tbody>
          {list.map((a) => (
            <tr key={a.id}>
              <td>{a.conversationId ? <Link href={`/conversas/${a.conversationId}`}>{a.customerName}</Link> : a.customerName}</td>
              <td>{a.service.name}</td>
              <td>{a.unit.name}</td>
              <td>{dt(a.startsAt)}</td>
              <td>{brl(a.priceCents)}</td>
              <td><ApptStatus status={a.status} />{a.error && <div className="small muted">{a.error}</div>}</td>
              <td className="mono">{a.externalRef ?? "—"}</td>
            </tr>
          ))}
          {!list.length && <tr><td colSpan={7} className="muted">Nenhum agendamento.</td></tr>}
        </tbody>
      </table>
    </>
  );
}
