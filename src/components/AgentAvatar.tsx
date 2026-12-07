// Crachá do agente: inicial do nome sobre a cor do papel no time. A mesma cor identifica o
// agente em todo o painel (time, conversas, simulador, visão geral).

export const ROLE_COLORS: Record<string, string> = {
  RECEPCAO: "var(--role-recepcao)",
  VENDAS: "var(--role-vendas)",
  FOLLOWUP: "var(--role-followup)",
  POS_VENDA: "var(--role-posvenda)",
  GERAL: "var(--role-geral)",
  HUMANO: "var(--role-humano)",
};

export function roleColor(role?: string | null) {
  return ROLE_COLORS[role ?? "GERAL"] ?? ROLE_COLORS.GERAL;
}

export function AgentAvatar({
  name,
  role,
  size = 32,
  live = false,
}: {
  name: string;
  role?: string | null;
  size?: number;
  live?: boolean;
}) {
  const initial = name.trim().charAt(0).toUpperCase() || "?";
  return (
    <span
      className="avatar"
      style={{ ["--av" as string]: roleColor(role), width: size, height: size, fontSize: Math.round(size * 0.46) }}
      aria-hidden="true"
    >
      {initial}
      {live && <span className="live" />}
    </span>
  );
}
