"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

type Step = { delayMinutes: number; goal: string; template: string; templateName: string };
type Policy = { enabled: boolean; agentId: string | null; closeAfterMinutes: number; quietStart: string; quietEnd: string; steps: Step[] };

function human(min: number) {
  if (min < 60) return `${min} min`;
  if (min < 60 * 48) return `${Math.round((min / 60) * 10) / 10} h`;
  return `${Math.round((min / 1440) * 10) / 10} dias`;
}

export function FollowUpPolicyForm(props: { initial: Policy; agents: Array<{ id: string; name: string; teamRole: string }>; canEdit: boolean }) {
  const router = useRouter();
  const [p, setP] = useState<Policy>(props.initial);
  const [msg, setMsg] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const setStep = (i: number, patch: Partial<Step>) => setP({ ...p, steps: p.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const ro = !props.canEdit;

  // Tempo acumulado desde a última mensagem do cliente → avisa quando o passo cai fora da janela de 24h
  let acc = 0;

  async function save() {
    setMsg(null);
    const res = await fetch("/api/followup-policy", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(p),
    });
    if (res.ok) {
      setMsg({ kind: "info", text: "Régua salva." });
      router.refresh();
    } else {
      const body = await res.json();
      setMsg({ kind: "error", text: body.issues ? body.issues.map((i: any) => `${i.path.join(".")}: ${i.message}`).join("; ") : body.error });
    }
  }

  return (
    <>
      <label className="check"><input type="checkbox" checked={p.enabled} disabled={ro} onChange={(e) => setP({ ...p, enabled: e.target.checked })} /> Follow-up ligado</label>
      <label>Agente que escreve os follow-ups</label>
      <select value={p.agentId ?? ""} disabled={ro} onChange={(e) => setP({ ...p, agentId: e.target.value || null })}>
        <option value="">O agente que está com a conversa</option>
        {props.agents.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.teamRole})</option>)}
      </select>
      <div className="row">
        <div><label>Silêncio a partir de</label><input type="time" value={p.quietStart} disabled={ro} onChange={(e) => setP({ ...p, quietStart: e.target.value })} /></div>
        <div><label>até</label><input type="time" value={p.quietEnd} disabled={ro} onChange={(e) => setP({ ...p, quietEnd: e.target.value })} /></div>
      </div>

      {p.steps.map((s, i) => {
        acc += s.delayMinutes;
        const outside = acc >= 24 * 60;
        return (
          <div key={i} className="card" style={{ marginTop: 12, padding: 12 }}>
            <div className="spread" style={{ marginBottom: 0 }}>
              <strong>{i + 1}º follow-up</strong>
              <span className="small muted">
                {human(acc)} sem resposta · {outside ? <span style={{ color: "var(--warn)" }}>fora da janela de 24h: só template</span> : "texto livre do agente"}
              </span>
            </div>
            <label>Esperar (minutos depois do passo anterior)</label>
            <input type="text" inputMode="numeric" value={s.delayMinutes} disabled={ro} onChange={(e) => setStep(i, { delayMinutes: Number(e.target.value.replace(/\D/g, "")) || 0 })} />
            <label>Objetivo da mensagem (o agente escreve a partir disto)</label>
            <input type="text" value={s.goal} disabled={ro} onChange={(e) => setStep(i, { goal: e.target.value })} />
            <label>Texto do template {outside ? "(obrigatório)" : "(reserva)"} · use {"{nome}"} e {"{interesse}"}</label>
            <textarea style={{ minHeight: 60 }} value={s.template} disabled={ro} onChange={(e) => setStep(i, { template: e.target.value })} />
            <label>Nome do template aprovado na Meta (API oficial)</label>
            <input type="text" value={s.templateName} disabled={ro} onChange={(e) => setStep(i, { templateName: e.target.value })} />
            {!ro && <button className="danger" style={{ marginTop: 8 }} onClick={() => setP({ ...p, steps: p.steps.filter((_, j) => j !== i) })}>Remover passo</button>}
          </div>
        );
      })}
      <label>Marcar como perdido depois da última tentativa (minutos)</label>
      <input type="text" inputMode="numeric" value={p.closeAfterMinutes} disabled={ro} onChange={(e) => setP({ ...p, closeAfterMinutes: Number(e.target.value.replace(/\D/g, "")) || 0 })} />
      {!ro && (
        <div className="row" style={{ marginTop: 12 }}>
          <button onClick={() => setP({ ...p, steps: [...p.steps, { delayMinutes: 1440, goal: "", template: "", templateName: "" }] })}>Adicionar passo</button>
          <button className="primary" onClick={() => void save()}>Salvar régua</button>
        </div>
      )}
      {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}
    </>
  );
}
