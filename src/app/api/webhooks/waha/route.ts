// Webhook da WAHA (WhatsApp HTTP API).
// Origem validada pelo cabeçalho x-webhook-token (definido na sessão como customHeader) ou ?token=,
// e pela sessão cadastrada em ChannelAccount. Reenvios são descartados por idempotência.
import { timingSafeEqual } from "node:crypto";
import { runInBackground } from "@/lib/background";
import { parseWahaMessage, resolveWahaPhone, type WahaEvent } from "@/lib/channels/waha";
import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/logs";
import { receiveInbound } from "@/lib/services/inbound";

function tokenOk(given: string | null): boolean {
  const expected = process.env.WAHA_WEBHOOK_TOKEN ?? "";
  if (!given || !expected || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

export async function POST(req: Request) {
  const url = new URL(req.url);
  if (!tokenOk(req.headers.get("x-webhook-token") ?? url.searchParams.get("token"))) {
    return Response.json({ error: "não autorizado" }, { status: 401 });
  }
  const body = (await req.json().catch(() => null)) as WahaEvent | null;
  if (!body) return Response.json({ error: "corpo inválido" }, { status: 400 });

  const msg = parseWahaMessage(body);
  if (!msg) return Response.json({ ignored: body.event ?? "sem evento" });

  const session = String(body.session ?? "");
  const account = await prisma.channelAccount.findFirst({ where: { provider: "WAHA", externalId: session, active: true } });
  if (!account) {
    await logEvent({ level: "warn", source: "webhook:waha", message: `Sessão desconhecida: ${session}` });
    return Response.json({ error: "sessão desconhecida" }, { status: 404 });
  }

  const work = (async () => {
    const phone = await resolveWahaPhone(session, msg.chatId);
    await receiveInbound({
      provider: "waha",
      externalId: `${session}:${msg.externalId}`,
      companyId: account.companyId,
      agentId: account.agentId,
      channel: "WHATSAPP",
      channelAccountId: account.id,
      phone,
      name: msg.name,
      waChatId: msg.chatId,
      text: msg.text,
      payload: body,
    });
  })().catch((err) => console.error("[webhook:waha]", err));
  await runInBackground(() => work);
  return Response.json({ received: 1 });
}
