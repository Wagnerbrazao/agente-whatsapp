"use client";
import { useCallback, useEffect, useState } from "react";

interface Status {
  session: string;
  status: string;
  account?: string | null;
  qr?: string | null;
  error?: string;
  queue?: { queued: number; lastSentAt: string | null; gapSeconds: number };
}

const LABEL: Record<string, [string, string]> = {
  WORKING: ["Conectado", "ok"],
  SCAN_QR_CODE: ["Aguardando leitura do QR", "accent"],
  STARTING: ["Iniciando...", ""],
  STOPPED: ["Parado (reiniciando)", ""],
  FAILED: ["Falhou (reiniciando)", "danger"],
  OFFLINE: ["WAHA fora do ar", "danger"],
  MISSING: ["Sessão não criada", "danger"],
};

export function WhatsappConnect({ isAdmin }: { isAdmin: boolean }) {
  const [st, setSt] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch("/api/whatsapp", { cache: "no-store" });
    const data = await res.json().catch(() => null);
    setSt(res.ok ? data : { session: "-", status: "MISSING", error: data?.error ?? `erro ${res.status}` });
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [load]);

  async function act(action: "restart" | "logout") {
    if (action === "logout" && !confirm("Desconectar o número? Será preciso ler o QR de novo.")) return;
    setBusy(true);
    await fetch("/api/whatsapp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
    setBusy(false);
    load();
  }

  if (!st) return <div className="card">Carregando...</div>;
  const [label, tone] = LABEL[st.status] ?? [st.status, ""];
  return (
    <div className="card">
      <p>
        Status: <span className={`badge ${tone}`}>{label}</span>
        {st.account && <span className="muted"> · {st.account}</span>}
        <span className="muted small"> · sessão {st.session} · atualiza a cada 3 s</span>
      </p>
      {st.error && <div className="notice error">{st.error}</div>}
      {st.queue && (
        <p className="small muted">
          Fila de envio: <strong>{st.queue.queued}</strong> {st.queue.queued === 1 ? "mensagem" : "mensagens"} · uma pessoa por vez, {st.queue.gapSeconds} s entre pessoas diferentes
          {st.queue.lastSentAt && ` · último envio ${new Date(st.queue.lastSentAt).toLocaleTimeString("pt-BR")}`}
        </p>
      )}
      {st.status === "SCAN_QR_CODE" && st.qr && (
        <div className="qr">
          <img src={st.qr} alt="QR Code do WhatsApp" width={260} height={260} />
          <ol>
            <li>No celular, abra o WhatsApp (ou WhatsApp Business).</li>
            <li>Dispositivos conectados → Conectar dispositivo.</li>
            <li>Aponte a câmera para este QR. Ele se renova sozinho.</li>
          </ol>
        </div>
      )}
      {st.status === "WORKING" && (
        <p className="small">Pronto. Mande uma mensagem de outro celular para este número: o agente de entrada responde.</p>
      )}
      {isAdmin && (
        <div className="row" style={{ gap: 8 }}>
          <button type="button" disabled={busy} onClick={() => act("restart")}>Reiniciar sessão</button>
          {st.status === "WORKING" && (
            <button type="button" className="danger" disabled={busy} onClick={() => act("logout")}>Desconectar número</button>
          )}
        </div>
      )}
    </div>
  );
}
