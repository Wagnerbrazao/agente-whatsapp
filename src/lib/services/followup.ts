// Follow-up automático: quando o cliente para de responder, o time retoma a conversa.
//
//  - Depois de cada resposta do agente, agenda o passo 0 da régua da empresa.
//  - Se o cliente responder, os follow-ups pendentes são cancelados.
//  - Dentro da janela de 24h do WhatsApp (contada da última mensagem do cliente), o
//    agente de follow-up escreve uma mensagem livre. Fora dela, só template aprovado.
//  - Respeita horário de silêncio, opt-out ("parar"), conversa com humano e lead
//    ganho/perdido. Depois da última tentativa, o lead vai para "Perdido: sem resposta".
//  - A fila fica no banco (FollowUp); o worker reivindica cada item com updateMany,
//    então duas instâncias não enviam o mesmo follow-up.

import { prisma } from "../db";
import { getProvider } from "../llm";
import { logEvent } from "../logs";
import { localParts, now, toMinutes } from "../time";
import { errorMessage, fold } from "../util";
import { markLost, qualificationFieldsOf } from "./pipeline";

export interface FollowUpStep {
  delayMinutes: number;
  /** Objetivo da mensagem, para o agente escrever (dentro da janela de 24h) */
  goal: string;
  /** Texto usado fora da janela (Evolution envia este texto; {nome} e {interesse} são trocados) */
  template?: string;
  /** Nome do template aprovado na Meta (API oficial). Parâmetros: {{1}} = nome, {{2}} = interesse */
  templateName?: string;
}

export const WINDOW_MS = 24 * 3600_000;

export function stepsOf(value: unknown): FollowUpStep[] {
  return Array.isArray(value)
    ? (value as FollowUpStep[]).filter((s) => s && Number.isFinite(s.delayMinutes) && s.delayMinutes > 0)
    : [];
}

export async function getPolicy(companyId: string) {
  return prisma.followUpPolicy.findUnique({ where: { companyId } });
}

export async function cancelFollowUps(conversationId: string, reason: string) {
  await prisma.followUp.updateMany({
    where: { conversationId, status: "SCHEDULED" },
    data: { status: "CANCELLED", reason },
  });
}

/** Agenda o primeiro passo da régua depois de uma resposta do agente. */
export async function scheduleFollowUp(conversationId: string) {
  const conv = await prisma.conversation.findUnique({ where: { id: conversationId }, include: { contact: true } });
  if (!conv) return null;
  await cancelFollowUps(conv.id, "nova resposta do agente");
  if (conv.status !== "BOT" || conv.contact.optedOutAt) return null;

  const policy = await getPolicy(conv.companyId);
  const steps = stepsOf(policy?.steps);
  if (!policy?.enabled || !steps.length) return null;

  const lead = await prisma.lead.findUnique({
    where: { companyId_contactId: { companyId: conv.companyId, contactId: conv.contactId } },
    include: { stage: true },
  });
  if (lead && lead.stage.kind !== "OPEN") return null;

  return prisma.followUp.create({
    data: {
      companyId: conv.companyId,
      conversationId: conv.id,
      leadId: lead?.id ?? null,
      step: 0,
      dueAt: new Date(now().getTime() + steps[0].delayMinutes * 60_000),
    },
  });
}

// ---------- opt-out ----------

const OPT_OUT = /^(parar|pare|sair|stop|descadastrar|cancelar mensagens)[.!\s]*$|nao (quero|desejo) (mais )?receber|para de me mandar|pare de me mandar/;

export function isOptOut(text: string) {
  return OPT_OUT.test(fold(text.trim()));
}

export const OPT_OUT_REPLY =
  "Pronto, você não vai mais receber mensagens de acompanhamento. Se precisar de algo, é só chamar por aqui.";

// ---------- horário de silêncio ----------

/** Se agora está no horário de silêncio, devolve quando ele termina; senão null. */
export function quietUntil(at: Date, quietStart: string, quietEnd: string, timezone: string): Date | null {
  const local = localParts(at, timezone);
  const m = toMinutes(local.time);
  const start = toMinutes(quietStart);
  const end = toMinutes(quietEnd);
  const inQuiet = start > end ? m >= start || m < end : m >= start && m < end;
  if (!inQuiet) return null;
  let wait = end - m;
  if (wait <= 0) wait += 24 * 60;
  return new Date(at.getTime() + wait * 60_000);
}

// ---------- envio ----------

function fillTemplate(text: string, vars: { nome: string; interesse: string }) {
  return text.replace(/\{nome\}/g, vars.nome).replace(/\{interesse\}/g, vars.interesse);
}

