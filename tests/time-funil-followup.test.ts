// Time de agentes, funil com qualificação, follow-up automático e encaminhamento com resumo.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { setProviderOverride } from "@/lib/llm";
import { DemoProvider } from "@/lib/llm/demo";
import type { LlmRequest } from "@/lib/llm/types";
import { loadHistory } from "@/lib/agent/runtime";
import { OPT_OUT_REPLY, processDueFollowUps, quietUntil, triggerFollowUpNow } from "@/lib/services/followup";
import { assumeConversation, type HandoffSummary } from "@/lib/services/handoff";
import { moveLead } from "@/lib/services/pipeline";
import { setNow } from "@/lib/time";
import { receiveInbound } from "@/lib/services/inbound";
import { callTool, conversationOf, lastAgentText, messages, reply, say, seed, useScript } from "./helpers";

let s: Awaited<ReturnType<typeof seed>>;
beforeEach(async () => {
  s = await seed();
});
afterEach(() => {
  setNow(null);
  setProviderOverride(null);
});

const minutes = (n: number) => n * 60_000;
const lastAgentMsg = async (conversationId: string) =>
  prisma.message.findFirstOrThrow({ where: { conversationId, role: "AGENT" }, orderBy: { createdAt: "desc" } });
const leadOf = (conversationId: string) =>
  prisma.lead.findFirstOrThrow({ where: { conversationId }, include: { stage: true } });

