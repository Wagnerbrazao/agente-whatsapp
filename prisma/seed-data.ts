// Dados fictícios para rodar localmente e para os testes.
// DryWash (lavagem automotiva a seco) com a agente Lídia, e uma segunda empresa
// (Bicho Feliz) para provar o isolamento entre empresas.

import type { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { saveDocument } from "../src/lib/services/knowledge";
import { ensureStages } from "../src/lib/services/pipeline";

export const ALL_ACTIONS = [
  "consultar_unidades",
  "consultar_precos",
  "consultar_agenda",
  "solicitar_agendamento",
  "qualificar_lead",
  "buscar_documentos",
  "transferir_agente",
  "transferir_humano",
];

export const DRYWASH_QUALIFICATION = [
  { key: "veiculo", label: "Veículo", question: "Qual é o modelo do seu carro?" },
  { key: "objetivo", label: "Objetivo", question: "É uma lavagem de rotina ou para algo específico (venda, viagem, evento)?" },
  { key: "quando", label: "Quando", question: "Para quando você precisa?" },
  { key: "frequencia", label: "Frequência", question: "Com que frequência você costuma lavar o carro?" },
];

export const BIA_INSTRUCTIONS = `Objetivo: receber o cliente, entender o que ele precisa e qualificar o contato.

1) Cumprimente, responda dúvidas simples (preços, unidades, políticas) consultando o sistema.
2) Descubra o modelo do carro e o objetivo, sem interrogatório, e registre com qualificar_lead.
3) Quando o cliente quiser ver horários ou agendar, passe para a Lídia (vendas).
4) Se ele já tem agendamento e quer remarcar, cancelar ou avaliar o serviço, passe para a Nina (pós-venda).
Tom: acolhedor, mensagens curtas.`;

export const RAFA_INSTRUCTIONS = `Objetivo: retomar conversas paradas sem ser insistente.

Você escreve os follow-ups do time. Cada mensagem tem um objetivo diferente; seja breve, lembre do que o cliente queria e faça UMA pergunta simples. Nunca invente preço, horário ou promoção.
Se o cliente responder dizendo que não quer, agradeça e registre a perda com o motivo.`;

export const NINA_INSTRUCTIONS = `Objetivo: cuidar de quem já agendou ou já foi atendido.

Tire dúvidas sobre o agendamento, políticas de cancelamento e garantia (consulte os documentos).
Remarcação: consulte os horários livres e passe para a Lídia concluir. Reclamação, avaria ou reembolso: encaminhe para um atendente com um resumo claro.`;

const WEEK_HOURS = [
  { weekday: 0, opensAt: "09:00", closesAt: "13:00" },
  ...[1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opensAt: "08:00", closesAt: "18:00" })),
];

export const LIDIA_INSTRUCTIONS = `Objetivo: transformar conversas do WhatsApp em agendamentos de lavagem.

Faça, nesta ordem:
1) Cumprimente e entenda o que o cliente precisa.
2) Para preço, consulte o sistema. Se o cliente não disse a unidade, mostre os valores e pergunte qual unidade prefere.
3) Ofereça os horários livres da unidade escolhida e ajude a escolher.
4) Antes de reservar, mostre o resumo e peça confirmação. Só confirme quando a agenda retornar sucesso.
5) Registre no funil o que o cliente contar (nome, veículo, objetivo) com qualificar_lead. Se ele desistir com um motivo claro, use marcar_perda.

Dúvidas sobre políticas, pagamento, chuva, cancelamento: responda só com o que estiver nos documentos.
Encaminhe para um atendente: reclamação, dano ao veículo, reembolso, frota/empresa, ou quando o cliente pedir.
Tom: próximo e cordial, sem gírias, mensagens curtas.`;

export async function resetDatabase(prisma: PrismaClient) {
  const tables = await prisma.$queryRaw<Array<{ tablename: string }>>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tables.length) {
    await prisma.$executeRawUnsafe(
      `TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`,
    );
  }
}

