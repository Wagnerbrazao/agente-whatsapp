"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function EntryAgentSelect(props: { agents: Array<{ id: string; name: string }>; entryId: string | null; disabled: boolean }) {
  const router = useRouter();
  const [value, setValue] = useState(props.entryId ?? "");
  const [msg, setMsg] = useState("");

  async function save(agentId: string) {
    setValue(agentId);
    const res = await fetch("/api/agents/entry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agentId }),
    });
    setMsg(res.ok ? "Salvo. Vale para conversas novas." : "Falha ao salvar");
    router.refresh();
  }

  if (props.disabled) return <p className="small muted">Nenhum número conectado ainda.</p>;
  return (
    <>
      <select value={value} onChange={(e) => void save(e.target.value)}>
        {props.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select>
      {msg && <div className="notice info">{msg}</div>}
    </>
  );
}
