"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

type Check = { ok: boolean; message: string; expected: { cname: string | null; ips: string[] }; found: { cname: string[]; ips: string[] } };

export function BrandingForm(props: { brandName: string; brandColor: string; customDomain: string; companyName: string }) {
  const router = useRouter();
  const [brandName, setBrandName] = useState(props.brandName);
  const [brandColor, setBrandColor] = useState(props.brandColor || "#2a43d9");
  const [customDomain, setCustomDomain] = useState(props.customDomain);
  const [msg, setMsg] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const res = await fetch("/api/branding", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ brandName: brandName || null, brandColor: brandColor || null, customDomain: customDomain || null }),
    });
    setBusy(false);
    if (!res.ok) {
      const body = await res.json();
      return setMsg({ kind: "error", text: body.issues?.map((i: { message: string }) => i.message).join(" · ") ?? body.error ?? "Falha ao salvar" });
    }
    setMsg({ kind: "info", text: "Salvo." });
    router.refresh();
  }

  return (
    <form className="card" onSubmit={save}>
      <h2>Marca e domínio</h2>
      <div className="grid" style={{ gridTemplateColumns: "minmax(0, 1fr) 160px", gap: "0 16px" }}>
        <div>
          <label htmlFor="b-name">Nome exibido no login e no painel</label>
          <input id="b-name" type="text" value={brandName} onChange={(e) => setBrandName(e.target.value)} placeholder={props.companyName} />
        </div>
        <div>
          <label htmlFor="b-color">Cor da marca</label>
          <div className="row" style={{ flexWrap: "nowrap", gap: 8 }}>
            <input id="b-color" type="color" value={brandColor} onChange={(e) => setBrandColor(e.target.value)} style={{ width: 44, height: 40, padding: 2, border: "1px solid var(--line)", borderRadius: 8 }} />
            <input type="text" aria-label="Cor em hexadecimal" value={brandColor} onChange={(e) => setBrandColor(e.target.value)} />
          </div>
        </div>
      </div>
      <label htmlFor="b-domain">Domínio do painel</label>
      <input id="b-domain" type="text" inputMode="url" value={customDomain} onChange={(e) => setCustomDomain(e.target.value)} placeholder="painel.suaempresa.com.br" />
      {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}
      <div style={{ marginTop: 14 }}><button className="primary" disabled={busy}>{busy ? "Salvando..." : "Salvar"}</button></div>
    </form>
  );
}

export function VerifyDomainButton() {
  const router = useRouter();
  const [check, setCheck] = useState<Check | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div>
      <button
        className="primary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError("");
          const res = await fetch("/api/branding/verify", { method: "POST" });
          setBusy(false);
          if (!res.ok) return setError((await res.json()).error ?? "Falha ao verificar");
          setCheck(await res.json());
          router.refresh();
        }}
      >
        {busy ? "Verificando..." : "Verificar DNS"}
      </button>
      {error && <div className="notice error">{error}</div>}
      {check && (
        <div className={`notice ${check.ok ? "info" : ""}`}>
          {check.message}
          <div className="small" style={{ marginTop: 4 }}>
            Encontrado: {check.found.cname.length ? `CNAME ${check.found.cname.join(", ")}` : "sem CNAME"}
            {check.found.ips.length ? ` · A ${check.found.ips.join(", ")}` : ""}
          </div>
        </div>
      )}
    </div>
  );
}
