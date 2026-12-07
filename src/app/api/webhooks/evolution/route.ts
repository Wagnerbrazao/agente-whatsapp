// Webhook da Evolution API (WhatsApp de teste).
// Origem validada por token secreto na URL (?token=) ou no cabeçalho x-webhook-token,
// e pela instância cadastrada em ChannelAccount. Reenvios são descartados por idempotência.
import { timingSafeEqual } from "node:crypto";
import { runInBackground } from "@/lib/background";
import { isMessageUpsert, parseEvolutionMessages } from "@/lib/channels/evolution";
import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/logs";
import { receiveInbound } from "@/lib/services/inbound";

function tokenOk(given: string | null): boolean {
  const expected = process.env.EVOLUTION_WEBHOOK_TOKEN ?? "";
  if (!given || !expected || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

export async function POST(req: Request) {
  const url = new URL(req.url);
  if (!tokenOk(url.searchParams.get("token") ?? req.headers.get("x-webhook-token"))) {
    return Response.json({ error: "não autorizado" }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as { event?: string; instance?: string; data?: unknown } | null;
  if (!body) return Response.json({ error: "corpo inválido" }, { status: 400 });
  if (!isMessageUpsert(body.event)) return Response.json({ ignored: body.event ?? "sem evento" });

  const account = await prisma.channelAccount.findFirst({
    where: { provider: "EVOLUTION", externalId: String(body.instance ?? ""), active: true },
  });
  if (!account) {
    await logEvent({ level: "warn", source: "webhook:evolution", message: `Instância desconhecida: ${body.instance}` });
    return Response.json({ error: "instância desconhecida" }, { status: 404 });
  }

  const messages = parseEvolutionMessages(body);
  const work = Promise.all(
    messages.map((m) =>
      receiveInbound({
        provider: "evolution",
        externalId: `${account.externalId}:${m.externalId}`,
        companyId: account.companyId,
        agentId: account.agentId,
        channel: "WHATSAPP",
        channelAccountId: account.id,
        phone: m.phone,
        name: m.name,
        text: m.text,
        payload: body,
      }).catch((err) => console.error("[webhook:evolution]", err)),
    ),
  );
  await runInBackground(() => work);
  return Response.json({ received: messages.length });
}
