export function onlyDigits(value: string): string {
  return value.replace(/\D/g, "");
}

/** Telefone brasileiro normalizado: só dígitos, com DDI 55. Retorna null se inválido. */
export function normalizePhone(value: string): string | null {
  let d = onlyDigits(value);
  if (d.length === 10 || d.length === 11) d = "55" + d;
  if (d.length < 12 || d.length > 13) return null;
  return d;
}

export function formatBRL(cents: number): string {
  return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** Minúsculas, sem acentos, para comparações tolerantes. */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