describe("Time de agentes", () => {
  it("recepção qualifica e passa para vendas, que agenda na mesma conversa", async () => {
    const phone = "5562988110001";
    await say(s.bia.id, phone, "Quanto custa a lavagem simples no Setor Bueno?");
    const conv = await conversationOf(phone);
    expect((await lastAgentMsg(conv.id)).data).toMatchObject({ agentName: "Bia" });
    expect(await lastAgentText(conv.id)).toMatch(/R\$\s?45,00/);

    await say(s.bia.id, phone, "Tem horário amanhã?");
    const after = await prisma.conversation.findUniqueOrThrow({ where: { id: conv.id } });
    expect(after.agentId).toBe(s.lidia.id);
    const transfer = await prisma.message.findFirstOrThrow({ where: { conversationId: conv.id, role: "SYSTEM" } });
    expect(transfer.text).toMatch(/Bia passou a conversa para Lídia/);
    // Responde uma vez só, já como Lídia, com os horários
    const agentMsgs = (await messages(conv.id)).filter((m) => m.role === "AGENT");
    expect(agentMsgs).toHaveLength(2);
    expect(agentMsgs[1].data).toMatchObject({ agentName: "Lídia" });
    expect(agentMsgs[1].text).toMatch(/Horários livres na DryWash Setor Bueno/);

    // Mensagens seguintes (mesmo canal de entrada) continuam com a Lídia
    await say(s.bia.id, phone, "às 10h");
    await say(s.bia.id, phone, "sim");
    const appt = await prisma.appointment.findFirstOrThrow({ where: { conversationId: conv.id } });
    expect(appt.status).toBe("CONFIRMED");
    expect((await lastAgentMsg(conv.id)).data).toMatchObject({ agentName: "Lídia" });
    expect((await leadOf(conv.id)).stage.key).toBe("agendado");

    // A Lídia não vê as ferramentas da Bia, mas vê a nota da passagem
    const history = await loadHistory(conv.id, s.lidia.id);
    const lidiaCalls = history.flatMap((m) => (m.role === "assistant" ? (m.toolCalls ?? []) : []));
    const actionsByAgent = await prisma.actionLog.groupBy({ by: ["agentId"], where: { conversationId: conv.id }, _count: true });
    expect(actionsByAgent.length).toBe(2);
    const bias = history.filter((m) => m.role === "user" && m.text.includes("[nota interna]"));
    expect(bias).toHaveLength(1);
    const biaPairs = await prisma.message.count({ where: { conversationId: conv.id, role: "TOOL_CALL", data: { path: ["agentId"], equals: s.bia.id } } });
    const visibleCalls = lidiaCalls.length;
    const lidiaPairs = await prisma.message.count({ where: { conversationId: conv.id, role: "TOOL_CALL", data: { path: ["agentId"], equals: s.lidia.id } } });
    expect(biaPairs).toBeGreaterThan(0);
    expect(visibleCalls).toBe(lidiaPairs);
  });

  it("histórico só cresce no fim e o prompt de cada agente é estável entre turnos", async () => {
    const seen: Array<{ agent: string; system: string; messages: string }> = [];
    const demo = new DemoProvider();
    setProviderOverride({
      name: "gravador",
      async generate(req: LlmRequest) {
        seen.push({ agent: req.system.match(/Você é (\S+),/)![1], system: req.system, messages: JSON.stringify(req.messages) });
        return demo.generate(req);
      },
    });
    const phone = "5562988110002";
    await say(s.lidia.id, phone, "Quanto custa a lavagem completa?");
    await say(s.lidia.id, phone, "Prefiro o Setor Bueno");
    await say(s.lidia.id, phone, "Quais horários vocês têm amanhã?");
    await say(s.lidia.id, phone, "Pode ser às 10h");

    expect(new Set(seen.map((x) => x.system)).size).toBe(1);
    expect(seen[0].system).not.toMatch(/\d{4}-\d{2}-\d{2}/); // data/hora ficam na mensagem, não no sistema
    for (let i = 1; i < seen.length; i++) {
      const prev = JSON.parse(seen[i - 1].messages) as unknown[];
      const cur = JSON.parse(seen[i].messages) as unknown[];
      // tudo o que foi enviado antes continua idêntico (exceto a última mensagem do cliente, que pode ganhar continuação)
      expect(JSON.stringify(cur.slice(0, prev.length - 1))).toBe(JSON.stringify(prev.slice(0, prev.length - 1)));
    }
    const conv = await conversationOf(phone);
    const customer = await prisma.message.findFirstOrThrow({ where: { conversationId: conv.id, role: "CUSTOMER" } });
    expect((customer.data as any).ctx).toMatch(/hoje = \d{4}-\d{2}-\d{2}, amanhã = /);
  });

  it("não transfere para agente de outra empresa", async () => {
    const teo = await prisma.agent.findFirstOrThrow({ where: { companyId: s.pet.id } });
    useScript([() => callTool("transferir_para_agente", { agente: teo.id, motivo: "teste" }), () => reply("ok")]);
    const phone = "5562988110003";
    await say(s.bia.id, phone, "oi");
    const conv = await conversationOf(phone);
    expect(conv.agentId).toBe(s.bia.id);
    const log = await prisma.actionLog.findFirstOrThrow({ where: { action: "transferir_para_agente" } });
    expect(log.status).toBe("DENIED");
  });

  it("passagens em sequência têm limite e acabam em atendente", async () => {
    useScript([
      () => callTool("transferir_para_agente", { agente: "Lídia", motivo: "vendas" }),
      () => callTool("transferir_para_agente", { agente: "Bia", motivo: "volta" }),
      () => callTool("transferir_para_agente", { agente: "VENDAS", motivo: "de novo" }),
    ]);
    const phone = "5562988110004";
    await say(s.bia.id, phone, "oi");
    const conv = await conversationOf(phone);
    expect(conv.status).toBe("WAITING_HUMAN");
    expect(await lastAgentText(conv.id)).toMatch(/problema técnico/);
  });
});

