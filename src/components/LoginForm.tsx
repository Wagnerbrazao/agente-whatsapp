"use client";
import { useState } from "react";

export function LoginForm({ demoEmail = "" }: { demoEmail?: string }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(e.currentTarget);
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: form.get("email"), password: form.get("password") }),
    });
    setBusy(false);
    if (res.ok) window.location.href = "/";
    else setError((await res.json()).error ?? "Falha no login");
  }
  return (
    <form onSubmit={submit}>
      <label htmlFor="email">E-mail</label>
      <input id="email" name="email" type="email" defaultValue={demoEmail} required />
      <label htmlFor="password">Senha</label>
      <input id="password" name="password" type="password" required />
      {error && <div className="notice error">{error}</div>}
      <div style={{ marginTop: 20 }}>
        <button className="primary" disabled={busy} style={{ width: "100%", justifyContent: "center", padding: "10px 14px" }}>{busy ? "Entrando..." : "Entrar"}</button>
      </div>
    </form>
  );
}
