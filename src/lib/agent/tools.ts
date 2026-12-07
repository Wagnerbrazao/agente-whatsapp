// Ferramentas que o modelo pode chamar. Cada uma é uma função real do backend:
//  1. só é oferecida ao modelo se a ação estiver em Agent.allowedActions;
//  2. revalida a permissão na execução (o modelo pode inventar nome de ferramenta);
//  3. valida os parâmetros com zod;
//  4. só enxerga dados da empresa da conversa e das unidades atendidas pela agente;
//  5. aplica as regras de preço, disponibilidade e confirmação no backend;
//  6. registra tudo em ActionLog.

import { Prisma, type ApiEndpoint } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db";
import {
  AgendaUnavailableError,
  SlotUnavailableError,
  getSchedulingAdapter,
  isWithinOpeningHours,
  type UnitWithHours,
} from "../integrations/scheduling";
import { EndpointBlockedError, callEndpoint, paramsOf } from "../integrations/http-endpoint";
import type { LlmTool } from "../llm/types";
import { requestHandoff } from "../services/handoff";
import { searchDocuments } from "../services/knowledge";
import { markLost, qualificationFieldsOf, qualifyLead, recordSignal } from "../services/pipeline";
import { WEEKDAYS_PT, formatDateBR, formatDateTimeBR, localParts, now, zonedToUtc } from "../time";
import { errorMessage, fold, formatBRL } from "../util";

export interface ToolContext {
  companyId: string;
  agentId: string;
  conversationId: string;
  contactId: string;
  allowedActions: string[];
  /** Unidades atendidas pela agente (já filtradas pela empresa) */
  unitIds: string[];
  /** Preenchido por transferir_para_agente: o turno para e o colega assume */
  transferredTo?: string;
  /** Integrações próprias da empresa liberadas para este agente (ferramentas api_*) */
  endpoints?: ApiEndpoint[];
}

export const ENDPOINT_PREFIX = "api_";

/** Integração cadastrada no painel → ferramenta para o modelo. */
export function endpointTool(ep: ApiEndpoint): LlmTool {
  const params = paramsOf(ep.params);
  return {
    name: `${ENDPOINT_PREFIX}${ep.toolName}`,
    description: `${ep.name}. Quando usar: ${ep.whenToUse}. Peça ao cliente os dados necessários antes de chamar; não invente valores.`,
    parameters: {
      type: "object",
      properties: Object.fromEntries(params.map((p) => [p.name, { type: "string", description: p.description }])),
      required: params.filter((p) => p.required !== false).map((p) => p.name),
      additionalProperties: false,
    },
  };
}

/** Ações configuráveis no painel e as ferramentas que cada uma libera. */
export const ACTIONS = [
  { key: "consultar_unidades", label: "Consultar unidades e horário de funcionamento", tools: ["listar_unidades"] },
  { key: "consultar_precos", label: "Consultar serviços e preços", tools: ["consultar_servicos_precos"] },
  { key: "consultar_agenda", label: "Consultar horários livres na agenda", tools: ["consultar_disponibilidade"] },
  {
    key: "solicitar_agendamento",
    label: "Solicitar agendamento (só após confirmação do cliente)",
    tools: ["preparar_agendamento", "confirmar_agendamento"],
  },
  {
    key: "qualificar_lead",
    label: "Qualificar o lead e registrar perda no funil",
    tools: ["qualificar_lead", "marcar_perda"],
  },
  { key: "buscar_documentos", label: "Buscar em documentos e políticas", tools: ["buscar_documentos"] },
  { key: "transferir_agente", label: "Passar a conversa para outro agente do time", tools: ["transferir_para_agente"] },
  { key: "transferir_humano", label: "Encaminhar para atendente humano (com resumo)", tools: ["transferir_para_humano"] },
] as const;

export const ALL_ACTION_KEYS = ACTIONS.map((a) => a.key) as string[];

const PROPOSAL_TTL_MIN = 30;

