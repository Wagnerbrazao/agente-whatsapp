import Link from "next/link";
import { Badge, dt } from "@/components/ui";
import { prisma } from "@/lib/db";
import { requireSession } from "@/lib/session";

export default async function LogsPage() {
  const session = await requireSession();
  const [actions, events] = await Promise.all([
    prisma.actionLog.findMany({ where: { companyId: session.companyId }, orderBy: { createdAt: "desc" }, take: 150 }),
    prisma.eventLog.findMany({ where: { companyId: session.companyId }, orderBy: { createdAt: "desc" }, take: 100 }),
  ]);
  return (
    <>
      <h1>Ações e erros</h1>
      <p className="sub">Toda ação executada pela agente (com parâmetros, resultado e tempo) e os eventos técnicos.</p>
      <h2>Erros e eventos</h2>
      <table style={{ marginBottom: 24 }}>
        <thead><tr><th>Nível</th><th>Origem</th><th>Mensagem</th><th>Quando</th></tr></thead>
        <tbody>
          {events.map((e) => (
            <tr key={e.id}>
              <td><Badge value={e.level} /></td>
              <td className="mono">{e.source}</td>
              <td className="small">{e.message}{e.conversationId && <> · <Link href={`/conversas/${e.conversationId}`}>conversa</Link></>}</td>
              <td className="small">{dt(e.createdAt)}</td>
            </tr>
          ))}
          {!events.length && <tr><td colSpan={4} className="muted">Nenhum evento.</td></tr>}
        </tbody>
      </table>
      <h2>Ações da agente</h2>
      <table>
        <thead><tr><th>Ação</th><th>Status</th><th>Entrada</th><th>Erro</th><th>Tempo</th><th>Quando</th></tr></thead>
        <tbody>
          {actions.map((a) => (
            <tr key={a.id}>
              <td className="mono">{a.conversationId ? <Link href={`/conversas/${a.conversationId}`}>{a.action}</Link> : a.action}</td>
              <td><Badge value={a.status} /></td>
              <td className="mono small" style={{ maxWidth: 320 }}>{JSON.stringify(a.input)}</td>
              <td className="small">{a.error ?? ""}</td>
              <td className="small">{a.durationMs} ms</td>
              <td className="small">{dt(a.createdAt)}</td>
            </tr>
          ))}
          {!actions.length && <tr><td colSpan={6} className="muted">Nenhuma ação.</td></tr>}
        </tbody>
      </table>
    </>
  );
}