describe("Funil e qualificação", () => {
  it("todo contato vira lead; qualificação e sinais sobem a pontuação e a etapa", async () => {
    const phone = "5562988120001";
    await say(s.bia.id, phone, "oi");
    const conv = await conversationOf(phone);
    let lead = await leadOf(conv.id);
    expect(lead.stage.key).toBe("novo");
    expect(lead.score).toBe(0);
    expect(lead.source).toBe("simulador");

    await say(s.bia.id, phone, "Meu carro é um civic");
    lead = await leadOf(conv.id);
    expect((lead.qualification as any).veiculo).toBe("civic");
    expect(lead.score).toBe(10);
    // pergunta a próxima questão da qualificação
    expect(await lastAgentText(conv.id)).toMatch(/rotina ou para algo específico/);

    await say(s.bia.id, phone, "Quanto custa a lavagem completa no Setor Bueno?");
    lead = await leadOf(conv.id);
    expect(lead.score).toBe(25);
    expect(lead.interest).toBe("Lavagem Completa");
    expect(lead.stage.key).toBe("novo");

    await say(s.bia.id, phone, "Tem horário amanhã?"); // Bia passa para a Lídia, que consulta a agenda
    lead = await leadOf(conv.id);
    expect(lead.stage.key).toBe("qualificado");
    expect(lead.score).toBe(45);

    await say(s.bia.id, phone, "às 10h");
    lead = await leadOf(conv.id);
    expect(lead.stage.key).toBe("proposta");
    expect(lead.valueCents).toBe(8000);
  });

  it("perda com motivo pelo agente e movimento manual no painel", async () => {
    useScript([() => callTool("marcar_perda", { motivo: "Achou caro" }), () => reply("Tudo bem!")]);
    const phone = "5562988120002";
    await say(s.lidia.id, phone, "Achei caro, vou deixar pra lá");
    const conv = await conversationOf(phone);
    let lead = await leadOf(conv.id);
    expect(lead.stage.key).toBe("perdido");
    expect(lead.lostReason).toBe("Achou caro");
    // perdido não recebe follow-up
    expect(await prisma.followUp.count({ where: { conversationId: conv.id, status: "SCHEDULED" } })).toBe(0);

    const qualificado = await prisma.pipelineStage.findFirstOrThrow({ where: { companyId: s.drywash.id, key: "qualificado" } });
    await moveLead(s.drywash.id, lead.id, qualificado.id);
    lead = await leadOf(conv.id);
    expect(lead.stage.key).toBe("qualificado");
    expect(lead.lostReason).toBeNull();

    // empresa errada não move
    const petStage = await prisma.pipelineStage.findFirstOrThrow({ where: { companyId: s.pet.id } });
    expect(await moveLead(s.pet.id, lead.id, petStage.id)).toBeNull();
  });
});