// ---------- erros de ferramenta (viram tool_result com is_error) ----------

class ToolError extends Error {
  constructor(
    public code: string,
    message: string,
    public denied = false,
  ) {
    super(message);
  }
}

// ---------- resolução com escopo ----------

async function resolveUnit(ctx: ToolContext, ref: string): Promise<UnitWithHours> {
  const units = await prisma.unit.findMany({
    where: { companyId: ctx.companyId, id: { in: ctx.unitIds }, active: true },
    include: { hours: true },
  });
  const r = fold(ref.trim());
  const found =
    units.find((u) => u.id === ref) ??
    units.find((u) => u.slug === r) ??
    units.find((u) => fold(u.name) === r) ??
    units.find((u) => fold(u.name).includes(r) || r.includes(fold(u.name)));
  if (found) return found;

  // Existe fora do escopo? Registra como negado, mas responde igual a "não encontrado"
  const outside = await prisma.unit.findFirst({ where: { id: ref }, select: { id: true } });
  throw new ToolError("unidade_nao_encontrada", "Unidade não encontrada entre as unidades atendidas.", !!outside);
}

async function resolveService(ctx: ToolContext, ref: string) {
  const services = await prisma.service.findMany({ where: { companyId: ctx.companyId, active: true } });
  const r = fold(ref.trim());
  const found =
    services.find((s) => s.id === ref) ??
    services.find((s) => s.slug === r) ??
    services.find((s) => fold(s.name) === r) ??
    services.find((s) => fold(s.name).includes(r) || r.includes(fold(s.name)));
  if (found) return found;
  const outside = await prisma.service.findFirst({ where: { id: ref }, select: { id: true } });
  throw new ToolError("servico_nao_encontrado", "Serviço não encontrado no catálogo.", !!outside);
}

function hoursSummary(unit: UnitWithHours): string {
  const byDay = [...unit.hours].sort((a, b) => a.weekday - b.weekday);
  return byDay.map((h) => `${WEEKDAYS_PT[h.weekday]} ${h.opensAt}-${h.closesAt}`).join("; ") || "não cadastrado";
}

async function rememberUnit(ctx: ToolContext, unitId: string) {
  await prisma.conversation.update({ where: { id: ctx.conversationId }, data: { unitId } });
}

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use AAAA-MM-DD");

// ---------- definições ----------

interface ToolDef<S extends z.ZodType> {
  name: string;
  action: string;
  description: string;
  schema: S;
  run(args: z.infer<S>, ctx: ToolContext): Promise<unknown>;
}

function defineTool<S extends z.ZodType>(def: ToolDef<S>): ToolDef<z.ZodType> {
  return def as unknown as ToolDef<z.ZodType>;
}

