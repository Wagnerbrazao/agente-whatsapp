// Roda o fluxo completo pelo mesmo serviço usado pelo simulador e pelo webhook,
// e imprime a conversa com as ações executadas.
// Uso: npm run demo            (usa LLM_PROVIDER do .env; sem chave -> demo)
//      npm run demo -- --demo  (força o provedor determinístico)

import { prisma } from "../src/lib/db";
import { setProviderOverride } from "../src/lib/llm";
import { DemoProvider } from "../src/lib/llm/demo";
import { receiveInbound } from "../src/lib/services/inbound";

if (process.argv.includes("--demo")) setProviderOverride(new DemoProvider());

const phone = `55629${String(Date.now()).slice(-8)}`;
const script = [
  "Oi! Quanto custa a lavagem completa?",
  "Prefiro o Setor Bueno",
  "Quais horários vocês têm amanhã?",
  "Pode ser às 10h",
  "Sim, pode confirmar",
];

async function main() {
  const agent = await prisma.agent.findFirstOrThrow({ where: { name: "Lídia" } });
  let conversationId = "";
  for (const [i, text] of script.entries()) {
    const res = await receiveInbound({
      provider: "simulator",
      externalId: `demo-${phone}-${i}`,
      companyId: agent.companyId,
      agentId: agent.id,
      channel: "SIMULATOR",
      phone,
      name: "Marina Souza",
      text,
    });
    if (res.status === "processed") conversationId = res.conversationId;
  }
  const messages = await prisma.message.findMany({ where: { conversationId }, orderBy: { createdAt: "asc" } });
  for (const m of messages) {
    if (m.role === "CUSTOMER") console.log(`\n👤 Cliente: ${m.text}`);
    else if (m.role === "AGENT") console.log(`🤖 Lídia: ${m.text}`);
    else if (m.role === "TOOL_CALL") {
      for (const c of (m.data as any).calls) console.log(`   ⚙️  ${c.name}(${JSON.stringify(c.args)})`);
    } else if (m.role === "TOOL_RESULT") {
      for (const r of (m.data as any).results) console.log(`   ↳ ${r.isError ? "ERRO " : ""}${r.content.slice(0, 160)}`);
    } else console.log(`   [${m.role}] ${m.text}`);
  }
  const appt = await prisma.appointment.findFirst({ where: { conversationId }, include: { unit: true, service: true } });
  console.log(`\nAgendamento no banco: ${appt ? `${appt.status} · ${appt.service.name} · ${appt.unit.name} · ${appt.startsAt.toISOString()} · ref ${appt.externalRef}` : "nenhum"}`);
}

main().finally(() => prisma.$disconnect());
