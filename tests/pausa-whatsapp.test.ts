import { afterEach, describe, expect, it } from "vitest";
import { receiveInbound } from "@/lib/services/inbound";
import { processOutbox } from "@/lib/services/outbox";

describe("WHATSAPP_PAUSED", () => {
  afterEach(() => {
    delete process.env.WHATSAPP_PAUSED;
  });

  it("ignora mensagem do WhatsApp sem chamar a IA e não envia nada da fila", async () => {
    process.env.WHATSAPP_PAUSED = "true";
    const res = await receiveInbound({
      channel: "WHATSAPP",
      provider: "WAHA",
      externalId: "pausa-teste-1",
      from: "5500900000001",
      text: "oi",
    } as never);
    expect(res).toEqual({ status: "paused" });
    let called = false;
    const run = await processOutbox({ send: async () => { called = true; return { externalId: "x" }; } } as never);
    expect(called).toBe(false);
    expect(run.sent).toBe(0);
  });
});
