import Link from "next/link";
import type { ConversationStatus } from "@prisma/client";
import { ConvStatus, dt, phoneFmt } from "@/components/ui";
import { listConversations } from "@/lib/services/panel";
import { requireSession } from "@/lib/session";

const FILTERS: Array<[string, string]> = [["", "Todas"], ["BOT", "Com a agente"], ["WAITING_HUMAN", "Aguardando humano"], ["HUMAN", "Com atendente"], ["CLOSED", "Encerradas"]];

export default async function ConversationsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const session = await requireSession();
  const { status } = await searchParams;
  const valid = ["BOT", "WAITING_HUMAN", "HUMAN", "CLOSED"].includes(status ?? "") ? (status as ConversationStatus) : undefined;
  const list = await listConversations(session, valid);
  return (
    <>
      <h1>Conversas</h1>
      <div className="row" style={{ margin: "8px 0 16px" }}>
        {FILTERS.map(([v, label]) => (
          <Link key={v} className={`btn ${v === (status ?? "") ? "primary" : ""}`} href={v ? `/conversas?status=${v}` : "/conversas"}>{label}</Link>
        ))}
      </div>
      <table>
        <thead><tr><th>Cliente</th><th>Canal</th><th>Status</th><th>Última mensagem</th><th>Quando</th></tr></thead>
        <tbody>
          {list.map((c) => (
            <tr key={c.id}>
              <td><Link href={`/conversas/${c.id}`}>{c.contact.name ?? "Sem nome"}</Link><div className="small muted">{phoneFmt(c.contact.phone)}</div></td>
              <td>{c.channel === "SIMULATOR" ? <span className="badge">Teste</span> : <span className="badge ok">WhatsApp</span>}</td>
              <td><ConvStatus status={c.status} /></td>
              <td className="small">{c.messages[0]?.text?.slice(0, 90) ?? "—"}</td>
              <td className="small">{dt(c.lastMessageAt)}</td>
            </tr>
          ))}
          {!list.length && <tr><td colSpan={5} className="muted">Nenhuma conversa.</td></tr>}
        </tbody>
      </table>
    </>
  );
}
