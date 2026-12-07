// Validação contra o servidor rodando (npm run dev), pela mesma API do simulador do painel.
// Uso: npm run validar   (BASE_URL opcional, padrão http://localhost:3100)

const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const run = Date.now().toString(36);

async function login(email: string, password: string): Promise<string> {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`login falhou para ${email}`);
  return res.headers.get("set-cookie")!.split(";")[0];
}

async function call(cookie: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "Content-Type": "application/json", cookie },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: res.status === 204 ? null : await res.json().catch(() => null) };
}

let step = 0;
async function say(cookie: string, agentId: string, phone: string, text: string, externalId?: string) {
  const id = externalId ?? `${run}-${++step}`;
  const r = await call(cookie, "POST", "/api/simulator/messages", { agentId, phone, name: "Marina Souza", text, externalId: id });
  console.log(`👤 ${text}`);
  if (r.data?.status === "duplicate") console.log("   (duplicada: ignorada, sem nova resposta)");
  else if (r.data?.turn?.reply) console.log(`🤖 ${r.data.turn.reply.replace(/\n/g, "\n   ")}`);
  else console.log(`   [${r.data?.turn?.outcome ?? JSON.stringify(r.data)}]`);
  console.log();
  return { ...r.data, externalId: id };
}

function title(t: string) {
  console.log(`\n=== ${t} ===\n`);
}