describe("Follow-up automático", () => {
  async function conversationWaiting(phone: string) {
    await say(s.lidia.id, phone, "Quanto custa a lavagem completa no Setor Bueno?");
    return conversationOf(phone);
  }

  it("agenda depois da resposta, cancela quando o cliente responde", async () => {
    const conv = await conversationWaiting("5562988130001");
    const fu = await prisma.followUp.findFirstOrThrow({ where: { conversationId: conv.id, status: "SCHEDULED" } });
    expect(fu.step).toBe(0);
    expect(fu.dueAt.getTime() - Date.now()).toBeGreaterThan(minutes(115));

    await say(s.lidia.id, "5562988130001", "E a lavagem simples?");
    expect(await prisma.followUp.count({ where: { conversationId: conv.id, status: "CANCELLED" } })).toBe(1);
    expect(await prisma.followUp.count({ where: { conversationId: conv.id, status: "SCHEDULED" } })).toBe(1);
  });

  it("régua completa: texto do agente de follow-up na janela de 24h, template fora dela, depois perdido", async () => {
    const conv = await conversationWaiting("5562988130002");
    const t0 = Date.now();

    setNow(new Date(t0 + minutes(121)));
    let run = await processDueFollowUps({ force: true });
    expect(run.sent).toBe(1);
    let msg = await lastAgentMsg(conv.id);
    expect(msg.data).toMatchObject({ kind: "followup", agentName: "Rafa" });
    expect(msg.text).toMatch(/Lavagem Completa/);
    expect(msg.delivery).toBe("SIMULATED");

    setNow(new Date(t0 + minutes(121 + 1261)));
    run = await processDueFollowUps({ force: true });
    expect(run.sent).toBe(1);
    expect((await prisma.followUp.findFirstOrThrow({ where: { conversationId: conv.id, step: 1 } })).kind).toBe("free");

    setNow(new Date(t0 + minutes(121 + 1261 + 2881)));
    run = await processDueFollowUps({ force: true });
    expect(run.sent).toBe(1);
    const third = await prisma.followUp.findFirstOrThrow({ where: { conversationId: conv.id, step: 2 } });
    expect(third.kind).toBe("template"); // passou de 24h desde a última mensagem do cliente
    expect(third.text).toMatch(/responda PARAR/i);

    setNow(new Date(t0 + minutes(121 + 1261 + 2881 + 1441)));
    run = await processDueFollowUps({ force: true });
    expect(run.closed).toBe(1);
    const lead = await leadOf(conv.id);
    expect(lead.stage.key).toBe("perdido");
    expect(lead.lostReason).toBe("Sem resposta ao follow-up");
    expect(await prisma.followUp.count({ where: { conversationId: conv.id, status: "SCHEDULED" } })).toBe(0);

    // rodar de novo não reenvia nada
    run = await processDueFollowUps({ force: true });
    expect(run.sent + run.closed).toBe(0);
  });

  it("respeita o horário de silêncio", async () => {
    expect(quietUntil(new Date("2026-12-07T01:30:00Z"), "21:00", "08:00", "America/Sao_Paulo")?.toISOString()).toBe(
      "2026-12-07T11:00:00.000Z",
    ); // 22h30 em SP → 08h00
    expect(quietUntil(new Date("2026-12-07T15:00:00Z"), "21:00", "08:00", "America/Sao_Paulo")).toBeNull();

    const conv = await conversationWaiting("5562988130003");
    const fu = await prisma.followUp.findFirstOrThrow({ where: { conversationId: conv.id, status: "SCHEDULED" } });
    // vence às 22h30 locais
    await prisma.followUp.update({ where: { id: fu.id }, data: { dueAt: new Date("2026-12-07T01:30:00Z") } });
    setNow(new Date("2026-12-07T01:31:00Z"));
    const run = await processDueFollowUps();
    expect(run.deferred).toBe(1);
    const after = await prisma.followUp.findUniqueOrThrow({ where: { id: fu.id } });
    expect(after.status).toBe("SCHEDULED");
    expect(after.dueAt.toISOString()).toBe("2026-12-07T11:00:00.000Z");
  });

  it("opt-out: confirma, não chama o modelo e não envia mais follow-up", async () => {
    const phone = "5562988130004";
    const conv = await conversationWaiting(phone);
    await say(s.lidia.id, phone, "PARAR");
    expect(await lastAgentText(conv.id)).toBe(OPT_OUT_REPLY);
    expect((await prisma.contact.findFirstOrThrow({ where: { phone } })).optedOutAt).not.toBeNull();
    expect(await prisma.followUp.count({ where: { conversationId: conv.id, status: "SCHEDULED" } })).toBe(0);
    // mesmo se alguém agendar, o worker pula
    await prisma.followUp.create({ data: { companyId: s.drywash.id, conversationId: conv.id, step: 0, dueAt: new Date() } });
    const run = await processDueFollowUps({ force: true });
    expect(run.skipped).toBe(1);
  });

  it("não segue com follow-up quando um humano assume ou quando o lead já agendou", async () => {
    const conv = await conversationWaiting("5562988130005");
    await assumeConversation({ companyId: s.drywash.id, conversationId: conv.id, userId: "u-teste" });
    expect(await prisma.followUp.count({ where: { conversationId: conv.id, status: "SCHEDULED" } })).toBe(0);

    const phone = "5562988130006";
    await say(s.lidia.id, phone, "Quanto custa a lavagem simples no Setor Bueno?");
    await say(s.lidia.id, phone, "Tem horário amanhã?");
    await say(s.lidia.id, phone, "às 11h");
    await say(s.lidia.id, phone, "sim");
    const conv2 = await conversationOf(phone);
    expect(await prisma.appointment.count({ where: { conversationId: conv2.id, status: "CONFIRMED" } })).toBe(1);
    expect(await prisma.followUp.count({ where: { conversationId: conv2.id, status: "SCHEDULED" } })).toBe(0);
  });

  it("botão 'disparar agora' antecipa o próximo passo só da empresa certa", async () => {
    const conv = await conversationWaiting("5562988130007");
    expect(await triggerFollowUpNow(s.pet.id, conv.id)).toBeNull();
    const run = await triggerFollowUpNow(s.drywash.id, conv.id);
    expect(run?.sent).toBe(1);
  });
});