const tools: ToolDef<z.ZodType>[] = [
  defineTool({
    name: "listar_unidades",
    action: "consultar_unidades",
    description:
      "Lista as unidades atendidas, com cidade, endereço e horário de funcionamento. Use quando o cliente perguntar onde fica, qual unidade escolher ou o horário de funcionamento.",
    schema: z.object({}),
    async run(_args, ctx) {
      const units = await prisma.unit.findMany({
        where: { companyId: ctx.companyId, id: { in: ctx.unitIds }, active: true },
        include: { hours: true },
        orderBy: { name: "asc" },
      });
      return {
        unidades: units.map((u) => ({
          unidade_id: u.id,
          nome: u.name,
          cidade: u.city,
          endereco: u.address,
          horario_funcionamento: hoursSummary(u),
        })),
      };
    },
  }),

  defineTool({
    name: "consultar_servicos_precos",
    action: "consultar_precos",
    description:
      "Consulta serviços e preços no sistema da unidade. Use sempre antes de informar qualquer valor. Se 'preco' vier null, o preço está indisponível: não estime, informe isso e ofereça um atendente.",
    schema: z.object({
      unidade_id: z.string().optional().describe("ID da unidade (opcional: sem ela, traz todas)"),
      servico: z.string().optional().describe("ID ou nome do serviço (opcional)"),
    }),
    async run(args, ctx) {
      const unit = args.unidade_id ? await resolveUnit(ctx, args.unidade_id) : null;
      const service = args.servico ? await resolveService(ctx, args.servico) : null;
      if (unit) await rememberUnit(ctx, unit.id);
      const services = await prisma.service.findMany({
        where: { companyId: ctx.companyId, active: true, ...(service ? { id: service.id } : {}) },
        include: {
          prices: {
            where: { unitId: { in: unit ? [unit.id] : ctx.unitIds } },
            include: { unit: { select: { id: true, name: true } } },
          },
        },
        orderBy: { name: "asc" },
      });
      const unitsInScope = await prisma.unit.findMany({
        where: { companyId: ctx.companyId, id: { in: unit ? [unit.id] : ctx.unitIds }, active: true },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      });
      return {
        servicos: services.map((s) => ({
          servico_id: s.id,
          nome: s.name,
          descricao: s.description,
          duracao_min: s.durationMin,
          precos: unitsInScope.map((u) => {
            const p = s.prices.find((x) => x.unitId === u.id);
            const cents = p?.priceCents ?? null;
            return {
              unidade_id: u.id,
              unidade: u.name,
              preco: cents === null ? null : formatBRL(cents),
              disponivel: cents !== null,
            };
          }),
        })),
      };
    },
  }),

  defineTool({
    name: "consultar_disponibilidade",
    action: "consultar_agenda",
    description:
      "Consulta horários livres na agenda da unidade para um serviço e uma data. Use antes de propor qualquer horário. Datas no formato AAAA-MM-DD.",
    schema: z.object({
      unidade_id: z.string(),
      servico_id: z.string().describe("ID ou nome do serviço"),
      data: dateSchema,
    }),
    async run(args, ctx) {
      const unit = await resolveUnit(ctx, args.unidade_id);
      const service = await resolveService(ctx, args.servico_id);
      await rememberUnit(ctx, unit.id);
      const today = localParts(now(), unit.timezone).date;
      if (args.data < today) throw new ToolError("data_passada", "A data informada já passou.");
      const result = await getSchedulingAdapter().getAvailability(unit, service, args.data);
      const base = {
        unidade_id: unit.id,
        unidade: unit.name,
        servico_id: service.id,
        servico: service.name,
        data: args.data,
        dia_semana: WEEKDAYS_PT[new Date(`${args.data}T12:00:00Z`).getUTCDay()],
      };
      if (!result.integrated) {
        return {
          ...base,
          agenda_integrada: false,
          horario_funcionamento: result.opensAt ? `${result.opensAt}-${result.closesAt}` : "fechado",
          observacao:
            "A agenda desta unidade não está integrada. Dá para registrar uma SOLICITAÇÃO de horário dentro do funcionamento; a unidade confirma depois. Não prometa o horário.",
        };
      }
      return { ...base, agenda_integrada: true, horarios_livres: result.slots };
    },
  }),

  defineTool({
    name: "preparar_agendamento",
    action: "solicitar_agendamento",
    description:
      "Valida um horário e gera uma proposta de agendamento para o cliente confirmar. NÃO reserva nada. Depois de chamar, mostre o resumo e peça confirmação explícita. Início no formato AAAA-MM-DDTHH:MM (horário local da unidade).",
    schema: z.object({
      unidade_id: z.string(),
      servico_id: z.string().describe("ID ou nome do serviço"),
      inicio: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "use AAAA-MM-DDTHH:MM"),
      nome_cliente: z.string().min(2).max(80),
    }),
    async run(args, ctx) {
      const unit = await resolveUnit(ctx, args.unidade_id);
      const service = await resolveService(ctx, args.servico_id);
      await rememberUnit(ctx, unit.id);
      const [date, time] = args.inicio.split("T");
      const startsAt = zonedToUtc(date, time, unit.timezone);
      if (startsAt.getTime() <= now().getTime()) throw new ToolError("horario_passado", "Esse horário já passou.");
      if (!isWithinOpeningHours(unit, service, startsAt)) {
        throw new ToolError("fora_do_funcionamento", `Fora do horário de funcionamento (${hoursSummary(unit)}).`);
      }
      if (unit.agendaMode === "ONLINE") {
        const av = await getSchedulingAdapter().getAvailability(unit, service, date);
        if (av.integrated && !av.slots.includes(time)) {
          throw new ToolError("horario_ocupado", "Horário indisponível. Consulte a disponibilidade de novo.");
        }
      }
      const price = await prisma.servicePrice.findUnique({
        where: { serviceId_unitId: { serviceId: service.id, unitId: unit.id } },
      });
      const priceCents = price?.priceCents ?? null;
      const proposal = await prisma.appointmentProposal.create({
        data: {
          companyId: ctx.companyId,
          conversationId: ctx.conversationId,
          unitId: unit.id,
          serviceId: service.id,
          startsAt,
          customerName: args.nome_cliente,
          priceCents,
        },
      });
      const pendente = unit.agendaMode !== "ONLINE";
      return {
        proposta_id: proposal.id,
        resumo: {
          servico: service.name,
          unidade: unit.name,
          endereco: unit.address,
          quando: formatDateTimeBR(startsAt, unit.timezone),
          nome: args.nome_cliente,
          preco: priceCents === null ? "a confirmar na unidade" : formatBRL(priceCents),
        },
        tipo: pendente ? "solicitacao_pendente" : "reserva",
        instrucao:
          "Mostre o resumo e peça para o cliente confirmar (ex.: responder SIM). Só chame confirmar_agendamento depois que o cliente confirmar em uma nova mensagem.",
      };
    },
  }),

  defineTool({
    name: "confirmar_agendamento",
    action: "solicitar_agendamento",
    description:
      "Envia a proposta para a agenda da unidade. Só use depois que o cliente confirmou explicitamente a proposta em uma mensagem posterior. Só diga que está agendado se o retorno tiver status 'confirmado'.",
    schema: z.object({ proposta_id: z.string() }),
    async run(args, ctx) {
      const proposal = await prisma.appointmentProposal.findFirst({
        where: { id: args.proposta_id, companyId: ctx.companyId, conversationId: ctx.conversationId },
      });
      if (!proposal) throw new ToolError("proposta_nao_encontrada", "Proposta não encontrada nesta conversa.");
      if (now().getTime() - proposal.createdAt.getTime() > PROPOSAL_TTL_MIN * 60_000) {
        throw new ToolError("proposta_expirada", "Proposta expirada. Consulte a disponibilidade de novo.");
      }

      // Regra de confirmação no backend: precisa existir mensagem do cliente depois da proposta.
      const confirmation = await prisma.message.findFirst({
        where: { conversationId: ctx.conversationId, role: "CUSTOMER", createdAt: { gt: proposal.createdAt } },
      });
      if (!confirmation) {
        throw new ToolError(
          "aguardando_confirmacao_do_cliente",
          "O cliente ainda não confirmou. Mostre o resumo e aguarde a resposta antes de confirmar.",
        );
      }

      const unit = await resolveUnit(ctx, proposal.unitId);
      const service = await resolveService(ctx, proposal.serviceId);
      const conversation = await prisma.conversation.findFirstOrThrow({
        where: { id: ctx.conversationId, companyId: ctx.companyId },
      });

      let appointment;
      try {
        appointment = await getSchedulingAdapter().book({
          unit,
          service,
          startsAt: proposal.startsAt,
          customerName: proposal.customerName,
          priceCents: proposal.priceCents,
          contactId: conversation.contactId,
          conversationId: conversation.id,
          idempotencyKey: `proposal:${proposal.id}`,
        });
      } catch (err) {
        if (err instanceof AgendaUnavailableError) {
          throw new ToolError(
            "agenda_indisponivel",
            "A agenda da unidade está fora do ar. NÃO confirme o horário. Informe o cliente e ofereça um atendente.",
          );
        }
        if (err instanceof SlotUnavailableError) {
          throw new ToolError("horario_ocupado", "O horário acabou de ser ocupado. Ofereça outros horários.");
        }
        throw err;
      }

      await prisma.appointmentProposal.update({ where: { id: proposal.id }, data: { usedAt: now() } });
      if (appointment.status === "CONFIRMED" || appointment.status === "PENDING") {
        await recordSignal(ctx.companyId, ctx.conversationId, "agendado", {
          name: proposal.customerName,
          interest: service.name,
          unitId: unit.id,
          valueCents: proposal.priceCents,
        });
      }

      return {
        status: appointment.status === "CONFIRMED" ? "confirmado" : "pendente",
        codigo: appointment.externalRef ?? appointment.id.slice(-6).toUpperCase(),
        servico: service.name,
        unidade: unit.name,
        endereco: unit.address,
        quando: formatDateTimeBR(appointment.startsAt, unit.timezone),
        instrucao:
          appointment.status === "CONFIRMED"
            ? "Reserva confirmada pela agenda da unidade. Pode confirmar ao cliente."
            : "Solicitação registrada como PENDENTE: a unidade ainda vai confirmar. Não diga que está agendado.",
      };
    },
  }),

  defineTool({
    name: "qualificar_lead",
    action: "qualificar_lead",
    description:
      "Registra no funil o que o cliente contou: nome, interesse e as respostas das perguntas de qualificação da empresa (use as chaves listadas no seu prompt). Chame sempre que o cliente responder uma delas. A etapa e a pontuação do lead são calculadas pelo sistema.",
    schema: z.object({
      nome: z.string().min(2).max(80).optional(),
      interesse: z.string().max(200).optional().describe("Serviço ou assunto de interesse"),
      unidade_id: z.string().optional(),
      respostas: z
        .array(z.object({ campo: z.string().describe("chave da pergunta"), valor: z.string().min(1).max(200) }))
        .max(10)
        .default([]),
    }),
    async run(args, ctx) {
      const unit = args.unidade_id ? await resolveUnit(ctx, args.unidade_id) : null;
      const company = await prisma.company.findUniqueOrThrow({ where: { id: ctx.companyId } });
      const fields = qualificationFieldsOf(company.qualificationFields);
      const answers: Record<string, string> = {};
      const ignored: string[] = [];
      for (const r of args.respostas) {
        const f = fields.find((x) => x.key === r.campo || fold(x.label) === fold(r.campo));
        if (f) answers[f.key] = r.valor.trim();
        else ignored.push(r.campo);
      }
      const lead = await qualifyLead(ctx.companyId, ctx.conversationId, {
        name: args.nome,
        interest: args.interesse,
        unitId: unit?.id,
        answers,
      });
      if (args.nome) {
        await prisma.contact.updateMany({
          where: { id: ctx.contactId, companyId: ctx.companyId, name: null },
          data: { name: args.nome },
        });
      }
      const merged = (lead?.qualification ?? {}) as Record<string, string>;
      return {
        registrado: true,
        etapa: lead?.stage.name,
        pontuacao: lead?.score,
        faltam: fields.filter((f) => !merged[f.key]).map((f) => ({ campo: f.key, pergunta: f.question })),
        ...(ignored.length ? { campos_ignorados: ignored } : {}),
      };
    },
  }),

  defineTool({
    name: "marcar_perda",
    action: "qualificar_lead",
    description:
      "Marca o lead como perdido, com o motivo, quando o cliente disser claramente que não quer mais (comprou com outro, achou caro, desistiu). Não use só porque ele parou de responder.",
    schema: z.object({ motivo: z.string().min(3).max(200) }),
    async run(args, ctx) {
      const lead = await prisma.lead.findUnique({
        where: { companyId_contactId: { companyId: ctx.companyId, contactId: ctx.contactId } },
      });
      if (!lead) throw new ToolError("lead_nao_encontrado", "Lead não encontrado.");
      const updated = await markLost(ctx.companyId, lead.id, args.motivo);
      await prisma.followUp.updateMany({
        where: { conversationId: ctx.conversationId, status: "SCHEDULED" },
        data: { status: "CANCELLED", reason: "lead perdido" },
      });
      return { registrado: true, etapa: updated?.stage?.name ?? null };
    },
  }),

  defineTool({
    name: "buscar_documentos",
    action: "buscar_documentos",
    description:
      "Busca nas políticas, FAQ e materiais da empresa (cancelamento, pagamento, garantia, regras). Responda só com o que voltar; se não houver resultado, diga que não tem a informação e ofereça um atendente.",
    schema: z.object({ consulta: z.string().min(2).max(300) }),
    async run(args, ctx) {
      const hits = await searchDocuments({ companyId: ctx.companyId, unitIds: ctx.unitIds, query: args.consulta });
      return hits.length
        ? { encontrado: true, resultados: hits }
        : { encontrado: false, observacao: "Nada encontrado nos documentos. Não invente; ofereça atendente." };
    },
  }),

  defineTool({
    name: "transferir_para_agente",
    action: "transferir_agente",
    description:
      "Passa a conversa para outro agente do time (veja o roteiro do time no seu prompt). O colega assume e responde ao cliente na mesma hora; depois de chamar, não escreva mais nada ao cliente.",
    schema: z.object({
      agente: z.string().min(2).max(80).describe("Nome ou papel do colega (ex.: Lídia ou VENDAS)"),
      motivo: z.string().min(3).max(300).describe("O que o cliente quer e o que já foi levantado"),
    }),
    async run(args, ctx) {
      const team = await prisma.agent.findMany({ where: { companyId: ctx.companyId, active: true } });
      const r = fold(args.agente.trim());
      const target =
        team.find((a) => a.id === args.agente) ??
        team.find((a) => fold(a.name) === r) ??
        team.find((a) => fold(a.teamRole) === r.replace(/[\s-]+/g, "_")) ??
        team.find((a) => r.includes(fold(a.name)));
      if (!target) {
        const outside = await prisma.agent.findFirst({ where: { id: args.agente }, select: { id: true } });
        throw new ToolError("agente_nao_encontrado", "Colega não encontrado no time.", !!outside);
      }
      if (target.id === ctx.agentId) throw new ToolError("mesmo_agente", "A conversa já está com você.");
      const from = team.find((a) => a.id === ctx.agentId);
      await prisma.conversation.update({ where: { id: ctx.conversationId }, data: { agentId: target.id } });
      await prisma.message.create({
        data: {
          companyId: ctx.companyId,
          conversationId: ctx.conversationId,
          role: "SYSTEM",
          text: `${from?.name ?? "Agente"} passou a conversa para ${target.name}: ${args.motivo}`,
          data: { kind: "transfer", fromAgentId: ctx.agentId, toAgentId: target.id, motivo: args.motivo },
        },
      });
      ctx.transferredTo = target.id;
      return {
        transferido: true,
        para: target.name,
        instrucao: "O colega já assumiu e vai responder ao cliente. Não escreva mais nada.",
      };
    },
  }),

  defineTool({
    name: "transferir_para_humano",
    action: "transferir_humano",
    description:
      "Encaminha a conversa para um atendente humano e pausa as respostas automáticas. Use quando o cliente pedir, em reclamações, quando faltar dado no sistema ou quando o assunto estiver fora do que você pode resolver. Escreva um resumo para o atendente não precisar ler a conversa inteira.",
    schema: z.object({
      motivo: z.string().min(3).max(300),
      resumo: z
        .string()
        .min(10)
        .max(800)
        .describe("2 a 4 frases: quem é o cliente, o que quer, o que já foi feito e o que falta"),
      proximo_passo: z.string().min(3).max(300).describe("O que o atendente deve fazer primeiro"),
    }),
    async run(args, ctx) {
      await requestHandoff({
        companyId: ctx.companyId,
        conversationId: ctx.conversationId,
        reason: args.motivo,
        summary: args.resumo,
        nextStep: args.proximo_passo,
      });
      return {
        transferido: true,
        instrucao: "Avise o cliente que um atendente vai continuar a conversa em breve. Não faça mais perguntas.",
      };
    },
  }),
];

