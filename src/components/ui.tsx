const CONV: Record<string, [string, string]> = {
  BOT: ["Agente respondendo", "accent"],
  WAITING_HUMAN: ["Aguardando humano", "warn"],
  HUMAN: ["Com atendente", "warn"],
  CLOSED: ["Encerrada", ""],
};
const APPT: Record<string, [string, string]> = {
  CONFIRMED: ["Confirmado", "ok"],
  PENDING: ["Pendente (unidade confirma)", "warn"],
  FAILED: ["Falhou", "danger"],
  CANCELLED: ["Cancelado", ""],
};
const GENERIC: Record<string, string> = {
  SUCCESS: "ok",
  ERROR: "danger",
  DENIED: "danger",
  OPEN: "warn",
  ACCEPTED: "accent",
  RESOLVED: "ok",
  NEW: "accent",
  SCHEDULED: "ok",
  ONLINE: "ok",
  OFFLINE: "danger",
  NOT_INTEGRATED: "warn",
  error: "danger",
  warn: "warn",
  info: "",
};

export function ConvStatus({ status }: { status: string }) {
  const [label, tone] = CONV[status] ?? [status, ""];
  return <span className={`badge ${tone}`}>{label}</span>;
}

export function ApptStatus({ status }: { status: string }) {
  const [label, tone] = APPT[status] ?? [status, ""];
  return <span className={`badge ${tone}`}>{label}</span>;
}

export function Badge({ value, label }: { value: string; label?: string }) {
  return <span className={`badge ${GENERIC[value] ?? ""}`}>{label ?? value}</span>;
}

export function dt(d: Date | string) {
  return new Date(d).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
}

export function brl(cents: number | null | undefined) {
  return cents == null ? "—" : (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function phoneFmt(p: string) {
  const m = p.match(/^55(\d{2})(\d{4,5})(\d{4})$/);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : p;
}