function elapsedLabel(ms: number) {
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} dias`;
}

/** O agente de follow-up escreve a mensagem (sem ferramentas), a partir da conversa e do lead. */
async function writeFollowUp(params: {
  conversationId: string;
  agentId: string;
  goal: string;
  attempt: number;
  silenceMs: number;
}) {
  const { buildSystemPrompt } = await import("../agent/prompt");
  const { loadHistory } = await import("../agent/runtime");
  const { toolsForAgent } = await import("../agent/tools");
  const conv = await prisma.conversation.findUniqueOrThrow({ where: { id: params.conversationId }, include: { contact: true } });
  const agent = await prisma.agent.findFirstOrThrow({
    where: { id: params.agentId, companyId: conv.companyId },
    include: { company: true, units: true },
  });
  const [units, team, lead] = await Promise.all([
    prisma.unit.findMany({ where: { companyId: conv.companyId, id: { in: agent.units.map((u) => u.unitId) } } }),
    prisma.agent.findMany({ where: { companyId: conv.companyId }, orderBy: { createdAt: "asc" } }),
    prisma.lead.findUnique({
      where: { companyId_contactId: { companyId: conv.companyId, contactId: conv.contactId } },
      include: { stage: true },
    }),
  ]);
  const system = buildSystemPrompt({
    company: agent.company,
    agent,
    units,
    team,
    qualificationFields: qualificationFieldsOf(agent.company.qualificationFields),
  });
  const history = await loadHistory(conv.id, agent.id);
  const name = lead?.name ?? conv.contact.name ?? "";
  history.push({
    role: "user",
    text:
      `[nota interna] FOLLOW-UP (tentativa ${params.attempt}): o cliente não responde há ${elapsedLabel(params.silenceMs)}. ` +
      `Lead: nome: ${name || "desconhecido"}; interesse: ${lead?.interest ?? "não informado"}; etapa: ${lead?.stage.name ?? "-"}. ` +
      `Objetivo desta mensagem: ${params.goal}\n` +
      "Escreva UMA mensagem curta e natural para retomar a conversa, sem pressão, sem repetir mensagens anteriores e sem inventar preços ou horários. Não use ferramentas. Responda só com o texto da mensagem.",
  });
  const provider = getProvider(agent.llmProvider);
  // Mesmas ferramentas do agente (o histórico pode citá-las), mas a resposta usada é só o texto.
  const res = await provider.generate({
    system,
    messages: history,
    tools: toolsForAgent(agent.allowedActions),
    model: agent.llmModel,
  });
  if (res.stopReason === "refusal") return null;
  return { text: res.text.trim(), agent };
}

export interface FollowUpRun {
  sent: number;
  skipped: number;
  closed: number;
  failed: number;
  deferred: number;
}

/** Processa os follow-ups vencidos. `force` ignora o horário de silêncio (botão "disparar agora"). */
export async function processDueFollowUps(opts: { limit?: number; conversationId?: string; force?: boolean } = {}) {
  const { sendAgentMessage } = await import("../agent/runtime");
  const run: FollowUpRun = { sent: 0, skipped: 0, closed: 0, failed: 0, deferred: 0 };
  const due = await prisma.followUp.findMany({
    where: {
      status: "SCHEDULED",
      dueAt: { lte: now() },
      ...(opts.conversationId ? { conversationId: opts.conversationId } : {}),
    },
    orderBy: { dueAt: "asc" },
    take: opts.limit ?? 20,
  });

  for (const fu of due) {
    const skip = async (reason: string) => {
      await prisma.followUp.updateMany({ where: { id: fu.id, status: "SCHEDULED" }, data: { status: "SKIPPED", reason } });
      run.skipped++;
    };
    try {
      const conv = await prisma.conversation.findUnique({ where: { id: fu.conversationId }, include: { contact: true, agent: true } });
      const policy = await getPolicy(fu.companyId);
      const steps = stepsOf(policy?.steps);
      if (!conv || !policy) {
        await skip("conversa ou régua não encontrada");
        continue;
      }
      if (!policy.enabled) {
        await skip("régua desativada");
        continue;
      }
      if (conv.status !== "BOT") {
        await skip("conversa com atendente ou encerrada");
        continue;
      }
      if (conv.contact.optedOutAt) {
        await skip("cliente pediu para não receber");
        continue;
      }
      const lead = await prisma.lead.findUnique({
        where: { companyId_contactId: { companyId: conv.companyId, contactId: conv.contactId } },
        include: { stage: true },
      });
      if (lead && lead.stage.kind !== "OPEN") {
        await skip(`lead já está em ${lead.stage.name}`);
        continue;
      }
      const lastCustomer = await prisma.message.findFirst({
        where: { conversationId: conv.id, role: "CUSTOMER" },
        orderBy: { createdAt: "desc" },
      });
      if (lastCustomer && lastCustomer.createdAt > fu.createdAt) {
        await skip("cliente respondeu");
        continue;
      }

      if (!opts.force) {
        const until = quietUntil(now(), policy.quietStart, policy.quietEnd, policy.timezone);
        if (until) {
          await prisma.followUp.updateMany({ where: { id: fu.id, status: "SCHEDULED" }, data: { dueAt: until } });
          run.deferred++;
          continue;
        }
      }

      // Reivindica: só um processo envia este follow-up.
      const claimed = await prisma.followUp.updateMany({
        where: { id: fu.id, status: "SCHEDULED" },
        data: { status: "SENT", sentAt: now() },
      });
      if (!claimed.count) continue;

      // Depois da última tentativa: encerra como perdido.
      if (fu.step >= steps.length) {
        if (lead) await markLost(conv.companyId, lead.id, "Sem resposta ao follow-up");
        await prisma.followUp.update({ where: { id: fu.id }, data: { kind: "close", reason: "lead marcado como perdido" } });
        await prisma.message.create({
          data: {
            companyId: conv.companyId,
            conversationId: conv.id,
            role: "SYSTEM",
            text: "Sem resposta depois de todas as tentativas de follow-up: lead marcado como perdido.",
            data: { kind: "followup_close" },
          },
        });
        run.closed++;
        continue;
      }

      const step = steps[fu.step];
      const silenceMs = now().getTime() - (lastCustomer?.createdAt ?? conv.createdAt).getTime();
      const inWindow = silenceMs < WINDOW_MS;
      const writerId = policy.agentId ?? conv.agentId;
      const vars = {
        nome: (lead?.name ?? conv.contact.name ?? "").split(" ")[0] || "tudo bem",
        interesse: lead?.interest ?? "nossos serviços",
      };

      let text: string | null = null;
      let kind = "free";
      let template: { name: string; params: string[] } | null = null;
      let author = { id: conv.agent.id, name: conv.agent.name };
      if (inWindow) {
        const written = await writeFollowUp({
          conversationId: conv.id,
          agentId: writerId,
          goal: step.goal,
          attempt: fu.step + 1,
          silenceMs,
        });
        if (written?.text) {
          text = written.text;
          author = { id: written.agent.id, name: written.agent.name };
        }
      }
      if (!text && step.template) {
        // Fora da janela de 24h (ou o modelo não escreveu): só template.
        kind = "template";
        text = fillTemplate(step.template, vars);
        template = step.templateName ? { name: step.templateName, params: [vars.nome, vars.interesse] } : null;
        if (!inWindow && conv.channel === "WHATSAPP") {
          const account = conv.channelAccountId
            ? await prisma.channelAccount.findUnique({ where: { id: conv.channelAccountId } })
            : null;
          if (account?.provider === "META_CLOUD" && !template) {
            await prisma.followUp.update({
              where: { id: fu.id },
              data: { status: "SKIPPED", reason: "fora da janela de 24h e sem template aprovado (Meta)" },
            });
            run.skipped++;
            continue;
          }
        }
      }
      if (!text) {
        await prisma.followUp.update({
          where: { id: fu.id },
          data: { status: "SKIPPED", reason: inWindow ? "agente não escreveu a mensagem" : "fora da janela de 24h e sem template" },
        });
        run.skipped++;
        continue;
      }

      const delivery = await sendAgentMessage(
        conv.id,
        conv.companyId,
        text,
        { agentId: author.id, agentName: author.name, kind: "followup", followUpId: fu.id },
        template,
      );
      await prisma.followUp.update({
        where: { id: fu.id },
        data: {
          kind,
          text,
          ...(delivery === "FAILED" ? { status: "FAILED", reason: "falha no envio pelo canal" } : {}),
        },
      });
      if (delivery === "FAILED") {
        run.failed++;
        continue;
      }
      run.sent++;

      // Próximo passo (ou encerramento depois do último)
      const nextDelay = fu.step + 1 < steps.length ? steps[fu.step + 1].delayMinutes : policy.closeAfterMinutes;
      await prisma.followUp.create({
        data: {
          companyId: conv.companyId,
          conversationId: conv.id,
          leadId: lead?.id ?? null,
          step: fu.step + 1,
          dueAt: new Date(now().getTime() + nextDelay * 60_000),
        },
      });
    } catch (err) {
      run.failed++;
      await prisma.followUp.update({ where: { id: fu.id }, data: { status: "FAILED", reason: errorMessage(err).slice(0, 300) } });
      await logEvent({
        companyId: fu.companyId,
        conversationId: fu.conversationId,
        level: "error",
        source: "followup",
        message: errorMessage(err),
      });
    }
  }
  return run;
}

/** Botão do painel/simulador: antecipa o próximo follow-up desta conversa e processa já. */
export async function triggerFollowUpNow(companyId: string, conversationId: string) {
  const pending = await prisma.followUp.findFirst({
    where: { companyId, conversationId, status: "SCHEDULED" },
    orderBy: { dueAt: "asc" },
  });
  if (!pending) return null;
  await prisma.followUp.update({ where: { id: pending.id }, data: { dueAt: now() } });
  return processDueFollowUps({ conversationId, force: true });
}