const toolByName = new Map(tools.map((t) => [t.name, t]));

function allowedToolNames(allowedActions: string[]): Set<string> {
  const names = new Set<string>();
  for (const a of ACTIONS) if (allowedActions.includes(a.key)) a.tools.forEach((t) => names.add(t));
  return names;
}

export function toolsForAgent(allowedActions: string[], endpoints: ApiEndpoint[] = []): LlmTool[] {
  const allowed = allowedToolNames(allowedActions);
  return [
    ...tools
      .filter((t) => allowed.has(t.name))
      .map((t) => {
        const { $schema: _ignored, ...parameters } = z.toJSONSchema(t.schema) as Record<string, unknown>;
        return { name: t.name, description: t.description, parameters };
      }),
    ...endpoints.map(endpointTool),
  ];
}

async function runEndpoint(ep: ApiEndpoint, rawArgs: unknown) {
  const params = paramsOf(ep.params);
  const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<string, unknown>;
  const missing = params.filter((p) => p.required !== false && !String(args[p.name] ?? "").trim()).map((p) => p.name);
  if (missing.length) throw new ToolError("parametros_invalidos", `Faltam dados: ${missing.join(", ")}. Peça ao cliente.`);
  const clean = Object.fromEntries(params.map((p) => [p.name, String(args[p.name] ?? "").slice(0, 200)]));
  const res = await callEndpoint(ep, clean);
  if (res.ok) return { resultado: res.data };
  if (res.status === 404) return { encontrado: false, mensagem: "Não encontrado no sistema. Confira o dado com o cliente." };
  if (res.status === 400 || res.status === 422) throw new ToolError("dado_invalido", "O sistema recusou o dado. Peça para o cliente conferir.");
  throw new ToolError("integracao_indisponivel", `O sistema não respondeu (${res.error}). Não invente a informação; ofereça um atendente.`);
}

