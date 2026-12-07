import { authenticate, createSessionToken, sessionCookie } from "@/lib/auth";
import { companyByHost } from "@/lib/services/branding";

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { email?: string; password?: string };
  const session = await authenticate(String(body.email ?? ""), String(body.password ?? ""));
  // No domínio próprio de uma empresa só entram os usuários dela (mesma mensagem de erro, sem revelar nada)
  const brand = await companyByHost(req.headers.get("host"));
  if (!session || (brand && session.companyId !== brand.id)) return Response.json({ error: "E-mail ou senha inválidos" }, { status: 401 });
  const { exp: _exp, ...rest } = session;
  return new Response(JSON.stringify({ ok: true }), {
    headers: { "Content-Type": "application/json", "Set-Cookie": sessionCookie(createSessionToken(rest)) },
  });
}
