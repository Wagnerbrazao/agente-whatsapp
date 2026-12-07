"use client";
import { useState } from "react";

type Field = { key: string; label: string; question: string };

export function QualificationFieldsForm({ initial, canEdit }: { initial: Field[]; canEdit: boolean }) {
  const [fields, setFields] = useState<Field[]>(initial);
  const [msg, setMsg] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const set = (i: number, patch: Partial<Field>) => setFields(fields.map((f, j) => (j === i ? { ...f, ...patch } : f)));

  async function save() {
    setMsg(null);
    const res = await fetch("/api/settings/qualification", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fields }),
    });
    if (res.ok) setMsg({ kind: "info", text: "Perguntas salvas. Valem para as próximas conversas." });
    else {
      const body = await res.json();
      setMsg({ kind: "error", text: body.issues ? body.issues.map((i: any) => `${i.path.join(".")}: ${i.message}`).join("; ") : body.error });
    }
  }

  return (
    <>
      <table>
        <thead><tr><th style={{ width: 130 }}>Chave</th><th style={{ width: 170 }}>Nome</th><th>Pergunta de exemplo</th><th /></tr></thead>
        <tbody>
          {fields.map((f, i) => (
            <tr key={i}>
              <td><input type="text" value={f.key} disabled={!canEdit} onChange={(e) => set(i, { key: e.target.value })} /></td>
              <td><input type="text" value={f.label} disabled={!canEdit} onChange={(e) => set(i, { label: e.target.value })} /></td>
              <td><input type="text" value={f.question} disabled={!canEdit} onChange={(e) => set(i, { question: e.target.value })} /></td>
              <td>{canEdit && <button className="danger" onClick={() => setFields(fields.filter((_, j) => j !== i))}>Remover</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {canEdit && (
        <div className="row" style={{ marginTop: 10 }}>
          <button onClick={() => setFields([...fields, { key: "", label: "", question: "" }])}>Adicionar pergunta</button>
          <button className="primary" onClick={() => void save()}>Salvar perguntas</button>
        </div>
      )}
      {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}
    </>
  );
}