export interface ToolExecution {
  ok: boolean;
  content: string;
  output: unknown;
}

export async function executeTool(name: string, rawArgs: unknown, ctx: ToolContext): Promise<ToolExecution> {
  const started = Date.now();
  const log = (status: "SUCCESS" | "ERROR" | "DENIED", output: unknown, error?: string) =>
    prisma.actionLog.create({
      data: {
        companyId: ctx.companyId,
        conversationId: ctx.conversationId,
        agentId: ctx.agentId,
        action: name,
        input: (rawArgs ?? {}) as Prisma.InputJsonValue,
        output: (output ?? undefined) as Prisma.InputJsonValue | undefined,
        status,
        error: error ?? null,
        durationMs: Date.now() - started,
      },
    });

  if (name.startsWith(ENDPOINT_PREFIX)) {
    const ep = ctx.endpoints?.find((e) => `${ENDPOINT_PREFIX}${e.toolName}` === name);
    if (!ep) {
      const output = { erro: "acao_nao_permitida", mensagem: "Esta integração não está habilitada para a agente." };
      await log("DENIED", output, "integração não permitida");
      return { ok: false, content: JSON.stringify(output), output };
    }
    try {
      const output = await runEndpoint(ep, rawArgs);
      await log("SUCCESS", output);
      return { ok: true, content: JSON.stringify(output), output };
    } catch (err) {
      const output =
        err instanceof ToolError
          ? { erro: err.code, mensagem: err.message }
          : { erro: "integracao_bloqueada", mensagem: "Integração indisponível. Ofereça um atendente." };
      await log("ERROR", output, err instanceof EndpointBlockedError || err instanceof ToolError ? err.message : errorMessage(err));
      return { ok: false, content: JSON.stringify(output), output };
    }
  }

  const tool = toolByName.get(name);
  if (!tool || !allowedToolNames(ctx.allowedActions).has(name)) {
    const output = { erro: "acao_nao_permitida", mensagem: "Esta ação não está habilitada para a agente." };
    await log("DENIED", output, "ação não permitida");
    return { ok: false, content: JSON.stringify(output), output };
  }

  const parsed = tool.schema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    const output = {
      erro: "parametros_invalidos",
      mensagem: parsed.error.issues.map((i) => `${i.path.join(".") || "entrada"}: ${i.message}`).join("; "),
    };
    await log("ERROR", output, output.mensagem);
    return { ok: false, content: JSON.stringify(output), output };
  }

  try {
    const output = await tool.run(parsed.data, ctx);
    await log("SUCCESS", output);
    await signalFromTool(name, output, ctx);
    return { ok: true, content: JSON.stringify(output), output };
  } catch (err) {
    if (err instanceof AgendaUnavailableError) {
      const output = {
        erro: "agenda_indisponivel",
        mensagem: "A agenda da unidade está fora do ar. Não informe nem confirme horários; ofereça um atendente.",
      };
      await log("ERROR", output, err.message);
      return { ok: false, content: JSON.stringify(output), output };
    }
    if (err instanceof ToolError) {
      const output = { erro: err.code, mensagem: err.message };
      await log(err.denied ? "DENIED" : "ERROR", output, err.message);
      return { ok: false, content: JSON.stringify(output), output };
    }
    const output = { erro: "falha_interna", mensagem: "Falha ao executar a ação. Ofereça um atendente." };
    await log("ERROR", output, errorMessage(err));
    return { ok: false, content: JSON.stringify(output), output };
  }
}

