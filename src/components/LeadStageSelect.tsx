"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function LeadStageSelect(props: { leadId: string; stageId: string; stages: Array<{ id: string; name: string; kind: string }> }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function move(stageId: string) {
    const stage = props.stages.find((s) => s.id === stageId);
    let lostReason: string | null = null;
    if (stage?.kind === "LOST") {
      lostReason = window.prompt("Motivo da perda?", "Marcado no painel");
      if (lostReason === null) return;
    }
    setBusy(true);
    const res = await fetch(`/api/leads/${props.leadId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stageId, lostReason }),
    });
    setBusy(false);
    if (!res.ok) window.alert((await res.json()).error ?? "Falha ao mover");
    router.refresh();
  }

  return (
    <select className="mini" value={props.stageId} disabled={busy} onChange={(e) => void move(e.target.value)} aria-label="Mover para etapa">
      {props.stages.map((s) => (
        <option key={s.id} value={s.id}>{s.name}</option>
      ))}
    </select>
  );
}
