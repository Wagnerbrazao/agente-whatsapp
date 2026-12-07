import { EndpointActions, EndpointForm } from "@/components/EndpointForm";
import { prisma } from "@/lib/db";
import { listEndpoints } from "@/lib/services/endpoints";
import { requireSession } from "@/lib/session";

const AUTH: Record<string, string> = { none: "sem autenticação", bearer: "bearer", api_key: "chave de API", basic: "básica" };

export default async function IntegrationsPage() {
  const session = await requireSession();
  const [endpoints, agents] = await Promise.all([
    listEndpoints(session),
    prisma.agent.findMany({ where: { companyId: session.companyId }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } }),
  ]);
  const agentName = new Map(agents.map((a) => [a.id, a.name]));
  const admin = session.role === "ADMIN";

  return (
    <>
      <h1>Integrações</h1>
      <p className="sub">
        Ligue um sistema da empresa (pedidos, CRM, ERP, agenda) por API. Cada integração vira uma ação que os agentes escolhidos
        podem usar: eles pedem os dados ao cliente, chamam o sistema e respondem com o que voltou. Só URLs https públicas; o token
        fica cifrado.
      </p>

      {endpoints.length === 0 && <div className="notice info">Nenhuma integração ainda. Cadastre a primeira abaixo e use o botão Testar antes de liberar para os agentes.</div>}

      <div className="grid" style={{ gap: 14, marginBottom: 22 }}>
        {endpoints.map((ep) => (
          <section key={ep.id} className="card">
            <div className="spread" style={{ marginBottom: 6 }}>
              <h2 style={{ margin: 0 }}>{ep.name}</h2>
              <span className={`badge ${ep.active ? "ok" : ""}`}>{ep.active ? "Ativa" : "Desativada"}</span>
            </div>
            <p className="small muted" style={{ margin: "0 0 8px" }}>
              <code>api_{ep.toolName}</code> · {ep.method} <code>{ep.url}</code> · {AUTH[ep.authType]}
              {ep.jsonPath ? <> · <code>{ep.jsonPath}</code></> : null} · {ep.timeoutMs / 1000}s · {ep.retries} nova(s) tentativa(s)
            </p>
            <p style={{ margin: "0 0 6px" }}><strong>Quando usar:</strong> {ep.whenToUse}</p>
            {ep.params.length > 0 && (
              <p className="small" style={{ margin: "0 0 6px" }}>
                <strong>Pede ao cliente:</strong> {ep.params.map((p) => `${p.name} (${p.description})`).join(", ")}
              </p>
            )}
            <p className="small muted" style={{ margin: 0 }}>
              Agentes: {ep.agentIds.map((id) => agentName.get(id)).filter(Boolean).join(", ") || "nenhum"}
            </p>
            {admin && <EndpointActions id={ep.id} active={ep.active} params={ep.params} />}
          </section>
        ))}
      </div>

      {admin ? <EndpointForm agents={agents} /> : <p className="muted">Apenas administradores cadastram integrações.</p>}
    </>
  );
}