describe("Encaminhamento com resumo", () => {
  it("resumo do agente + fatos do backend para o atendente", async () => {
    const phone = "5562988140001";
    await say(s.lidia.id, phone, "Quanto custa a lavagem completa no Setor Bueno?");
    await say(s.lidia.id, phone, "Quero falar com uma pessoa, riscaram meu carro");
    const conv = await conversationOf(phone);
    const handoff = await prisma.handoff.findFirstOrThrow({ where: { conversationId: conv.id } });
    const summary = handoff.summary as unknown as HandoffSummary;
    expect(summary.resumo).toMatch(/pediu atendimento humano/);
    expect(summary.proximo_passo).toBeTruthy();
    expect(summary.telefone).toBe(phone);
    expect(summary.unidade).toBe("DryWash Setor Bueno");
    expect(summary.interesse).toBe("Lavagem Completa");
    expect(summary.acoes).toContain("consultou preços");
    expect(summary.etapa).toBe("Novo contato");
    expect(summary.ultima_mensagem_cliente).toMatch(/riscaram/);
  });

  it("falha técnica: só os fatos do backend, sem texto do modelo", async () => {
    setProviderOverride({ name: "quebrado", generate: async () => { throw new Error("timeout"); } });
    const phone = "5562988140002";
    await say(s.lidia.id, phone, "oi");
    const conv = await conversationOf(phone);
    const handoff = await prisma.handoff.findFirstOrThrow({ where: { conversationId: conv.id } });
    const summary = handoff.summary as unknown as HandoffSummary;
    expect(summary.resumo).toBeNull();
    expect(summary.motivo).toBe("Falha técnica da agente");
    expect(summary.telefone).toBe(phone);
  });

  it("transferir_para_humano exige resumo e próximo passo", async () => {
    useScript([() => callTool("transferir_para_humano", { motivo: "cliente pediu" }), () => reply("ok")]);
    const phone = "5562988140003";
    await say(s.lidia.id, phone, "oi");
    const log = await prisma.actionLog.findFirstOrThrow({ where: { action: "transferir_para_humano" } });
    expect(log.status).toBe("ERROR");
    expect((log.output as any).erro).toBe("parametros_invalidos");
    expect(await prisma.handoff.count()).toBe(0);
  });
});

