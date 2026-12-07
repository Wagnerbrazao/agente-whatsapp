import { DocumentForm, DeleteDocument } from "@/components/DocumentForm";
import { dt } from "@/components/ui";
import { prisma } from "@/lib/db";
import { requireSession } from "@/lib/session";

export default async function DocumentsPage() {
  const session = await requireSession();
  const docs = await prisma.document.findMany({
    where: { companyId: session.companyId },
    include: { _count: { select: { chunks: true } } },
    orderBy: { createdAt: "desc" },
  });
  const units = await prisma.unit.findMany({ where: { companyId: session.companyId }, orderBy: { name: "asc" } });
  const unitName = new Map(units.map((u) => [u.id, u.name]));
  return (
    <>
      <h1>Documentos</h1>
      <p className="sub">Políticas e materiais que a agente consulta para dúvidas (busca textual em português). Preços e horários não vêm daqui: vêm do sistema da unidade.</p>
      <div className="grid" style={{ gridTemplateColumns: "1fr 380px", alignItems: "start" }}>
        <div className="grid">
          {docs.map((d) => (
            <div key={d.id} className="card">
              <div className="spread" style={{ marginBottom: 6 }}>
                <h2 style={{ margin: 0 }}>{d.title}</h2>
                {session.role === "ADMIN" && <DeleteDocument id={d.id} />}
              </div>
              <div className="small muted">{d.unitId ? unitName.get(d.unitId) : "Todas as unidades"} · {d._count.chunks} trecho(s) · {dt(d.createdAt)}</div>
              <p style={{ whiteSpace: "pre-wrap" }}>{d.content}</p>
            </div>
          ))}
        </div>
        {session.role === "ADMIN" && <DocumentForm units={units.map((u) => ({ id: u.id, name: u.name }))} />}
      </div>
    </>
  );
}
