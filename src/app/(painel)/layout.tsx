import Link from "next/link";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Nav } from "@/components/Nav";
import { prisma } from "@/lib/db";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const ORDER = ["RECEPCAO", "VENDAS", "FOLLOWUP", "POS_VENDA", "GERAL"];

export default async function PanelLayout({ children }: { children: React.ReactNode }) {
  const session = await requireSession();
  const [company, agents, handoffsOpen] = await Promise.all([
    prisma.company.findUnique({ where: { id: session.companyId } }),
    prisma.agent.findMany({ where: { companyId: session.companyId, active: true }, select: { id: true, name: true, teamRole: true } }),
    prisma.handoff.count({ where: { companyId: session.companyId, status: { in: ["OPEN", "ACCEPTED"] } } }),
  ]);
  agents.sort((a, b) => ORDER.indexOf(a.teamRole) - ORDER.indexOf(b.teamRole));
  return (
    <div
      className="shell"
      style={company?.brandColor ? ({ ["--accent" as string]: company.brandColor, ["--accent-ink" as string]: `color-mix(in srgb, ${company.brandColor} 80%, black)`, ["--accent-soft" as string]: `color-mix(in srgb, ${company.brandColor} 12%, white)` } as React.CSSProperties) : undefined}
    >
      <nav className="side" aria-label="Menu principal">
        <Link href="/" className="brand">
          <span className="mark" aria-hidden="true" />
          {company?.brandName ? (
            company.brandName
          ) : (
            <>
              Agentes<span className="brand-ia">IA</span>
            </>
          )}
        </Link>
        <div className="company">{company?.name}</div>
        <Link href="/agentes" className="shift" title="Time de agentes ativo">
          <span className="stack">
            {agents.slice(0, 5).map((a) => (
              <AgentAvatar key={a.id} name={a.name} role={a.teamRole} size={26} />
            ))}
          </span>
          <span className="shift-label">
            {agents.length} {agents.length === 1 ? "agente" : "agentes"} no turno
          </span>
        </Link>
        <Nav badges={{ "/encaminhamentos": handoffsOpen }} />
        <form action="/api/auth/logout" method="post" className="who">
          <span>
            <strong>{session.name}</strong>
            <span className="muted small">{session.role === "ADMIN" ? "Administrador" : "Atendente"}</span>
          </span>
          <button type="submit" className="ghost">Sair</button>
        </form>
      </nav>
      <main className="main">{children}</main>
    </div>
  );
}
