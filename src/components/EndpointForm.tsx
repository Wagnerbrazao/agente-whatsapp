"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

type Agent = { id: string; name: string };
type Param = { name: string; description: string; required: boolean };

const AUTH_LABEL: Record<string, string> = { none: "Sem autenticação", bearer: "Bearer token", api_key: "Chave de API (cabeçalho)", basic: "Básica (usuário:senha)" };

function issuesText(body: { error?: string; issues?: Array<{ path: (string | number)[]; message: string }> }) {
  if (body.issues?.length) return body.issues.map((i) => `${i.path.join(".") || "dados"}: ${i.message}`).join(" · ");
  return body.error ?? "Falha ao salvar";
}

export function EndpointForm({ agents }: { agents: Agent[] }) {
  const router = useRouter();
  const [f, setF] = useState({
    name: "",
    toolName: "",
    whenToUse: "",
    method: "GET",
    url: "",
    bodyTemplate: "",
    authType: "none",
    authHeader: "X-API-Key",
    secret: "",
    jsonPath: "",
    timeoutMs: 8000,
    retries: 1,
  });
  const [params, setParams] = useState<Param[]>([{ name: "", description: "", required: true }]);
  const [agentIds, setAgentIds] = useState<string[]>(agents.map((a) => a.id));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setF({ ...f, [k]: k === "timeoutMs" || k === "retries" ? Number(e.target.value) : e.target.value });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const res = await fetch("/api/endpoints", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...f,
        bodyTemplate: ["GET", "DELETE"].includes(f.method) ? null : f.bodyTemplate || null,
        secret: f.authType === "none" ? null : f.secret,
        jsonPath: f.jsonPath || null,
        params: params.filter((p) => p.name.trim()),
        agentIds,
      }),
    });
    setBusy(false);
    if (!res.ok) return setError(issuesText(await res.json()));
    router.refresh();
    setF({ ...f, name: "", toolName: "", whenToUse: "", url: "", bodyTemplate: "", secret: "", jsonPath: "" });
    setParams([{ name: "", description: "", required: true }]);
  }

  return (
    <form className="card" onSubmit={save}>
      <h2>Nova integração</h2>
      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "0 16px" }}>
        <div>
          <label htmlFor="ep-name">Nome</label>
          <input id="ep-name" type="text" value={f.name} onChange={set("name")} placeholder="Consultar pedido" required />
        </div>
        <div>
          <label htmlFor="ep-tool">Nome da ação para o agente</label>
          <input id="ep-tool" type="text" value={f.toolName} onChange={set("toolName")} placeholder="consultar_pedido" required />
        </div>
      </div>
      <label htmlFor="ep-when">Quando deve ser usado</label>
      <textarea
        id="ep-when"
        style={{ minHeight: 70 }}
        value={f.whenToUse}
        onChange={set("whenToUse")}
        placeholder="Use para consultar o status de um pedido quando o cliente perguntar onde está a compra. Precisa do número do pedido. Não use para trocas."
        required
      />
      <div className="grid" style={{ gridTemplateColumns: "120px minmax(0, 1fr)", gap: "0 12px" }}>
        <div>
          <label htmlFor="ep-method">Método</label>
          <select id="ep-method" value={f.method} onChange={set("method")}>
            {["GET", "POST", "PUT", "PATCH", "DELETE"].map((m) => <option key={m}>{m}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="ep-url">URL (variáveis entre chaves duplas)</label>
          <input id="ep-url" type="text" inputMode="url" value={f.url} onChange={set("url")} placeholder="https://api.cliente.com/pedidos/{{numero}}" required />
        </div>
      </div>

      <label>Dados que o agente pede ao cliente</label>
      {params.map((p, i) => (
        <div key={i} className="row" style={{ marginBottom: 8, flexWrap: "nowrap" }}>
          <input type="text" aria-label="Variável" style={{ maxWidth: 160 }} value={p.name} placeholder="numero" onChange={(e) => setParams(params.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
          <input type="text" aria-label="Descrição" value={p.description} placeholder="Número do pedido, 6 dígitos" onChange={(e) => setParams(params.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
          <button type="button" className="ghost" aria-label="Remover dado" onClick={() => setParams(params.filter((_, j) => j !== i))}>Remover</button>
        </div>
      ))}
      <button type="button" onClick={() => setParams([...params, { name: "", description: "", required: true }])}>Adicionar dado</button>

      {!["GET", "DELETE"].includes(f.method) && (
        <>
          <label htmlFor="ep-body">Corpo JSON</label>
          <textarea id="ep-body" className="mono" style={{ minHeight: 80 }} value={f.bodyTemplate} onChange={set("bodyTemplate")} placeholder='{"pedido": "{{numero}}"}' />
        </>
      )}

      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "0 16px" }}>
        <div>
          <label htmlFor="ep-auth">Autenticação</label>
          <select id="ep-auth" value={f.authType} onChange={set("authType")}>
            {Object.entries(AUTH_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        {f.authType === "api_key" && (
          <div>
            <label htmlFor="ep-header">Cabeçalho</label>
            <input id="ep-header" type="text" value={f.authHeader} onChange={set("authHeader")} />
          </div>
        )}
        {f.authType !== "none" && (
          <div>
            <label htmlFor="ep-secret">{f.authType === "basic" ? "usuário:senha" : "Token ou chave"}</label>
            <input id="ep-secret" type="password" autoComplete="off" value={f.secret} onChange={set("secret")} required />
          </div>
        )}
      </div>

      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: "0 16px" }}>
        <div>
          <label htmlFor="ep-path">JSONPath da resposta</label>
          <input id="ep-path" type="text" className="mono" value={f.jsonPath} onChange={set("jsonPath")} placeholder="$.data.status" />
        </div>
        <div>
          <label htmlFor="ep-timeout">Tempo limite (ms)</label>
          <input id="ep-timeout" type="number" min={1000} max={30000} step={500} value={f.timeoutMs} onChange={set("timeoutMs")} />
        </div>
        <div>
          <label htmlFor="ep-retries">Novas tentativas</label>
          <input id="ep-retries" type="number" min={0} max={3} value={f.retries} onChange={set("retries")} />
        </div>
      </div>

      <label>Agentes que podem usar</label>
      <div className="row">
        {agents.map((a) => (
          <label key={a.id} className="row" style={{ margin: 0, fontWeight: 500, gap: 6 }}>
            <input type="checkbox" checked={agentIds.includes(a.id)} onChange={(e) => setAgentIds(e.target.checked ? [...agentIds, a.id] : agentIds.filter((x) => x !== a.id))} />
            {a.name}
          </label>
        ))}
      </div>

      {error && <div className="notice error">{error}</div>}
      <div style={{ marginTop: 16 }}>
        <button className="primary" disabled={busy}>{busy ? "Salvando..." : "Salvar integração"}</button>
      </div>
    </form>
  );
}

export function EndpointActions({ id, active, params }: { id: string; active: boolean; params: Array<{ name: string; description: string }> }) {
  const router = useRouter();
  const [args, setArgs] = useState<Record<string, string>>({});
  const [result, setResult] = useState<string>("");
  const [busy, setBusy] = useState(false);
  async function test() {
    setBusy(true);
    setResult("");
    const res = await fetch(`/api/endpoints/${id}/test`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(args) });
    const body = await res.json();
    setBusy(false);
    if (!res.ok) return setResult(`Erro: ${body.error ?? res.status}`);
    setResult(
      body.ok
        ? `OK · HTTP ${body.status} · ${body.ms} ms\n${JSON.stringify(body.data, null, 2)}`
        : `Falhou · ${body.status ? `HTTP ${body.status} · ` : ""}${body.error} · ${body.attempts} tentativa(s) · ${body.ms} ms`,
    );
  }
  return (
    <div>
      <div className="row" style={{ marginTop: 10 }}>
        {params.map((p) => (
          <input key={p.name} type="text" aria-label={p.description} placeholder={p.name} style={{ maxWidth: 180 }} value={args[p.name] ?? ""} onChange={(e) => setArgs({ ...args, [p.name]: e.target.value })} />
        ))}
        <button type="button" onClick={test} disabled={busy}>{busy ? "Testando..." : "Testar"}</button>
        <button
          type="button"
          onClick={async () => {
            await fetch(`/api/endpoints/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ active: !active }) });
            router.refresh();
          }}
        >
          {active ? "Desativar" : "Ativar"}
        </button>
        <button
          type="button"
          className="danger"
          onClick={async () => {
            if (!confirm("Excluir esta integração?")) return;
            await fetch(`/api/endpoints/${id}`, { method: "DELETE" });
            router.refresh();
          }}
        >
          Excluir
        </button>
      </div>
      {result && <pre className="mono" style={{ whiteSpace: "pre-wrap", background: "var(--panel-2)", padding: 12, borderRadius: 10, marginTop: 10, maxHeight: 240, overflow: "auto" }}>{result}</pre>}
    </div>
  );
}
