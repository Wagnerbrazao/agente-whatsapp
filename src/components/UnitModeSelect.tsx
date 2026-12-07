"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

const LABELS: Record<string, string> = {
  ONLINE: "Online (confirma na hora)",
  OFFLINE: "Fora do ar (simular falha)",
  NOT_INTEGRATED: "Sem integração (fica pendente)",
};

export function UnitModeSelect({ id, mode, disabled }: { id: string; mode: string; disabled?: boolean }) {
  const router = useRouter();
  const [value, setValue] = useState(mode);
  async function change(v: string) {
    setValue(v);
    await fetch(`/api/units/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agendaMode: v }) });
    router.refresh();
  }
  return (
    <select value={value} disabled={disabled} onChange={(e) => change(e.target.value)}>
      {Object.entries(LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
    </select>
  );
}
