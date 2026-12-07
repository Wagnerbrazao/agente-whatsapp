"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function NewAgentForm({ roles }: { roles: Array<{ key: string; label: string }> }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [teamRole, setTeamRole] = useState(roles[0]?.key ?? "GERAL");
  const [error, setError] = useState("");

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const res = await fetch("/api/agents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, teamRole }),
    });
    const body = await res.json();
    if (!res.ok) return setError(body.error ?? "Falha ao criar");
    router.push(`/agentes/${body.id}`);
  }

  return (
    <form onSubmit={create}>
      <label>Nome</label>
      <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Caio" />
      <label>Papel</label>
      <select value={teamRole} onChange={(e) => setTeamRole(e.target.value)}>
        {roles.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
      </select>
      <div style={{ marginTop: 12 }}><button className="primary" disabled={name.trim().length < 2}>Criar agente</button></div>
      {error && <div className="notice error">{error}</div>}
    </form>
  );
}