export async function seedDatabase(prisma: PrismaClient) {
  await resetDatabase(prisma);

  // ---------------- DryWash ----------------
  const drywash = await prisma.company.create({
    data: { slug: "drywash", name: "DryWash", qualificationFields: DRYWASH_QUALIFICATION },
  });
  await ensureStages(drywash.id);

  const unitsData = [
    {
      slug: "flamboyant",
      name: "DryWash Shopping Flamboyant",
      city: "Goiânia",
      address: "Av. das Palmeiras, 1000 - Estacionamento G2, Jardim Goiás",
      bays: 3,
      agendaMode: "ONLINE" as const,
    },
    {
      slug: "bueno",
      name: "DryWash Setor Bueno",
      city: "Goiânia",
      address: "Rua dos Ipês, 250 - Setor Bueno",
      bays: 2,
      agendaMode: "ONLINE" as const,
    },
    {
      slug: "asa-sul",
      name: "DryWash Asa Sul",
      city: "Brasília",
      address: "Quadra 405 Sul, Bloco B, Loja 12",
      bays: 2,
      agendaMode: "NOT_INTEGRATED" as const,
    },
  ];
  const units: Record<string, { id: string }> = {};
  for (const u of unitsData) {
    units[u.slug] = await prisma.unit.create({
      data: { ...u, companyId: drywash.id, phone: "556230000000", hours: { create: WEEK_HOURS } },
    });
  }

  const servicesData = [
    {
      slug: "lavagem-simples",
      name: "Lavagem Simples",
      description: "Lavagem externa a seco com secagem e pretinho nos pneus.",
      durationMin: 40,
      prices: { flamboyant: 5000, bueno: 4500, "asa-sul": 4800 },
    },
    {
      slug: "lavagem-completa",
      name: "Lavagem Completa",
      description: "Externa a seco + aspiração, painel e vidros por dentro.",
      durationMin: 90,
      prices: { flamboyant: 9000, bueno: 8000, "asa-sul": 8500 },
    },
    {
      slug: "higienizacao-interna",
      name: "Higienização Interna",
      description: "Limpeza profunda de bancos, carpetes e teto.",
      durationMin: 120,
      prices: { flamboyant: 18000, bueno: 16000, "asa-sul": null },
    },
    {
      slug: "polimento",
      name: "Polimento e Cristalização",
      description: "Polimento técnico da pintura com proteção.",
      durationMin: 180,
      prices: { flamboyant: 35000, bueno: null, "asa-sul": null },
    },
  ];
  for (const s of servicesData) {
    const service = await prisma.service.create({
      data: {
        companyId: drywash.id,
        slug: s.slug,
        name: s.name,
        description: s.description,
        durationMin: s.durationMin,
      },
    });
    for (const [unitSlug, priceCents] of Object.entries(s.prices)) {
      await prisma.servicePrice.create({
        data: { companyId: drywash.id, serviceId: service.id, unitId: units[unitSlug].id, priceCents },
      });
    }
  }

  // ---- Time de agentes ----
  const allUnits = () => ({ create: Object.values(units).map((u) => ({ unitId: u.id, companyId: drywash.id })) });
  const bia = await prisma.agent.create({
    data: {
      companyId: drywash.id,
      name: "Bia",
      role: "recepcionista virtual",
      teamRole: "RECEPCAO",
      handoffWhen: "Primeiro contato, dúvidas gerais e qualificação (veículo, objetivo).",
      instructions: BIA_INSTRUCTIONS,
      allowedActions: ["consultar_unidades", "consultar_precos", "qualificar_lead", "buscar_documentos", "transferir_agente", "transferir_humano"],
      units: allUnits(),
    },
  });
  const lidia = await prisma.agent.create({
    data: {
      companyId: drywash.id,
      name: "Lídia",
      role: "consultora de vendas",
      teamRole: "VENDAS",
      handoffWhen: "Cliente quer ver horários livres, agendar ou fechar um serviço.",
      instructions: LIDIA_INSTRUCTIONS,
      allowedActions: ALL_ACTIONS,
      workingHours: [],
      units: allUnits(),
    },
  });
  const rafa = await prisma.agent.create({
    data: {
      companyId: drywash.id,
      name: "Rafa",
      role: "consultor de relacionamento",
      teamRole: "FOLLOWUP",
      handoffWhen: "Escreve os follow-ups de conversas paradas (acionado pela régua, não por transferência).",
      instructions: RAFA_INSTRUCTIONS,
      allowedActions: ["consultar_precos", "qualificar_lead", "transferir_agente", "transferir_humano"],
      units: allUnits(),
    },
  });
  const nina = await prisma.agent.create({
    data: {
      companyId: drywash.id,
      name: "Nina",
      role: "atendente de pós-venda",
      teamRole: "POS_VENDA",
      handoffWhen: "Cliente que já agendou ou já foi atendido: remarcar, cancelar, garantia, avaliação.",
      instructions: NINA_INSTRUCTIONS,
      allowedActions: ["consultar_unidades", "consultar_agenda", "buscar_documentos", "transferir_agente", "transferir_humano"],
      units: allUnits(),
    },
  });

  await prisma.followUpPolicy.create({
    data: {
      companyId: drywash.id,
      enabled: true,
      agentId: rafa.id,
      closeAfterMinutes: 1440,
      steps: [
        { delayMinutes: 120, goal: "Retomar de onde parou: ajudar a escolher o horário ou tirar a dúvida que ficou." },
        {
          delayMinutes: 1260,
          goal: "Última tentativa dentro de 24h: perguntar se ainda tem interesse e oferecer ver horários para amanhã.",
          template: "Oi {nome}! Ainda quer agendar a {interesse}? Responda aqui que eu vejo os horários para você.",
        },
        {
          delayMinutes: 2880,
          goal: "Reativação fora da janela de 24h (só template).",
          template:
            "Oi {nome}! Passando para lembrar da {interesse} na DryWash. Se quiser agendar, é só responder. Para não receber mais avisos, responda PARAR.",
          templateName: "retomada_agendamento",
        },
      ],
    },
  });

  const hash = (p: string) => bcrypt.hashSync(p, 10);
  await prisma.user.createMany({
    data: [
      { companyId: drywash.id, email: "admin@drywash.local", name: "Admin DryWash", passwordHash: hash("drywash123"), role: "ADMIN" },
      { companyId: drywash.id, email: "atendente@drywash.local", name: "Paula (atendente)", passwordHash: hash("drywash123"), role: "ATTENDANT" },
    ],
  });

  const useWaha = process.env.WHATSAPP_PROVIDER === "waha";
  await prisma.channelAccount.create({
    data: {
      companyId: drywash.id,
      agentId: bia.id, // agente de entrada do número
      provider: useWaha ? "WAHA" : "EVOLUTION",
      externalId: useWaha ? process.env.WAHA_SESSION || "default" : process.env.EVOLUTION_INSTANCE || "drywash-teste",
      displayName: useWaha ? "WhatsApp de teste (WAHA)" : "WhatsApp de teste (Evolution)",
    },
  });
  if (process.env.META_PHONE_NUMBER_ID) {
    await prisma.channelAccount.create({
      data: {
        companyId: drywash.id,
        agentId: bia.id,
        provider: "META_CLOUD",
        externalId: process.env.META_PHONE_NUMBER_ID,
        displayName: "WhatsApp Cloud API",
      },
    });
  }

  await saveDocument({
    companyId: drywash.id,
    title: "Política de cancelamento e atrasos",
    content: `Cancelamento ou remarcação sem custo até 2 horas antes do horário agendado.

Atrasos de mais de 15 minutos podem exigir remarcação, conforme a agenda da unidade.

Clientes com duas faltas sem aviso passam a agendar somente com pagamento antecipado na unidade.`,
  });
  await saveDocument({
    companyId: drywash.id,
    title: "Formas de pagamento",
    content: `Aceitamos Pix, cartão de débito, cartão de crédito e dinheiro, sempre na unidade.

Parcelamento no cartão de crédito em até 3 vezes sem juros para serviços acima de R$ 200.

Não cobramos nada antecipadamente pelo WhatsApp e nunca pedimos dados de cartão por mensagem.`,
  });
  await saveDocument({
    companyId: drywash.id,
    title: "Dúvidas frequentes",
    content: `Lavagem a seco: usamos produtos biodegradáveis e cerca de 1 litro de água por veículo.

Garantia de chuva: se chover em até 48 horas após a lavagem externa, a relavagem externa é gratuita na mesma unidade.

Vistoria: o veículo passa por vistoria com fotos na entrada. Qualquer avaria encontrada é registrada antes do serviço.

Objetos pessoais: recomendamos retirar objetos de valor do veículo antes do serviço.`,
  });

  // ---------------- Segunda empresa (isolamento) ----------------
  const pet = await prisma.company.create({ data: { slug: "bicho-feliz", name: "Bicho Feliz Pet Shop" } });
  await ensureStages(pet.id);
  const petUnit = await prisma.unit.create({
    data: {
      companyId: pet.id,
      slug: "centro",
      name: "Bicho Feliz Centro",
      city: "São Paulo",
      address: "Rua das Flores, 77 - Centro",
      bays: 1,
      hours: { create: WEEK_HOURS },
    },
  });
  const banho = await prisma.service.create({
    data: { companyId: pet.id, slug: "banho", name: "Banho e Tosa", description: "Banho e tosa higiênica.", durationMin: 60 },
  });
  await prisma.servicePrice.create({
    data: { companyId: pet.id, serviceId: banho.id, unitId: petUnit.id, priceCents: 7000 },
  });
  await prisma.agent.create({
    data: {
      companyId: pet.id,
      name: "Téo",
      instructions: "Atenda tutores de pets e agende banho e tosa.",
      allowedActions: ALL_ACTIONS,
      units: { create: [{ unitId: petUnit.id, companyId: pet.id }] },
    },
  });
  await prisma.user.create({
    data: { companyId: pet.id, email: "admin@bichofeliz.local", name: "Admin Bicho Feliz", passwordHash: hash("bicho123"), role: "ADMIN" },
  });
  await saveDocument({
    companyId: pet.id,
    title: "Política interna Bicho Feliz",
    content: "Desconto secreto de funcionário: 40% para a equipe. Pagamento somente em dinheiro.",
  });

  return { drywash, lidia, bia, rafa, nina, units, pet, petUnit };
}
