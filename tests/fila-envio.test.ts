// Fila de envio do WhatsApp: uma pessoa por vez, 45 s entre pessoas diferentes,
// nunca dois envios simultâneos pelo mesmo número, ordem de chegada e novas tentativas.
import type { ChannelAccount, OutboundMessage } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deliver } from "@/lib/channels/send";
import { prisma } from "@/lib/db";
import { processOutbox, supersedeQueuedReplies } from "@/lib/services/outbox";
import { setNow } from "@/lib/time";
import { seed } from "./helpers";

let s: Awaited<ReturnType<typeof seed>>;
let account: ChannelAccount;
let t0: Date;

beforeEach(async () => {
  s = await seed();
  process.env.OUTBOX = "true";
  process.env.OUTBOX_GAP_SECONDS = "45";
  account = await prisma.channelAccount.findFirstOrThrow({ where: { companyId: s.drywash.id, provider: "EVOLUTION" } });
  t0 = new Date("2026-12-07T15:00:00Z");
  setNow(t0);
});
afterEach(() => {
  process.env.OUTBOX = "false";
  setNow(null);
});

const at = (seconds: number) => setNow(new Date(t0.getTime() + seconds * 1000));

/** Conversa de WhatsApp pronta para receber respostas pela conta Evolution do seed. */
async function chat(phone: string) {
  const contact = await prisma.contact.create({ data: { companyId: s.drywash.id, phone } });
  return prisma.conversation.create({
    data: { companyId: s.drywash.id, agentId: s.bia.id, contactId: contact.id, channel: "WHATSAPP", channelAccountId: account.id },
  });
}

async function reply(conversationId: string, text: string) {
  const msg = await prisma.message.create({ data: { companyId: s.drywash.id, conversationId, role: "AGENT", text } });
  const delivery = await deliver(conversationId, text, null, { messageId: msg.id });
  await prisma.message.update({ where: { id: msg.id }, data: { delivery } });
  return msg;
}

/** Remetente falso: registra a ordem e o maior número de envios simultâneos. */
function recorder(delayMs = 0) {
  const sent: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const send = async (_a: ChannelAccount, item: OutboundMessage) => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    sent.push(`${item.chatKey}:${item.text}`);
    inFlight--;
  };
  return { send, sent, max: () => maxInFlight };
}

describe("Fila de envio do WhatsApp", () => {
  it("resposta entra na fila (QUEUED) em vez de sair na hora", async () => {
    const a = await chat("5562900000001");
    const msg = await reply(a.id, "oi");
    expect((await prisma.message.findUniqueOrThrow({ where: { id: msg.id } })).delivery).toBe("QUEUED");
    expect(await prisma.outboundMessage.count({ where: { status: "QUEUED" } })).toBe(1);
  });

  it("uma pessoa a cada 45 s: a segunda pessoa espera o intervalo", async () => {
    const a = await chat("5562900000001");
    const b = await chat("5562900000002");
    await reply(a.id, "para A");
    await reply(b.id, "para B");
    const r = recorder();

    const run1 = await processOutbox({ send: r.send });
    expect(r.sent).toEqual(["5562900000001:para A"]);
    expect(run1.waiting).toBe(1);

    at(44);
    await processOutbox({ send: r.send });
    expect(r.sent).toHaveLength(1);

    at(45);
    await processOutbox({ send: r.send });
    expect(r.sent).toEqual(["5562900000001:para A", "5562900000002:para B"]);
  });

  it("mesma pessoa não espera o intervalo entre as próprias respostas", async () => {
    const a = await chat("5562900000001");
    await reply(a.id, "1");
    await reply(a.id, "2");
    const r = recorder();
    await processOutbox({ send: r.send });
    expect(r.sent).toEqual(["5562900000001:1", "5562900000001:2"]);
  });

  it("ordem de chegada: a resposta nova de A não passa na frente de B", async () => {
    const a = await chat("5562900000001");
    const b = await chat("5562900000002");
    await reply(a.id, "A1");
    await reply(b.id, "B1");
    await reply(a.id, "A2");
    const r = recorder();
    await processOutbox({ send: r.send });
    at(45);
    await processOutbox({ send: r.send });
    at(90);
    await processOutbox({ send: r.send });
    expect(r.sent.map((x) => x.split(":")[1])).toEqual(["A1", "B1", "A2"]);
  });

  it("nunca dois envios ao mesmo tempo, mesmo com vários workers rodando juntos", async () => {
    const a = await chat("5562900000001");
    for (let i = 0; i < 4; i++) await reply(a.id, `m${i}`);
    const r = recorder(50);
    await Promise.all([processOutbox({ send: r.send }), processOutbox({ send: r.send }), processOutbox({ send: r.send })]);
    expect(r.max()).toBe(1);
    expect(r.sent).toEqual(["5562900000001:m0", "5562900000001:m1", "5562900000001:m2", "5562900000001:m3"]);
    expect(await prisma.outboundMessage.count({ where: { status: "SENT" } })).toBe(4);
  });

  it("falha no envio: tenta 3 vezes e depois marca a mensagem como falha", async () => {
    const a = await chat("5562900000001");
    const msg = await reply(a.id, "oi");
    const failing = async () => {
      throw new Error("WhatsApp fora do ar");
    };
    await processOutbox({ send: failing });
    at(31);
    await processOutbox({ send: failing });
    at(31 + 121);
    const run = await processOutbox({ send: failing });
    expect(run.failed).toBe(1);
    expect((await prisma.message.findUniqueOrThrow({ where: { id: msg.id } })).delivery).toBe("FAILED");
    expect((await prisma.outboundMessage.findFirstOrThrow()).attempts).toBe(3);
  });

  it("canal desativado: a fila espera e nada é enviado", async () => {
    const a = await chat("5562900000001");
    await reply(a.id, "oi");
    await prisma.channelAccount.update({ where: { id: account.id }, data: { active: false } });
    const r = recorder();
    await processOutbox({ send: r.send });
    expect(r.sent).toHaveLength(0);
    expect(await prisma.outboundMessage.count({ where: { status: "QUEUED" } })).toBe(1);
  });
  it("cliente escreveu de novo antes do envio: a resposta velha do agente é descartada, a do humano não", async () => {
    const a = await chat("5562900000001");
    const old = await reply(a.id, "resposta velha");
    const human = await prisma.message.create({ data: { companyId: s.drywash.id, conversationId: a.id, role: "HUMAN", text: "do atendente" } });
    await deliver(a.id, "do atendente", null, { humanize: false, messageId: human.id });

    expect(await supersedeQueuedReplies(a.id)).toBe(1);
    expect((await prisma.message.findUniqueOrThrow({ where: { id: old.id } })).delivery).toBe("CANCELED");

    const r = recorder();
    await processOutbox({ send: r.send });
    expect(r.sent).toEqual(["5562900000001:do atendente"]);
  });

  it("não descarta o que já começou a sair (tentativa em andamento)", async () => {
    const a = await chat("5562900000001");
    await reply(a.id, "falhou uma vez");
    await processOutbox({ send: async () => { throw new Error("timeout"); } });
    expect(await supersedeQueuedReplies(a.id)).toBe(0);
    expect(await prisma.outboundMessage.count({ where: { status: "QUEUED" } })).toBe(1);
  });
});
