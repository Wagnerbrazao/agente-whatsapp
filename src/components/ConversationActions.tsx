"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

export function ConversationActions({ id, status, hasFollowUp = false }: { id: string; status: string; hasFollowUp?: boolean }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const t = setInterval(() => router.refresh(), 4000);
    return () => clearInterval(t);
  }, [router]);

  async function act(action: string, body?: unknown) {
    setBusy(true);
    setError("");
    const res = await fetch(`/api/conversations/${id}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    setBusy(false);
    if (!res.ok) setError((await res.json()).error ?? "Falha");
    router.refresh();
  }

  return (
    <div style={{ borderTop: "1px solid var(--line)", marginTop: 16, paddingTop: 14 }}>
      <div className="row">
        {status !== "HUMAN" && status !== "CLOSED" && <button onClick={() => act("assume")} disabled={busy}>Assumir conversa (pausa a agente)</button>}
        {(status === "HUMAN" || status === "WAITING_HUMAN") && <button className="primary" onClick={() => act("return")} disabled={busy}>Devolver para a agente</button>}
        {status === "BOT" && hasFollowUp && (
          <button onClick={() => act("followup")} disabled={busy} title="Antecipa o próximo passo da régua (para testar sem esperar)">
            Disparar próximo follow-up
          </button>
        )}
        {status !== "CLOSED" && <button className="danger" onClick={() => act("close")} disabled={busy}>Encerrar</button>}
      </div>
      {status !== "CLOSED" && (
        <form
          className="row"
          style={{ marginTop: 12 }}
          onSubmit={(e) => {
            e.preventDefault();
            const t = text;
            setText("");
            void act("reply", { text: t });
          }}
        >
          <input type="text" style={{ flex: 1 }} placeholder="Responder como atendente (assume a conversa)" value={text} onChange={(e) => setText(e.target.value)} />
          <button disabled={busy || !text.trim()}>Enviar</button>
        </form>
      )}
      {error && <div className="notice error">{error}</div>}
    </div>
  );
}
