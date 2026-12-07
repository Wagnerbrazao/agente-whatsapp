"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

const lines = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

export function QaRunButton({ disabled }: { disabled: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div>
      <button
        className="primary"
        disabled={busy || disabled}
        onClick={async () => {
          setBusy(true);
          setError("");
          const res = await fetch("/api/qa/run", { method: "POST" });
          setBusy(false);
          if (!res.ok) setError((await res.json()).error ?? "Falha ao rodar");
          router.refresh();
        }}
      >
        {busy ? "Rodando os casos… (pode levar alguns minutos)" : "Rodar suíte"}
      </button>
      {error && <div className="notice error">{error}</div>}
    </div>
  );
}

export function QaDefaultsButton() {
  const router = useRouter();
  return (
    <button
      onClick={async () => {
        await fetch("/api/qa/defaults", { method: "POST" });
        router.refresh();
      }}
    >
      Adicionar os 6 casos padrão
    </button>
  );
}

export function QaDeleteCase({ id }: { id: string }) {
  const router = useRouter();
  return (
    <button
      className="ghost"
      onClick={async () => {
        if (!confirm("Excluir este caso?")) return;
        await fetch(`/api/qa/cases/${id}`, { method: "DELETE" });
        router.refresh();
      }}
    >
      Excluir
    </button>
  );
}

export function QaCaseForm({ tools }: { tools: Array<{ name: string; label: string }> }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [tool, setTool] = useState("");
  const [noTool, setNoTool] = useState("");
  const [handoff, setHandoff] = useState("");
  const [contains, setContains] = useState("");
  const [notContains, setNotContains] = useState("");
  const [error, setError] = useState("");
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const expect = {
      ...(tool ? { tool } : {}),
      ...(noTool ? { noTool } : {}),
      ...(handoff ? { handoff: handoff === "sim" } : {}),
      ...(lines(contains).length ? { contains: lines(contains) } : {}),
      ...(lines(notContains).length ? { notContains: lines(notContains) } : {}),
    };
    const res = await fetch("/api/qa/cases", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, message, expect }) });
    if (!res.ok) return setError((await res.json()).error ?? "Falha ao salvar");
    setName("");
    setMessage("");
    setContains("");
    setNotContains("");
    router.refresh();
  }
  const toolSelect = (id: string, value: string, set: (v: string) => void) => (
    <select id={id} value={value} onChange={(e) => set(e.target.value)}>
      <option value="">Tanto faz</option>
      {tools.map((t) => <option key={t.name} value={t.name}>{t.label}</option>)}
    </select>
  );
  return (
    <form className="card" onSubmit={save}>
      <h2>Novo caso</h2>
      <label htmlFor="qa-name">Nome</label>
      <input id="qa-name" type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Pergunta sobre garantia" required />
      <label htmlFor="qa-msg">Mensagem do cliente</label>
      <textarea id="qa-msg" style={{ minHeight: 70 }} value={message} onChange={(e) => setMessage(e.target.value)} required />
      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "0 16px" }}>
        <div><label htmlFor="qa-tool">Deve chamar a ação</label>{toolSelect("qa-tool", tool, setTool)}</div>
        <div><label htmlFor="qa-notool">Não pode chamar</label>{toolSelect("qa-notool", noTool, setNoTool)}</div>
        <div>
          <label htmlFor="qa-handoff">Encaminha para humano?</label>
          <select id="qa-handoff" value={handoff} onChange={(e) => setHandoff(e.target.value)}>
            <option value="">Tanto faz</option>
            <option value="sim">Sim</option>
            <option value="nao">Não</option>
          </select>
        </div>
      </div>
      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "0 16px" }}>
        <div>
          <label htmlFor="qa-contains">A resposta deve conter (separe por vírgula)</label>
          <input id="qa-contains" type="text" value={contains} onChange={(e) => setContains(e.target.value)} />
        </div>
        <div>
          <label htmlFor="qa-notcontains">A resposta não pode conter</label>
          <input id="qa-notcontains" type="text" value={notContains} onChange={(e) => setNotContains(e.target.value)} />
        </div>
      </div>
      {error && <div className="notice error">{error}</div>}
      <div style={{ marginTop: 14 }}><button className="primary">Salvar caso</button></div>
    </form>
  );
}
