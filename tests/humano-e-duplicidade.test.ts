import { beforeEach, describe, expect, it } from "vitest";
import { POST as evolutionWebhook } from "@/app/api/webhooks/evolution/route";
import { POST as metaWebhook } from "@/app/api/webhooks/meta/route";
import { createHmac } from "node:crypto";
import { prisma } from "@/lib/db";
import { assumeConversation, returnToAgent } from "@/lib/services/handoff";
import { replyAsHuman } from "@/lib/services/panel";
import { callTool, conversationOf, lastAgentText, messages, reply, say, seed, tomorrowLocal, useScript } from "./helpers";
import { setProviderOverride } from "@/lib/llm";

let lidiaId: string;
let companyId: string;
let units: Record<string, { id: string }>;

beforeEach(async () => {
  const s = await seed();
  lidiaId = s.lidia.id;
  companyId = s.drywash.id;
  units = s.units;
});

function evolutionPayload(id: string, text: string, phone = "5562988887777") {
  return {
    event: "messages.upsert",
    instance: "drywash-teste",
    data: {
      key: { id, remoteJid: `${phone}@s.whatsapp.net`, fromMe: false },
      pushName: "Carlos",
      message: { conversation: text },
      messageType: "conversation",
    },
  };
}

function post(url: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
}

describe("Webhook WhatsApp (Evolution)", () => {
  const url = "http://localhost/api/webhooks/evolution?token=token-webhook-teste";

  it("rejeita origem sem token válido", async () => {
    const res = await evolutionWebhook(post("http://localhost/api/webhooks/evolution?token=errado", evolutionPayload("X1", "oi")));
    expect(res.status).toBe(401);
    expect(await prisma.inboundEvent.count()).toBe(0);
  });

  it("rejeita instância desconhecida", async () => {
    const res = await evolutionWebhook(post(url, { ...evolutionPayload("X2", "oi"), instance: "outra" }));
    expect(res.status).toBe(404);
  });

  it("mensagem duplicada (reenvio do webhook) não duplica resposta, lead nem agendamento", async () => {
    const payload = evolutionPayload("ABC123", "Quanto custa a lavagem simples no Setor Bueno?");
    const r1 = await evolutionWebhook(post(url, payload));
    const r2 = await evolutionWebhook(post(url, payload));
    const r3 = await evolutionWebhook(post(url, payload));
    expect([r1.status, r2.status, r3.status]).toEqual([200, 200, 200]);

    const conv = await conversationOf("5562988887777");
    const msgs = await messages(conv.id);
    expect(msgs.filter((m) => m.role === "CUSTOMER")).toHaveLength(1);
    expect(msgs.filter((m) => m.role === "AGENT")).toHaveLength(1);
    expect(await prisma.inboundEvent.count()).toBe(1);
    expect(conv.channel).toBe("WHATSAPP");
    // Envio real falhou (Evolution não está no ar no teste) e ficou registrado como erro
    expect(msgs.find((m) => m.role === "AGENT")!.delivery).toBe("FAILED");
    expect(await prisma.eventLog.count({ where: { source: "channel", level: "error" } })).toBe(1);
  });

  it("reenvio da confirmação não cria segundo agendamento", async () => {
    const phone = "5562988880000";
    const send = (id: string, text: string) => evolutionWebhook(post(url, evolutionPayload(id, text, phone)));
    await send("M1", "Quanto custa a lavagem simples no Setor Bueno?");
    await send("M2", "Tem horário amanhã?");
    await send("M3", "às 9h");
    await send("M4", "sim");
    await send("M4", "sim"); // reenvio
    expect(await prisma.appointment.count()).toBe(1);
    expect(await prisma.lead.count()).toBe(1);
  });

  it("ignora mensagens enviadas pelo próprio número e de grupos", async () => {
    const own = evolutionPayload("OWN", "oi");
    own.data.key.fromMe = true;
    const group = evolutionPayload("GRP", "oi");
    group.data.key.remoteJid = "123456@g.us";
    await evolutionWebhook(post(url, own));
    await evolutionWebhook(post(url, group));
    expect(await prisma.inboundEvent.count()).toBe(0);
  });
});

describe("Webhook WhatsApp Cloud API (Meta)", () => {
  const body = {
    entry: [{ changes: [{ value: {
      metadata: { phone_number_id: "1234567890" },
      contacts: [{ wa_id: "5562977776666", profile: { name: "Ana" } }],
      messages: [{ id: "wamid.1", from: "5562977776666", type: "text", text: { body: "Oi" } }],
    } }] }],
  };
  it("exige assinatura X-Hub-Signature-256 válida", async () => {
    const raw = JSON.stringify(body);
    const bad = await metaWebhook(new Request("http://localhost/api/webhooks/meta", { method: "POST", body: raw, headers: { "x-hub-signature-256": "sha256=00" } }));
    expect(bad.status).toBe(401);
    const sig = "sha256=" + createHmac("sha256", "segredo-meta-teste").update(raw).digest("hex");
    const ok = await metaWebhook(new Request("http://localhost/api/webhooks/meta", { method: "POST", body: raw, headers: { "x-hub-signature-256": sig } }));
    expect(ok.status).toBe(200);
    expect(await prisma.message.count({ where: { role: "CUSTOMER" } })).toBe(1);
  });
});

