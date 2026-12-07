"use client";
import { useState } from "react";

type Hours = { weekday: number; start: string; end: string };
interface AgentData {
  id: string;
  name: string;
  role: string;
  teamRole: string;
  handoffWhen: string;
  instructions: string;
  active: boolean;
  llmProvider: string;
  llmModel: string | null;
  allowedActions: string[];
  unitIds: string[];
  workingHours: Hours[];
  outOfHoursMessage: string;
}

const DAYS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

export function AgentForm(props: {
  agent: AgentData;
  units: Array<{ id: string; name: string; city: string }>;
  actions: Array<{ key: string; label: string }>;
  platformRules: string;
  canEdit: boolean;
}) {
  const [a, setA] = useState<AgentData>(props.agent);
  const [alwaysOn, setAlwaysOn] = useState(props.agent.workingHours.length === 0);
  const [msg, setMsg] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const dayHours = (d: number) => a.workingHours.find((h) => h.weekday === d);
  const setDay = (d: number, patch: Partial<Hours> | null) => {
    const rest = a.workingHours.filter((h) => h.weekday !== d);
    if (patch === null) return setA({ ...a, workingHours: rest });
    const current = dayHours(d) ?? { weekday: d, start: "08:00", end: "18:00" };
    setA({ ...a, workingHours: [...rest, { ...current, ...patch }].sort((x, y) => x.weekday - y.weekday) });
  };

  async function save() {
    setBusy(true);
    setMsg(null);
    const res = await fetch(`/api/agents/${a.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...a, workingHours: alwaysOn ? [] : a.workingHours, llmModel: a.llmModel || null }),
    });
    setBusy(false);
    if (res.ok) setMsg({ kind: "info", text: "Configuração salva. Vale a partir da próxima mensagem." });
    else {
      const body = await res.json();
      setMsg({ kind: "error", text: body.issues ? body.issues.map((i: any) => `${i.path.join(".")}: ${i.message}`).join("; ") : body.error });
    }
  }

  return (
    <div className="grid" style={{ gridTemplateColumns: "1fr 340px", alignItems: "start" }}>
      <div className="card">
        <h2>Identidade e instruções</h2>
        <div className="row">
          <div style={{ flex: 1 }}>
            <label>Nome</label>
            <input type="text" value={a.name} onChange={(e) => setA({ ...a, name: e.target.value })} />
          </div>
          <div style={{ flex: 1 }}>
            <label>Função</label>
            <input type="text" value={a.role} onChange={(e) => setA({ ...a, role: e.target.value })} />
          </div>
        </div>
        <div className="row">
          <div style={{ flex: 1 }}>
            <label>Papel no time</label>
            <select value={a.teamRole} onChange={(e) => setA({ ...a, teamRole: e.target.value })}>
              <option value="RECEPCAO">Recepção e qualificação</option>
              <option value="VENDAS">Vendas e agendamento</option>
              <option value="FOLLOWUP">Follow-up e reativação</option>
              <option value="POS_VENDA">Pós-venda</option>
              <option value="GERAL">Atendimento geral</option>
            </select>
          </div>
          <div style={{ flex: 2 }}>
            <label>Quando os colegas devem passar a conversa para este agente</label>
            <input type="text" value={a.handoffWhen} onChange={(e) => setA({ ...a, handoffWhen: e.target.value })} />
          </div>
        </div>
        <label className="check">
          <input type="checkbox" checked={a.active} onChange={(e) => setA({ ...a, active: e.target.checked })} /> Agente ativa (responde automaticamente)
        </label>
        <label>Instruções da empresa (objetivo, passos, limites, quando passar para humano)</label>
        <textarea style={{ minHeight: 280 }} value={a.instructions} onChange={(e) => setA({ ...a, instructions: e.target.value })} />
        <details style={{ marginTop: 10 }}>
          <summary className="small muted">Regras fixas da plataforma (sempre aplicadas, não editáveis)</summary>
          <pre className="small" style={{ whiteSpace: "pre-wrap" }}>{props.platformRules}</pre>
        </details>

        <h2 style={{ marginTop: 22 }}>Horário de atendimento automático</h2>
        <label className="check">
          <input type="checkbox" checked={alwaysOn} onChange={(e) => setAlwaysOn(e.target.checked)} /> 24 horas, todos os dias
        </label>
        {!alwaysOn &&
          DAYS.map((name, d) => {
            const h = dayHours(d);
            return (
              <div key={d} className="row" style={{ margin: "4px 0" }}>
                <label className="check" style={{ width: 120, margin: 0 }}>
                  <input type="checkbox" checked={!!h} onChange={(e) => setDay(d, e.target.checked ? {} : null)} /> {name}
                </label>
                {h && (
                  <>
                    <input type="time" style={{ width: 120 }} value={h.start} onChange={(e) => setDay(d, { start: e.target.value })} />
                    <span className="muted">até</span>
                    <input type="time" style={{ width: 120 }} value={h.end} onChange={(e) => setDay(d, { end: e.target.value })} />
                  </>
                )}
              </div>
            );
          })}
        <label>Mensagem fora do horário</label>
        <input type="text" value={a.outOfHoursMessage} onChange={(e) => setA({ ...a, outOfHoursMessage: e.target.value })} />
      </div>

      <div className="grid">
        <div className="card">
          <h2>Unidades atendidas</h2>
          {props.units.map((u) => (
            <label key={u.id} className="check">
              <input type="checkbox" checked={a.unitIds.includes(u.id)} onChange={() => setA({ ...a, unitIds: toggle(a.unitIds, u.id) })} />
              {u.name} <span className="muted small">({u.city})</span>
            </label>
          ))}
        </div>
        <div className="card">
          <h2>Ações permitidas</h2>
          {props.actions.map((x) => (
            <label key={x.key} className="check">
              <input
                type="checkbox"
                checked={a.allowedActions.includes(x.key)}
                onChange={() => setA({ ...a, allowedActions: toggle(a.allowedActions, x.key) })}
              />
              {x.label}
            </label>
          ))}
        </div>
        <div className="card">
          <h2>Modelo de linguagem</h2>
          <label>Provedor</label>
          <select value={a.llmProvider} onChange={(e) => setA({ ...a, llmProvider: e.target.value })}>
            <option value="auto">Automático (.env)</option>
            <option value="anthropic">Anthropic Claude</option>
            <option value="openai">OpenAI</option>
            <option value="gemini">Google Gemini</option>
            <option value="demo">Demo determinístico (sem chave)</option>
          </select>
          <label>Modelo (opcional)</label>
          <input type="text" placeholder="padrão do .env" value={a.llmModel ?? ""} onChange={(e) => setA({ ...a, llmModel: e.target.value })} />
          <p className="small muted">As chaves ficam só no servidor (.env).</p>
        </div>
        {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}
        <button className="primary" disabled={busy || !props.canEdit} onClick={save}>
          {props.canEdit ? (busy ? "Salvando..." : "Salvar configuração") : "Somente administradores editam"}
        </button>
      </div>
    </div>
  );
}
