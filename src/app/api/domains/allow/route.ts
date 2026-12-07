// Usado pelo Caddy (on_demand_tls ask) antes de emitir um certificado HTTPS para um domínio.
// Público por necessidade; responde só 200 ou 404, sem dizer de qual empresa é o domínio.
import { isAllowedDomain } from "@/lib/services/branding";

export async function GET(req: Request) {
  const domain = new URL(req.url).searchParams.get("domain");
  return new Response(null, { status: (await isAllowedDomain(domain)) ? 200 : 404 });
}
