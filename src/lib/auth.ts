// Sessão do painel: cookie assinado com HMAC (SESSION_SECRET). Sem estado no servidor.

import bcrypt from "bcryptjs";
import { createHmac, timingSafeEqual } from "node:crypto";
import { prisma } from "./db";

export const SESSION_COOKIE = "painel_sessao";
const MAX_AGE_S = 60 * 60 * 12;

export interface Session {
  userId: string;
  companyId: string;
  role: "ADMIN" | "ATTENDANT";
  unitId: string | null;
  name: string;
  exp: number;
}

function secret(): string {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 16) throw new Error("SESSION_SECRET ausente ou curto demais");
  return s;
}

function sign(data: string) {
  return createHmac("sha256", secret()).update(data).digest("base64url");
}

export function createSessionToken(session: Omit<Session, "exp">): string {
  const payload = Buffer.from(JSON.stringify({ ...session, exp: Date.now() + MAX_AGE_S * 1000 })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function verifySessionToken(token: string | undefined | null): Session | null {
  if (!token) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = sign(payload);
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString()) as Session;
    return session.exp > Date.now() ? session : null;
  } catch {
    return null;
  }
}

export function sessionCookie(token: string) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE_S}${
    process.env.NODE_ENV === "production" ? "; Secure" : ""
  }`;
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

/** Lê a sessão do cabeçalho Cookie (rotas de API). */
export function getSessionFromRequest(req: Request): Session | null {
  const cookie = req.headers.get("cookie") ?? "";
  const match = cookie.split(/;\s*/).find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  return verifySessionToken(match?.slice(SESSION_COOKIE.length + 1));
}

export async function authenticate(email: string, password: string): Promise<Session | null> {
  const user = await prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
  if (!user || !bcrypt.compareSync(password, user.passwordHash)) return null;
  return {
    userId: user.id,
    companyId: user.companyId,
    role: user.role,
    unitId: user.unitId,
    name: user.name,
    exp: 0,
  };
}
