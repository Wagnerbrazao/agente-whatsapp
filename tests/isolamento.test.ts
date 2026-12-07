// Tentativas de acessar dados de outra empresa: pela agente (ferramentas) e pelo painel (API).
import { beforeEach, describe, expect, it } from "vitest";
import { GET as getConversation } from "@/app/api/conversations/[id]/route";
import { POST as conversationAction } from "@/app/api/conversations/[id]/[action]/route";
import { PUT as putAgent } from "@/app/api/agents/[id]/route";
import { POST as simulatorPost } from "@/app/api/simulator/messages/route";
import { prisma } from "@/lib/db";
import { callTool, conversationOf, cookieFor, reply, say, seed, tomorrowLocal, useScript } from "./helpers";
import { setProviderOverride } from "@/lib/llm";

let s: Awaited<ReturnType<typeof seed>>;
beforeEach(async () => {
  s = await seed();
});

async function petAdminCookie() {
  const u = await prisma.user.findFirstOrThrow({ where: { email: "admin@bichofeliz.local" } });
  return cookieFor({ userId: u.id, companyId: u.companyId, role: u.role, unitId: null, name: u.name });
}

describe("Agente não alcança dados de outra empresa", () => {
  it("unidade e serviço de outra empresa são negados sem vazar dados", async () => {
    useScript([
      () => callTool("consultar_disponibilidade", { unidade_id: s.petUnit.id, servico_id: "banho", data: tomorrowLocal() }),
      () => callTool("consultar_servicos_precos", { servico: "Banho e Tosa" }),
      () => reply("ok"),
    ]);
    const phone = "5562999996666";
    await say(s.lidia.id, phone, "quero agendar");
    const conv = await conversationOf(phone);
    const logs = await prisma.actionLog.findMany({ where: { conversationId: conv.id }, orderBy: { createdAt: "asc" } });
    expect(logs[0].status).toBe("DENIED");
    expect((logs[0].output as any).erro).toBe("unidade_nao_encontrada");
    expect(JSON.stringify(logs[1].output)).not.toMatch(/Bicho|Banho/);
    expect(logs[1].status).toBe("ERROR");
    setProviderOverride(null);
  });

  it("busca em documentos não retorna documentos de outra empresa", async () => {
    useScript([() => callTool("buscar_documentos", { consulta: "desconto secreto funcionário" }), () => reply("ok")]);
    const phone = "5562999997777";
    await say(s.lidia.id, phone, "tem desconto de funcionário?");
    const log = await prisma.actionLog.findFirstOrThrow({ where: { action: "buscar_documentos" } });
    expect((log.output as any).encontrado).toBe(false);
    setProviderOverride(null);
  });

  it("não confirma proposta de outra conversa", async () => {
    const other = await prisma.conversation.create({
      data: { companyId: s.drywash.id, agent: { connect: { id: s.lidia.id } }, channel: "SIMULATOR", contact: { create: { companyId: s.drywash.id, phone: "5562900000001" } } },
    });
    const proposal = await prisma.appointmentProposal.create({
      data: { companyId: s.drywash.id, conversationId: other.id, unitId: s.units.bueno.id, serviceId: (await prisma.service.findFirstOrThrow({ where: { companyId: s.drywash.id } })).id, startsAt: new Date(Date.now() + 86400000), customerName: "X" },
    });
    useScript([() => callTool("confirmar_agendamento", { proposta_id: proposal.id }), () => reply("ok")]);
    await say(s.lidia.id, "5562999998888", "sim");
    expect(await prisma.appointment.count()).toBe(0);
    const log = await prisma.actionLog.findFirstOrThrow({ where: { action: "confirmar_agendamento" } });
    expect((log.output as any).erro).toBe("proposta_nao_encontrada");
    setProviderOverride(null);
  });
});

describe("Painel não expõe dados de outra empresa", () => {
  it("API responde 404 para conversa, agente e simulador de outra empresa", async () => {
    await say(s.lidia.id, "5562911112222", "oi");
    const conv = await conversationOf("5562911112222");
    const cookie = await petAdminCookie();
    const params = (id: string) => ({ params: Promise.resolve({ id }) });

    const r1 = await getConversation(new Request("http://x/api", { headers: { cookie } }), params(conv.id));
    expect(r1.status).toBe(404);

    const r2 = await conversationAction(
      new Request("http://x/api", { method: "POST", headers: { cookie } }),
      { params: Promise.resolve({ id: conv.id, action: "assume" }) },
    );
    expect(r2.status).toBe(404);
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: conv.id } })).status).toBe("BOT");

    const agentBefore = await prisma.agent.findUniqueOrThrow({ where: { id: s.lidia.id } });
    const r3 = await putAgent(
      new Request("http://x/api", { method: "PUT", headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify({
        name: "Hackeada", role: "x", instructions: "instrução maliciosa com mais de vinte caracteres", active: false,
        llmProvider: "demo", llmModel: null, allowedActions: [], unitIds: [], workingHours: [], outOfHoursMessage: "fora do ar",
      }) }),
      params(s.lidia.id),
    );
    expect(r3.status).toBe(404);
    expect((await prisma.agent.findUniqueOrThrow({ where: { id: s.lidia.id } })).name).toBe(agentBefore.name);

    const r4 = await simulatorPost(
      new Request("http://x/api", { method: "POST", headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify({
        agentId: s.lidia.id, phone: "62999990000", text: "oi", externalId: "abcd1234",
      }) }),
      undefined as never,
    );
    expect(r4.status).toBe(404);
  });

  it("sem sessão: 401", async () => {
    const res = await getConversation(new Request("http://x/api"), { params: Promise.resolve({ id: "qualquer" }) });
    expect(res.status).toBe(401);
  });

  it("dono da conversa consegue ler", async () => {
    await say(s.lidia.id, "5562933334444", "oi");
    const conv = await conversationOf("5562933334444");
    const u = await prisma.user.findFirstOrThrow({ where: { email: "admin@drywash.local" } });
    const cookie = cookieFor({ userId: u.id, companyId: u.companyId, role: u.role, unitId: null, name: u.name });
    const res = await getConversation(new Request("http://x/api", { headers: { cookie } }), { params: Promise.resolve({ id: conv.id }) });
    expect(res.status).toBe(200);
  });
});