describe("Novas rotas do painel respeitam empresa e papel", () => {
  it("lead, régua, perguntas, agentes e cron", async () => {
    const { PATCH: patchLead } = await import("@/app/api/leads/[id]/route");
    const { PUT: putPolicy } = await import("@/app/api/followup-policy/route");
    const { POST: cron } = await import("@/app/api/cron/followups/route");
    const { POST: entry } = await import("@/app/api/agents/entry/route");
    const { cookieFor } = await import("./helpers");

    await say(s.bia.id, "5562988150001", "oi");
    const lead = await prisma.lead.findFirstOrThrow({ where: { companyId: s.drywash.id } });
    const petAdmin = await prisma.user.findFirstOrThrow({ where: { email: "admin@bichofeliz.local" } });
    const attendant = await prisma.user.findFirstOrThrow({ where: { email: "atendente@drywash.local" } });
    const pet = cookieFor({ userId: petAdmin.id, companyId: petAdmin.companyId, role: petAdmin.role, unitId: null, name: "x" });
    const att = cookieFor({ userId: attendant.id, companyId: attendant.companyId, role: attendant.role, unitId: null, name: "x" });
    const petStage = await prisma.pipelineStage.findFirstOrThrow({ where: { companyId: s.pet.id } });
    const req = (cookie: string, body: unknown, method = "POST") =>
      new Request("http://x/api", { method, headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify(body) });

    const r1 = await patchLead(req(pet, { stageId: petStage.id }, "PATCH"), { params: Promise.resolve({ id: lead.id }) });
    expect(r1.status).toBe(404);
    const policy = { enabled: false, agentId: null, closeAfterMinutes: 60, quietStart: "21:00", quietEnd: "08:00", steps: [] };
    expect((await putPolicy(req(att, policy, "PUT"), undefined as never)).status).toBe(403);
    // admin de outra empresa não aponta a régua para agente da DryWash
    expect((await putPolicy(req(pet, { ...policy, agentId: s.rafa.id }, "PUT"), undefined as never)).status).toBe(404);
    expect((await entry(req(pet, { agentId: s.lidia.id }), undefined as never)).status).toBe(404);
    expect((await cron(new Request("http://x/api/cron/followups", { method: "POST" }))).status).toBe(401);
    expect((await prisma.followUpPolicy.findUniqueOrThrow({ where: { companyId: s.drywash.id } })).enabled).toBe(true);
  });
});

import { toWhatsAppFormat } from "../src/lib/channels/evolution";
import { sendHumanized, splitIntoBubbles, typingMs } from "../src/lib/channels/humanize";
describe("WhatsApp (Evolution)", () => {
  it("converte markdown do modelo para a formatação do WhatsApp", () => {
    expect(toWhatsAppFormat("**Serviço:** Lavagem\n## Resumo")).toBe("*Serviço:* Lavagem\n*Resumo*");
  });
  it("digitando proporcional ao tamanho, entre 1,5 s e 9 s", () => {
    expect(typingMs("oi", () => 0.5)).toBe(1500);
    expect(typingMs("x".repeat(100), () => 0.5)).toBe(5500);
    expect(typingMs("x".repeat(1000), () => 0.5)).toBe(9000);
  });
  it("quebra textão em balões curtos, mantém listas juntas e limita a 4 balões", () => {
    const long = `Oi, tudo bem? Sou a Bia da DryWash.

A lavagem completa inclui limpeza externa a seco, aspiração interna, painel e vidros. Ela leva cerca de 90 minutos e deixa o carro pronto para o dia a dia. Usamos produtos biodegradáveis e não gastamos água corrente. O resultado dura bastante se você mantiver o carro na garagem.

Preços:
- Asa Sul: R$ 85
- Setor Bueno: R$ 80

Qual unidade fica melhor para você?`;
    const b = splitIntoBubbles(long);
    expect(b.length).toBeGreaterThan(2);
    expect(b.length).toBeLessThanOrEqual(4);
    expect(b.every((x) => x.length <= 400)).toBe(true);
    expect(b.some((x) => x.includes("- Asa Sul") && x.includes("- Setor Bueno"))).toBe(true);
    expect(b.join(" ").replace(/\s+/g, " ")).toContain("Qual unidade fica melhor para você?");
  });
  it("envia em ordem: lida → digitando → balão → pausa → digitando → balão", async () => {
    process.env.HUMANIZE = "true";
    process.env.HUMANIZE_READ_MIN_MS = process.env.HUMANIZE_READ_MAX_MS = "0";
    process.env.HUMANIZE_GAP_MIN_MS = process.env.HUMANIZE_GAP_MAX_MS = "0";
    process.env.HUMANIZE_TYPING_MIN_MS = process.env.HUMANIZE_TYPING_MAX_MS = "1";
    const log: string[] = [];
    await sendHumanized(`Primeiro parágrafo com algum texto aqui dentro.

Segundo parágrafo, também com texto suficiente.`, {
      markSeen: async () => void log.push("lida"),
      setTyping: async (on) => void log.push(on ? "digitando" : "parou"),
      send: async (t) => void log.push(`envia:${t.slice(0, 7)}`),
    });
    expect(log).toEqual(["lida", "digitando", "parou", "envia:Primeir", "digitando", "parou", "envia:Segundo"]);
    for (const k of ["HUMANIZE_READ_MIN_MS", "HUMANIZE_READ_MAX_MS", "HUMANIZE_GAP_MIN_MS", "HUMANIZE_GAP_MAX_MS", "HUMANIZE_TYPING_MIN_MS", "HUMANIZE_TYPING_MAX_MS"]) delete process.env[k];
    process.env.HUMANIZE = "false";
  });
});

