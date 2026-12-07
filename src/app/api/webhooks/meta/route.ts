// Webhook da WhatsApp Cloud API oficial (Meta).
// GET: verificação do endpoint (hub.verify_token). POST: assinatura X-Hub-Signature-256 obrigatória.
import { runInBackground } from "@/lib/background";
import { parseMetaWebhook, verifyMetaSignature } from "@/lib/channels/meta";
import { prisma } from "@/lib/db";
import { receiveInbound } from "@/lib/services/inbound";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const expected = process.env.META_VERIFY_TOKEN;
  if (
    expected &&
    url.searchParams.get("hub.mode") === "subscribe" &&
    url.searchParams.get("hub.verify_token") === expected
  ) {
    return new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 });
  }
  return new Response("forbidden", { status: 403 });
}

export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"), process.env.META_APP_SECRET ?? "")) {
    return Response.json({ error: "assinatura inválida" }, { status: 401 });
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return Response.json({ error: "corpo inválido" }, { status: 400 });
  }
  const messages = parseMetaWebhook(body);
  const work = Promise.all(
    messages.map(async (m) => {
      const account = await prisma.channelAccount.findFirst({
        where: { provider: "META_CLOUD", externalId: m.phoneNumberId, active: true },
      });
      if (!account) return;
      await receiveInbound({
        provider: "meta",
        externalId: m.externalId,
        companyId: account.companyId,
        agentId: account.agentId,
        channel: "WHATSAPP",
        channelAccountId: account.id,
        phone: m.phone,
        name: m.name,
        text: m.text,
        payload: body,
      }).catch((err) => console.error("[webhook:meta]", err));
    }),
  );
  await runInBackground(() => work);
  return Response.json({ received: messages.length });
}
