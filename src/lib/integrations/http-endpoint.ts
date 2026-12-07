// Integração por endpoint (o "APIs e webhooks" do painel): a empresa cadastra uma URL do sistema
// dela e os agentes passam a poder chamá-la como ferramenta.
//
// Regras:
//  - variáveis {{nome}} na URL (codificadas) e no corpo JSON (escapadas);
//  - só https e só endereços públicos (bloqueia localhost/rede interna: evita SSRF), a não ser
//    que ENDPOINTS_ALLOW_PRIVATE=true (desenvolvimento);
//  - autenticação bearer, chave de API em cabeçalho ou básica; o segredo fica cifrado no banco;
//  - timeout por chamada e novas tentativas só em falha de rede, 429 e 5xx;
//  - JSONPath simples ($.a.b[0].c, $.itens[*].nome) para devolver ao modelo só o que importa.

import type { ApiEndpoint } from "@prisma/client";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { decryptSecret } from "../crypto";

export interface EndpointParam {
  name: string;
  description: string;
  required?: boolean;
}

export interface EndpointResult {
  ok: boolean;
  status: number;
  /** o que vai para o modelo */
  data: unknown;
  error?: string;
  attempts: number;
}

export class EndpointBlockedError extends Error {}

const MAX_BODY = 4000;

export function paramsOf(value: unknown): EndpointParam[] {
  return Array.isArray(value) ? (value as EndpointParam[]).filter((p) => p && typeof p.name === "string") : [];
}

export function fillUrl(template: string, args: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, k) => encodeURIComponent(String(args[k] ?? "")));
}

export function fillBody(template: string, args: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, k) => JSON.stringify(String(args[k] ?? "")).slice(1, -1));
}

/** JSONPath reduzido: $, .campo, [n], [*]. */
export function jsonPath(data: unknown, path: string | null | undefined): unknown {
  if (!path || path.trim() === "$") return data;
  const tokens = path
    .trim()
    .replace(/^\$\.?/, "")
    .match(/[^.[\]]+|\[(\d+|\*)\]/g);
  if (!tokens) return data;
  let cur: unknown[] = [data];
  for (const raw of tokens) {
    const t = raw.startsWith("[") ? raw.slice(1, -1) : raw;
    const next: unknown[] = [];
    for (const v of cur) {
      if (v == null) continue;
      if (t === "*") {
        if (Array.isArray(v)) next.push(...v);
        else if (typeof v === "object") next.push(...Object.values(v as object));
      } else if (Array.isArray(v) && /^\d+$/.test(t)) next.push(v[Number(t)]);
      else if (typeof v === "object") next.push((v as Record<string, unknown>)[t]);
    }
    cur = next;
  }
  const wildcard = tokens.some((t) => t === "[*]");
  return wildcard ? cur.filter((v) => v !== undefined) : cur[0];
}

function isPrivateIp(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80")) return true;
    const mapped = v.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    return mapped ? isPrivateIp(mapped[1]) : false;
  }
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
  );
}

/** Garante que a URL é https e aponta para a internet pública. */
export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new EndpointBlockedError("URL inválida");
  }
  if (process.env.ENDPOINTS_ALLOW_PRIVATE === "true") return url;
  if (url.protocol !== "https:") throw new EndpointBlockedError("Use uma URL https");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new EndpointBlockedError("Domínio não encontrado");
  if (addrs.some((a) => isPrivateIp(a.address))) throw new EndpointBlockedError("Endereço interno bloqueado");
  return url;
}

function authHeaders(ep: Pick<ApiEndpoint, "authType" | "authHeader" | "secretEnc">): Record<string, string> {
  if (ep.authType === "none" || !ep.secretEnc) return {};
  const secret = decryptSecret(ep.secretEnc);
  if (ep.authType === "bearer") return { Authorization: `Bearer ${secret}` };
  if (ep.authType === "api_key") return { [ep.authHeader || "X-API-Key"]: secret };
  if (ep.authType === "basic") return { Authorization: `Basic ${Buffer.from(secret).toString("base64")}` };
  return {};
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function callEndpoint(
  ep: Pick<ApiEndpoint, "method" | "url" | "bodyTemplate" | "authType" | "authHeader" | "secretEnc" | "jsonPath" | "timeoutMs" | "retries">,
  args: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<EndpointResult> {
  const url = await assertPublicUrl(fillUrl(ep.url, args));
  const method = ep.method.toUpperCase();
  const hasBody = !["GET", "HEAD", "DELETE"].includes(method) && !!ep.bodyTemplate;
  const headers: Record<string, string> = { Accept: "application/json", ...authHeaders(ep) };
  if (hasBody) headers["Content-Type"] = "application/json";
  const body = hasBody ? fillBody(ep.bodyTemplate!, args) : undefined;

  let attempts = 0;
  let last: EndpointResult = { ok: false, status: 0, data: null, error: "sem resposta", attempts: 0 };
  const maxAttempts = 1 + Math.max(0, Math.min(3, ep.retries));
  while (attempts < maxAttempts) {
    attempts++;
    try {
      const res = await fetchImpl(url, { method, headers, body, redirect: "error", signal: AbortSignal.timeout(ep.timeoutMs) });
      const text = (await res.text()).slice(0, 200_000);
      let parsed: unknown = text;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        /* resposta não-JSON segue como texto */
      }
      if (res.ok) {
        const picked = jsonPath(parsed, ep.jsonPath);
        const str = JSON.stringify(picked ?? null);
        return { ok: true, status: res.status, data: str.length > MAX_BODY ? `${str.slice(0, MAX_BODY)}…` : picked, attempts };
      }
      last = { ok: false, status: res.status, data: null, error: statusMeaning(res.status), attempts };
      if (res.status !== 429 && res.status < 500) return last;
    } catch (err) {
      last = { ok: false, status: 0, data: null, error: err instanceof Error && err.name === "TimeoutError" ? "tempo esgotado" : "falha de rede", attempts };
    }
    if (attempts < maxAttempts) await sleep(400 * 2 ** (attempts - 1));
  }
  return last;
}

export function statusMeaning(status: number): string {
  if (status === 400 || status === 422) return "dado inválido";
  if (status === 401 || status === 403) return "falha de autenticação";
  if (status === 404) return "não encontrado";
  if (status === 429) return "limite de requisições";
  if (status >= 500) return "sistema do cliente indisponível";
  return `erro ${status}`;
}