/** Sinais de compra para o funil a partir do que as ferramentas retornaram. */
async function signalFromTool(name: string, output: any, ctx: ToolContext) {
  try {
    if (name === "consultar_servicos_precos") {
      const servicos = output?.servicos ?? [];
      const units = new Set(servicos.flatMap((s: any) => s.precos.map((p: any) => p.unidade_id)));
      await recordSignal(ctx.companyId, ctx.conversationId, "preco", {
        ...(servicos.length === 1 ? { interest: servicos[0].nome } : {}),
        ...(units.size === 1 ? { unitId: [...units][0] as string } : {}),
      });
    } else if (name === "consultar_disponibilidade") {
      await recordSignal(ctx.companyId, ctx.conversationId, "disponibilidade", {
        interest: output.servico,
        unitId: output.unidade_id,
      });
    } else if (name === "preparar_agendamento") {
      const p = await prisma.appointmentProposal.findUnique({ where: { id: output.proposta_id } });
      const service = p ? await prisma.service.findUnique({ where: { id: p.serviceId } }) : null;
      await recordSignal(ctx.companyId, ctx.conversationId, "proposta", {
        interest: service?.name,
        unitId: p?.unitId,
        valueCents: p?.priceCents ?? null,
        name: p?.customerName,
      });
    }
  } catch (err) {
    // O funil nunca derruba o atendimento
    await prisma.eventLog.create({
      data: {
        companyId: ctx.companyId,
        conversationId: ctx.conversationId,
        level: "error",
        source: "pipeline",
        message: errorMessage(err),
      },
    });
  }
}

export function describeDate(date: string) {
  return `${WEEKDAYS_PT[new Date(`${date}T12:00:00Z`).getUTCDay()]}, ${formatDateBR(date)}`;
}
