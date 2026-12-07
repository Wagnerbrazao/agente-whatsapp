"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function DocumentForm({ units }: { units: Array<{ id: string; name: string }> }) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [unitId, setUnitId] = useState("");
  const [error, setError] = useState("");
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const res = await fetch("/api/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, content, unitId: unitId || null }),
    });
    if (!res.ok) return setError((await res.json()).error ?? "Falha ao salvar");
    setTitle("");
    setContent("");
    router.refresh();
  }
  return (
    <form className="card" onSubmit={save}>
      <h2>Novo documento</h2>
      <label>Título</label>
      <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} required />
      <label>Vale para</label>
      <select value={unitId} onChange={(e) => setUnitId(e.target.value)}>
        <option value="">Todas as unidades</option>
        {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
      </select>
      <label>Conteúdo (parágrafos separados por linha em branco)</label>
      <textarea style={{ minHeight: 200 }} value={content} onChange={(e) => setContent(e.target.value)} required />
      {error && <div className="notice error">{error}</div>}
      <div style={{ marginTop: 12 }}><button className="primary">Salvar e indexar</button></div>
    </form>
  );
}

export function DeleteDocument({ id }: { id: string }) {
  const router = useRouter();
  return (
    <button
      className="danger"
      onClick={async () => {
        if (!confirm("Excluir este documento?")) return;
        await fetch(`/api/documents/${id}`, { method: "DELETE" });
        router.refresh();
      }}
    >
      Excluir
    </button>
  );
}