import { parseWahaMessage } from "../src/lib/channels/waha";
describe("WhatsApp (WAHA)", () => {
  const base = { event: "message", session: "default" };
  it("lê mensagem de cliente com nome e id do chat (LID)", () => {
    const m = parseWahaMessage({ ...base, payload: { id: "false_1@lid_A", from: "1234@lid", fromMe: false, body: " oi ", _data: { notifyName: "Ana" } } });
    expect(m).toMatchObject({ externalId: "false_1@lid_A", chatId: "1234@lid", name: "Ana", text: "oi" });
  });
  it("ignora mensagens próprias, de grupo, de status e outros eventos", () => {
    expect(parseWahaMessage({ ...base, payload: { id: "1", from: "1@c.us", fromMe: true, body: "x" } })).toBeNull();
    expect(parseWahaMessage({ ...base, payload: { id: "1", from: "1@g.us", body: "x" } })).toBeNull();
    expect(parseWahaMessage({ ...base, payload: { id: "1", from: "status@broadcast", body: "x" } })).toBeNull();
    expect(parseWahaMessage({ event: "message.ack", session: "default", payload: { id: "1", from: "1@c.us", body: "x" } })).toBeNull();
  });
  it("mídia sem texto vira aviso para a agente", () => {
    const m = parseWahaMessage({ ...base, payload: { id: "1", from: "5562999990000@c.us", hasMedia: true, type: "image" } });
    expect(m?.text).toContain("image recebido");
  });
});

describe("Proteção contra robôs (WhatsApp)", () => {
  it("ignora a IA da Meta pelo nome e pelo tipo de mensagem", () => {
    const base = { event: "message", session: "default" };
    expect(parseWahaMessage({ ...base, payload: { id: "1", from: "1653@lid", body: "Olá! Sou o Meta Business Agent", _data: { notifyName: "Meta Business Agent" } } })).toBeNull();
    expect(parseWahaMessage({ ...base, payload: { id: "2", from: "1653@lid", body: "", type: "rich_response", _data: { notifyName: "x" } } })).toBeNull();
    expect(parseWahaMessage({ ...base, payload: { id: "3", from: "9016@lid", body: "Oi", _data: { notifyName: "Wagner" } } })).not.toBeNull();
  });

  it("pausa o agente e chama humano quando parece um loop robô↔robô", async () => {
    const phone = "5562988887777";
    let last;
    for (let i = 0; i < 12; i++) {
      last = await receiveInbound({
        provider: "evolution", externalId: `loop-${i}`, companyId: s.drywash.id, agentId: s.bia.id,
        channel: "WHATSAPP", phone, name: "Robô", text: `mensagem automática ${i}`,
      });
    }
    const conv = await prisma.conversation.findFirstOrThrow({ where: { contact: { phone } } });
    const replies = await prisma.message.count({ where: { conversationId: conv.id, role: "AGENT" } });
    expect(replies).toBeLessThanOrEqual(10);
    expect(conv.status).not.toBe("BOT");
    expect(last && "turn" in last ? last.turn.outcome : null).toBe("paused");
  });
});
