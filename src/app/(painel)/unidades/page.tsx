import { UnitModeSelect } from "@/components/UnitModeSelect";
import { brl } from "@/components/ui";
import { prisma } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { WEEKDAYS_PT } from "@/lib/time";

export default async function UnitsPage() {
  const session = await requireSession();
  const units = await prisma.unit.findMany({
    where: { companyId: session.companyId },
    include: { hours: { orderBy: { weekday: "asc" } } },
    orderBy: { name: "asc" },
  });
  const services = await prisma.service.findMany({
    where: { companyId: session.companyId },
    include: { prices: true },
    orderBy: { name: "asc" },
  });
  return (
    <>
      <h1>Unidades e preços</h1>
      <p className="sub">Dados que a agente consulta no sistema da unidade. Preço vazio = indisponível: a agente não informa valor e oferece atendente.</p>
      <table style={{ marginBottom: 24 }}>
        <thead><tr><th>Unidade</th><th>Endereço</th><th>Funcionamento</th><th>Boxes</th><th>Integração da agenda</th></tr></thead>
        <tbody>
          {units.map((u) => (
            <tr key={u.id}>
              <td><strong>{u.name}</strong><div className="small muted">{u.city}</div></td>
              <td className="small">{u.address}</td>
              <td className="small">{u.hours.map((h) => `${WEEKDAYS_PT[h.weekday].slice(0, 3)} ${h.opensAt}-${h.closesAt}`).join(" · ")}</td>
              <td>{u.bays}</td>
              <td><UnitModeSelect id={u.id} mode={u.agendaMode} disabled={session.role !== "ADMIN"} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>Tabela de preços</h2>
      <table>
        <thead><tr><th>Serviço</th><th>Duração</th>{units.map((u) => <th key={u.id}>{u.name.replace("DryWash ", "")}</th>)}</tr></thead>
        <tbody>
          {services.map((s) => (
            <tr key={s.id}>
              <td><strong>{s.name}</strong><div className="small muted">{s.description}</div></td>
              <td>{s.durationMin} min</td>
              {units.map((u) => {
                const p = s.prices.find((x) => x.unitId === u.id);
                return <td key={u.id}>{p?.priceCents != null ? brl(p.priceCents) : <span className="badge warn">indisponível</span>}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