async function main() {
  const admin = await login("admin@drywash.local", "drywash123");
  // Simulador começa pelo agente de entrada do WhatsApp (Bia, recepção), como uma mensagem real
  const simHtml = await (await fetch(`${BASE}/simulador`, { headers: { cookie: admin } })).text();
  const agentId = simHtml.match(/\\?"entryId\\?":\\?"([a-z0-9]+)/)?.[1];
  if (!agentId) throw new Error("agente de entrada não encontrado");
  const who = async (conversationId: string) => {
    const d = await call(admin, "GET", `/api/conversations/${conversationId}`);
    return d.data.conv.agent.name as string;
  };

  const phone = (n: number) => `6299${String(Date.now() + n).slice(-7)}`;

  title("1. Fluxo completo: preço → unidade → horários → confirmação");
  const p1 = phone(1);
  await say(admin, agentId, p1, "Oi! Quanto custa a lavagem completa?");
  await say(admin, agentId, p1, "Prefiro o Setor Bueno");
  await say(admin, agentId, p1, "Quais horários vocês têm amanhã?");
  await say(admin, agentId, p1, "Pode ser às 10h");
  const last = await say(admin, agentId, p1, "Sim, pode confirmar");
  const conv1 = last.conversationId as string;
  console.log(`   conversa agora com: ${await who(conv1)} (entrou pela recepção)`);

  title("2. Mensagem duplicada (mesmo id da confirmação)");
  await say(admin, agentId, p1, "Sim, pode confirmar", last.externalId);
  const d1 = await call(admin, "GET", `/api/conversations/${conv1}`);
  console.log(`   agendamentos nesta conversa: ${d1.data.appointments.length} → ${d1.data.appointments.map((a: any) => `${a.status} ${a.externalRef}`).join(", ")}`);

  title("3. Preço indisponível");
  const p3 = await say(admin, agentId, phone(3), "Quanto custa o polimento no Setor Bueno?");

  title("4. Agenda fora do ar");
  const p4 = phone(4);
  await say(admin, agentId, p4, "Quanto custa a lavagem simples no Setor Bueno?");
  await say(admin, agentId, p4, "Tem horário amanhã?");
  const prep = await say(admin, agentId, p4, "às 11h");
  const det = await call(admin, "GET", `/api/conversations/${prep.conversationId}`);
  const buenoId = det.data.conv.unitId as string;
  await call(admin, "PATCH", `/api/units/${buenoId}`, { agendaMode: "OFFLINE" });
  console.log("   (admin colocou a agenda do Setor Bueno como FORA DO AR)\n");
  await say(admin, agentId, p4, "sim");
  await call(admin, "PATCH", `/api/units/${buenoId}`, { agendaMode: "ONLINE" });
  console.log("   (agenda do Setor Bueno voltou para ONLINE)");

  title("5. Unidade sem integração → solicitação pendente");
  const p5 = phone(5);
  await say(admin, agentId, p5, "Quanto custa a lavagem simples na Asa Sul?");
  await say(admin, agentId, p5, "Quero agendar para amanhã");
  await say(admin, agentId, p5, "às 10h");
  await say(admin, agentId, p5, "sim");

  title("6. Transferência para humano e pausa da agente");
  const p6 = phone(6);
  const h = await say(admin, agentId, p6, "Quero falar com uma pessoa, riscaram meu carro");
  const d6 = await call(admin, "GET", `/api/conversations/${h.conversationId}`);
  const sum = d6.data.handoffs[0]?.summary;
  console.log(`   resumo para o atendente: ${sum?.resumo}`);
  console.log(`   próximo passo: ${sum?.proximo_passo}`);
  console.log(`   fatos: etapa ${sum?.etapa}, ${sum?.pontuacao} pts, ações: ${sum?.acoes?.join(", ") || "-"}\n`);
  await say(admin, agentId, p6, "Alô? Tem alguém aí?");
  await call(admin, "POST", `/api/conversations/${h.conversationId}/reply`, { text: "Oi, aqui é do atendimento. Vou abrir a ocorrência da avaria." });
  console.log("🧑 Atendente: Oi, aqui é do atendimento. Vou abrir a ocorrência da avaria.\n");
  await say(admin, agentId, p6, "Obrigado!");
  await call(admin, "POST", `/api/conversations/${h.conversationId}/return`);
  console.log("   (atendente devolveu a conversa para a agente)\n");
  await say(admin, agentId, p6, "Quanto custa a lavagem simples no Setor Bueno?");

  title("7. Time + qualificação + funil");
  const p7 = phone(7);
  await say(admin, agentId, p7, "Oi!");
  await say(admin, agentId, p7, "Meu carro é um Civic");
  await say(admin, agentId, p7, "Quanto custa a lavagem completa no Setor Bueno?");
  const t7 = await say(admin, agentId, p7, "Tem horário amanhã?");
  await say(admin, agentId, p7, "Pode ser às 10h");
  console.log(`   conversa com: ${await who(t7.conversationId)}`);
  const d7 = await call(admin, "GET", `/api/conversations/${t7.conversationId}`);
  console.log(`   lead: ${d7.data.lead.stage.name} · ${d7.data.lead.score} pts · qualificação ${JSON.stringify(d7.data.lead.qualification)}`);

  title("8. Follow-up: cliente parou de responder (cenário 3)");
  const fu = await call(admin, "POST", `/api/conversations/${p3.conversationId}/followup`);
  console.log(`   régua: ${JSON.stringify(fu.data)}`);
  const d8 = await call(admin, "GET", `/api/conversations/${p3.conversationId}`);
  const lastMsg = d8.data.conv.messages.filter((m: any) => m.role === "AGENT").at(-1);
  console.log(`🤖 [${lastMsg.data?.agentName} · ${lastMsg.data?.kind ?? "resposta"}] ${lastMsg.text}`);

  title("9. Opt-out");
  const p9 = phone(9);
  await say(admin, agentId, p9, "Quanto custa a lavagem simples no Setor Bueno?");
  const o9 = await say(admin, agentId, p9, "PARAR");
  const f9 = await call(admin, "POST", `/api/conversations/${o9.conversationId}/followup`);
  console.log(`   disparar follow-up depois do PARAR: ${f9.status} ${JSON.stringify(f9.data)}`);

  title("10. Outra empresa tentando acessar dados da DryWash");
  const pet = await login("admin@bichofeliz.local", "bicho123");
  const r1 = await call(pet, "GET", `/api/conversations/${conv1}`);
  const r2 = await call(pet, "POST", `/api/conversations/${conv1}/assume`);
  const r3 = await call(pet, "POST", "/api/simulator/messages", { agentId, phone: "62999990000", text: "oi", externalId: `${run}-x` });
  const r4 = await call(pet, "PATCH", `/api/units/${buenoId}`, { agendaMode: "OFFLINE" });
  console.log(`   ler conversa: ${r1.status} · assumir conversa: ${r2.status} · usar a agente: ${r3.status} · mudar agenda da unidade: ${r4.status}`);
  const r5 = await fetch(`${BASE}/api/conversations/${conv1}`);
  console.log(`   sem login: ${r5.status}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