describe("Transferência para humano", () => {
  it("pausa a agente até o atendente devolver", async () => {
    const phone = "5562999991111";
    await say(lidiaId, phone, "Quero falar com uma pessoa, riscaram meu carro");
    const conv = await conversationOf(phone);
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: conv.id } })).status).toBe("WAITING_HUMAN");
    expect(await prisma.handoff.count({ where: { conversationId: conv.id, status: "OPEN" } })).toBe(1);
    expect(await lastAgentText(conv.id)).toMatch(/atendente/);

    // Cliente escreve de novo: agente não responde
    const before = (await messages(conv.id)).filter((m) => m.role === "AGENT").length;
    const r = await say(lidiaId, phone, "Alô?");
    expect(r.status === "processed" && r.turn.outcome).toBe("paused");
    expect((await messages(conv.id)).filter((m) => m.role === "AGENT").length).toBe(before);

    // Atendente assume e responde
    const user = await prisma.user.findFirstOrThrow({ where: { email: "atendente@drywash.local" } });
    const session = { userId: user.id, companyId, role: user.role, unitId: null, name: user.name, exp: 0 };
    await assumeConversation({ companyId, conversationId: conv.id, userId: user.id });
    await replyAsHuman(session, conv.id, "Oi, sou a Paula. Vou te ajudar com a avaria.");
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: conv.id } })).status).toBe("HUMAN");
    await say(lidiaId, phone, "Obrigado Paula");
    expect((await messages(conv.id)).filter((m) => m.role === "AGENT").length).toBe(before);

    // Devolve: agente volta a responder
    await returnToAgent({ companyId, conversationId: conv.id });
    await say(lidiaId, phone, "Quanto custa a lavagem simples no Setor Bueno?");
    expect(await lastAgentText(conv.id)).toMatch(/R\$\s?45,00/);
    expect(await prisma.handoff.count({ where: { conversationId: conv.id, status: "RESOLVED" } })).toBe(1);
  });

  it("descarta a resposta se um humano assumiu durante o turno", async () => {
    const phone = "5562999992222";
    let convId = "";
    useScript([
      () => callTool("listar_unidades", {}),
      async () => {
        // humano assume enquanto o modelo "pensa"
        await assumeConversation({ companyId, conversationId: convId, userId: "u-teste" });
        return reply("texto que não deve sair");
      },
    ]);
    const conv = await prisma.conversation.create({
      data: {
        companyId, agent: { connect: { id: lidiaId } }, channel: "SIMULATOR",
        contact: { create: { companyId, phone } },
      },
    });
    convId = conv.id;
    await say(lidiaId, phone, "Onde ficam as unidades?");
    expect(await lastAgentText(conv.id)).toBe("");
    setProviderOverride(null);
  });
});

describe("Confirmação aplicada pelo backend", () => {
  it("rejeita confirmar no mesmo turno da proposta (sem resposta do cliente)", async () => {
    const date = tomorrowLocal();
    let proposalId = "";
    useScript([
      () => callTool("preparar_agendamento", { unidade_id: units.bueno.id, servico_id: "lavagem-simples", inicio: `${date}T10:00`, nome_cliente: "Rui" }),
      (req) => {
        const last = req.messages.at(-1) as any;
        proposalId = JSON.parse(last.results[0].content).proposta_id;
        return callTool("confirmar_agendamento", { proposta_id: proposalId });
      },
      () => reply("ok"),
    ]);
    const phone = "5562999993333";
    await say(lidiaId, phone, "Quero lavar amanhã às 10h no Bueno");
    expect(await prisma.appointment.count()).toBe(0);
    const log = await prisma.actionLog.findFirstOrThrow({ where: { action: "confirmar_agendamento" } });
    expect((log.output as any).erro).toBe("aguardando_confirmacao_do_cliente");
  });

  it("bloqueia ação não habilitada para a agente", async () => {
    await prisma.agent.update({ where: { id: lidiaId }, data: { allowedActions: ["consultar_precos"] } });
    useScript([() => callTool("transferir_para_humano", { motivo: "teste" }), () => reply("ok")]);
    const phone = "5562999994444";
    await say(lidiaId, phone, "oi");
    const log = await prisma.actionLog.findFirstOrThrow({ where: { action: "transferir_para_humano" } });
    expect(log.status).toBe("DENIED");
    expect(await prisma.handoff.count()).toBe(0);
  });

  it("falha do modelo vira mensagem segura, encaminhamento e erro registrado", async () => {
    setProviderOverride({ name: "quebrado", generate: async () => { throw new Error("timeout do provedor"); } });
    const phone = "5562999995555";
    await say(lidiaId, phone, "oi");
    const conv = await conversationOf(phone);
    expect(await lastAgentText(conv.id)).toMatch(/problema técnico/);
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: conv.id } })).status).toBe("WAITING_HUMAN");
    expect(await prisma.eventLog.count({ where: { level: "error", source: "llm:quebrado" } })).toBe(1);
    setProviderOverride(null);
  });
});
