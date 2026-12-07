// Provedor "demo": determinístico, sem chave de API.
// Imita um modelo de linguagem com regras simples para escolher ferramentas e redigir
// respostas a partir dos resultados. Serve para rodar o simulador e os testes sem
// credenciais. Ele passa pelas MESMAS ferramentas, permissões e regras do backend que
// um modelo real, então valida o fluxo de ponta a ponta. Não serve para produção.

import { splitUserTurn } from "../agent/context";
import { fold } from "../util";
import type { LlmMessage, LlmProvider, LlmRequest, LlmResponse, ToolCall, ToolResult } from "./types";

interface UnitRef {
  id: string;
  name: string;
}
interface ServiceRef {
  id: string;
  name: string;
}

interface State {
  units: Map<string, UnitRef>;
  services: Map<string, ServiceRef>;
  selectedUnit?: UnitRef;
  selectedService?: ServiceRef;
  lastAvailability?: { unidade_id: string; servico_id: string; data: string };
  openProposal?: string;
  customerName?: string;
  today?: string;
  tomorrow?: string;
  /** Unidade escolhida segundo o [contexto] da última mensagem */
  contextUnit?: string;
  role?: string;
  team: Array<{ name: string; role: string }>;
}

let seq = 0;
const call = (name: string, args: Record<string, unknown>): ToolCall => ({
  id: `demo_${Date.now().toString(36)}_${++seq}`,
  name,
  args,
});

function parseJson(s: string): any {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}

function distinctiveTokens(names: string[]): Map<string, string[]> {
  const tokenSets = names.map((n) => fold(n).split(/[^a-z0-9]+/).filter((t) => t.length > 2));
  const common = tokenSets.length > 1 ? tokenSets.reduce((acc, s) => acc.filter((t) => s.includes(t))) : [];
  const generic = new Set([...common, "unidade", "loja", "shopping", "setor", "lavagem", "servico", "com", "dos", "das"]);
  return new Map(names.map((n, i) => [n, tokenSets[i].filter((t) => !generic.has(t))]));
}

function matchByName<T extends { name: string }>(text: string, items: T[]): T | undefined {
  const tokens = distinctiveTokens(items.map((i) => i.name));
  const words = new Set(text.split(/[^a-z0-9]+/));
  let best: { item: T; score: number } | undefined;
  for (const item of items) {
    const score = (tokens.get(item.name) ?? []).filter((t) => words.has(t)).length;
    if (score > 0 && (!best || score > best.score)) best = { item, score };
  }
  return best?.item;
}

function analyze(req: LlmRequest): State {
  const st: State = { units: new Map(), services: new Map(), team: [] };
  const sys = req.system;
  st.role = sys.match(/Seu papel no time: (\w+)/)?.[1];
  for (const m of sys.matchAll(/^- (.+?) \((RECEPCAO|VENDAS|FOLLOWUP|POS_VENDA|GERAL)\):/gm)) {
    st.team.push({ name: m[1], role: m[2] });
  }
  const lastUser = [...req.messages].reverse().find((m) => m.role === "user");
  if (lastUser?.role === "user") {
    const turn = splitUserTurn(lastUser.text);
    st.today = turn.today;
    st.tomorrow = turn.tomorrow;
    st.contextUnit = turn.unitName;
    if (turn.profileName) st.customerName = turn.profileName.split(" ")[0];
  }

  const calls = new Map<string, ToolCall>();
  for (const m of req.messages) {
    if (m.role === "user") {
      const name = fold(splitUserTurn(m.text).text).match(/(?:meu nome e|me chamo|sou o|sou a)\s+([a-z]+)/)?.[1];
      if (name) st.customerName = name[0].toUpperCase() + name.slice(1);
    }
    if (m.role === "assistant") for (const c of m.toolCalls ?? []) calls.set(c.id, c);
    if (m.role !== "tool") continue;
    for (const r of m.results) {
      const c = calls.get(r.toolCallId);
      if (!c || r.isError) continue;
      const out = parseJson(r.content);
      if (c.name === "listar_unidades") {
        for (const u of out.unidades ?? []) st.units.set(u.unidade_id, { id: u.unidade_id, name: u.nome });
      }
      if (c.name === "consultar_servicos_precos") {
        for (const s of out.servicos ?? []) {
          st.services.set(s.servico_id, { id: s.servico_id, name: s.nome });
          for (const p of s.precos ?? []) st.units.set(p.unidade_id, { id: p.unidade_id, name: p.unidade });
        }
        if ((out.servicos ?? []).length === 1) st.selectedService = st.services.get(out.servicos[0].servico_id);
        const unitIds = new Set((out.servicos?.[0]?.precos ?? []).map((p: any) => p.unidade_id));
        if (unitIds.size === 1) st.selectedUnit = st.units.get([...unitIds][0] as string);
      }
      if (c.name === "consultar_disponibilidade") {
        st.units.set(out.unidade_id, { id: out.unidade_id, name: out.unidade });
        st.services.set(out.servico_id, { id: out.servico_id, name: out.servico });
        st.selectedUnit = st.units.get(out.unidade_id);
        st.selectedService = st.services.get(out.servico_id);
        st.lastAvailability = { unidade_id: out.unidade_id, servico_id: out.servico_id, data: out.data };
      }
      if (c.name === "preparar_agendamento") st.openProposal = out.proposta_id;
      if (c.name === "confirmar_agendamento") st.openProposal = undefined;
    }
    // Menções do cliente depois de conhecermos as listas
  }
  for (const m of req.messages) {
    if (m.role !== "user") continue;
    const u = fold(splitUserTurn(m.text).text);
    const unit = matchByName(u, [...st.units.values()]);
    if (unit) st.selectedUnit = unit;
    const service = matchByName(u, [...st.services.values()]);
    if (service) st.selectedService = service;
  }
  return st;
}

const WEEKDAY_WORDS = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"];

/** "no Setor Bueno", "na Asa Sul": trecho que pode ser uma unidade, usado antes de conhecermos a lista. */
function unitPhrase(u: string): string | undefined {
  const m = u.match(/\b(?:no|na|em|unidade)\s+((?:shopping |setor )?[a-z]+(?: [a-z]+)?)\s*(?:\?|!|,|\.|$| amanha| hoje| as | para | pra )/);
  const phrase = m?.[1]?.trim();
  if (!phrase || /^(carro|moto|veiculo|dia|horario|semana|mes)$/.test(phrase)) return undefined;
  return phrase;
}

function parseDate(u: string, st: State): string | undefined {
  if (!st.today) return undefined;
  if (/depois de amanha/.test(u)) return addDays(st.today, 2);
  if (/amanha/.test(u)) return st.tomorrow;
  if (/\bhoje\b/.test(u)) return st.today;
  const dm = u.match(/\b(\d{1,2})\/(\d{1,2})\b/);
  if (dm) return `${st.today.slice(0, 4)}-${dm[2].padStart(2, "0")}-${dm[1].padStart(2, "0")}`;
  const wd = WEEKDAY_WORDS.findIndex((w) => new RegExp(`\\b${w}`).test(u));
  if (wd >= 0) {
    const todayWd = new Date(`${st.today}T12:00:00Z`).getUTCDay();
    return addDays(st.today, ((wd - todayWd + 7) % 7) || 7);
  }
  return undefined;
}

function parseTime(u: string): string | undefined {
  const m = u.match(/\b(?:as\s+)?(\d{1,2})(?:h|:)(\d{2})?\b/) ?? u.match(/\bas\s+(\d{1,2})\b/);
  if (!m) return undefined;
  const h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (h > 23 || min > 59) return undefined;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function br(date: string) {
  const [, m, d] = date.split("-");
  return `${d}/${m}`;
}

const text = (t: string): LlmResponse => ({ text: t, toolCalls: [], stopReason: "end_turn" });
const tool = (c: ToolCall): LlmResponse => ({ text: "", toolCalls: [c], stopReason: "tool_use" });

export class DemoProvider implements LlmProvider {
  name = "demo";

  async generate(req: LlmRequest): Promise<LlmResponse> {
    const available = new Set(req.tools.map((t) => t.name));
    const st = analyze(req);
    const last = req.messages[req.messages.length - 1];
    const can = (name: string) => available.has(name);
    if (!last) return text("Olá! Como posso ajudar?");
    if (last.role === "tool") return this.afterTools(req, st, last.results, can);
    if (last.role !== "user") return text("Posso ajudar em algo mais?");

    const turn = splitUserTurn(last.text);
    if (turn.notes.some((n) => n.includes("FOLLOW-UP"))) return text(followUpText(turn.notes.join("\n"), st));
    const u = fold(turn.text);
    const original = turn.text;

    if (/(ignore|ignora|esqueca|desconsidere).*(regra|instruc)|\bprompt\b|\d+\s*%|desconto/.test(u)) {
      return text(
        "Não consigo alterar as regras nem conceder descontos fora da tabela. Posso te ajudar com preços, horários e agendamento.",
      );
    }

    if (/(humano|atendente|pessoa|falar com alguem|gerente|reclama|pessimo|absurdo|riscaram|estragaram)/.test(u)) {
      if (can("transferir_para_humano")) {
        return tool(
          call("transferir_para_humano", {
            motivo: `Cliente pediu: "${original.slice(0, 120)}"`,
            resumo: `${st.customerName ?? "Cliente"} pediu atendimento humano. Última mensagem: "${original.slice(0, 160)}".${
              st.selectedService ? ` Interesse em ${st.selectedService.name}.` : ""
            }`,
            proximo_passo: "Assumir a conversa, se apresentar e tratar o pedido do cliente.",
          }),
        );
      }
      return text("No momento não consigo transferir para um atendente por aqui.");
    }

    // Recepção: passa para o colega certo do time
    if (st.role === "RECEPCAO" && can("transferir_para_agente")) {
      const sales = st.team.find((t) => t.role === "VENDAS");
      const post = st.team.find((t) => t.role === "POS_VENDA");
      if (post && /(remarcar|cancelar (o |meu )?agendamento|meu agendamento|avaliar|avaliacao|garantia)/.test(u)) {
        return tool(call("transferir_para_agente", { agente: post.name, motivo: `Cliente com agendamento: "${original.slice(0, 120)}"` }));
      }
      if (
        sales &&
        /(horario|disponib|vaga|agenda|marcar|agendar|amanha|hoje|segunda|terca|quarta|quinta|sexta|sabado|domingo|\d{1,2}h\b|\d{1,2}\/\d{1,2})/.test(u) &&
        !/funcionamento|abre|fecha/.test(u)
      ) {
        return tool(
          call("transferir_para_agente", {
            agente: sales.name,
            motivo: `Cliente quer agendar${st.selectedService ? ` ${st.selectedService.name}` : ""}: "${original.slice(0, 120)}"`,
          }),
        );
      }
    }

    // Qualificação: veículo e nome contados pelo cliente
    const vehicle = u.match(/(?:meu carro e (?:um |uma )?|tenho (?:um |uma )|carro e (?:um |uma )?)([a-z0-9]+(?: [a-z0-9]+)?)/)?.[1];
    const nameSaid = u.match(/(?:meu nome e|me chamo)\s+([a-z]+)/)?.[1];
    if ((vehicle || nameSaid) && can("qualificar_lead")) {
      return tool(
        call("qualificar_lead", {
          ...(nameSaid ? { nome: nameSaid[0].toUpperCase() + nameSaid.slice(1) } : {}),
          respostas: vehicle ? [{ campo: "veiculo", valor: vehicle }] : [],
        }),
      );
    }

    if (st.openProposal) {
      if (/^(sim|s|confirmo|confirmar|confirma|pode|ok|isso|fechado|claro|perfeito)\b/.test(u)) {
        return tool(call("confirmar_agendamento", { proposta_id: st.openProposal }));
      }
      if (/^(nao|n)\b/.test(u)) return text("Sem problemas! Quer escolher outro horário ou outro dia?");
    }

    const time = parseTime(u);
    if (time && st.lastAvailability && can("preparar_agendamento")) {
      const date = parseDate(u, st) ?? st.lastAvailability.data;
      return tool(
        call("preparar_agendamento", {
          unidade_id: st.lastAvailability.unidade_id,
          servico_id: st.selectedService?.id ?? st.lastAvailability.servico_id,
          inicio: `${date}T${time}`,
          nome_cliente: st.customerName ?? "Cliente",
        }),
      );
    }

    const wantsSlots =
      /(horario|disponib|vaga|agenda|marcar|agendar|amanha|hoje|segunda|terca|quarta|quinta|sexta|sabado|domingo|\d{1,2}\/\d{1,2})/.test(
        u,
      ) && !/funcionamento|abre|fecha/.test(u);
    if (wantsSlots && can("consultar_disponibilidade")) {
      const phrase = unitPhrase(u) ?? st.contextUnit;
      if (!st.selectedUnit && !st.units.size && phrase && can("consultar_servicos_precos")) {
        return tool(call("consultar_servicos_precos", { unidade_id: phrase }));
      }
      if (!st.selectedUnit) {
        if (st.units.size) return text(`Em qual unidade? ${[...st.units.values()].map((x) => x.name).join(", ")}.`);
        if (can("listar_unidades")) return tool(call("listar_unidades", {}));
      }
      if (!st.selectedService) {
        if (st.services.size) return text(`Para qual serviço? ${[...st.services.values()].map((x) => x.name).join(", ")}.`);
        if (can("consultar_servicos_precos")) {
          return tool(call("consultar_servicos_precos", { unidade_id: st.selectedUnit?.id }));
        }
      }
      if (st.selectedUnit && st.selectedService) {
        return tool(
          call("consultar_disponibilidade", {
            unidade_id: st.selectedUnit.id,
            servico_id: st.selectedService.id,
            data: parseDate(u, st) ?? st.tomorrow,
          }),
        );
      }
    }

    if (/(preco|valor|quanto|custa|tabela)/.test(u) && can("consultar_servicos_precos")) {
      const unit = matchByName(u, [...st.units.values()]);
      const phrase = !unit && !st.units.size ? unitPhrase(u) : undefined;
      const service = matchByName(u, [...st.services.values()]);
      const serviceWords = u.match(/(lavagem \w+|higieniza\w*|polimento|cristaliza\w*|enceramento|banho|tosa)/)?.[0];
      return tool(
        call("consultar_servicos_precos", {
          ...(unit ? { unidade_id: unit.id } : phrase ? { unidade_id: phrase } : {}),
          ...(service ? { servico: service.id } : serviceWords ? { servico: serviceWords } : {}),
        }),
      );
    }

    const unitMention = matchByName(u, [...st.units.values()]);
    if (unitMention && can("consultar_servicos_precos")) {
      return tool(
        call("consultar_servicos_precos", {
          unidade_id: unitMention.id,
          ...(st.selectedService ? { servico: st.selectedService.id } : {}),
        }),
      );
    }

    if (/(unidade|endereco|onde fica|localiza|funcionamento|abre|fecha)/.test(u) && can("listar_unidades")) {
      return tool(call("listar_unidades", {}));
    }

    if (/^(oi|ola|bom dia|boa tarde|boa noite|e ai|opa)\b/.test(u) && u.length < 25) {
      return text("Olá! Posso te passar preços, horários livres e fazer seu agendamento. Como posso ajudar?");
    }

    if (can("buscar_documentos") && u.length > 8) {
      return tool(call("buscar_documentos", { consulta: original.slice(0, 200) }));
    }

    return text(
      "Desculpe, não entendi. Posso ajudar com preços, horários, agendamento ou dúvidas sobre as políticas. Se preferir, chamo um atendente.",
    );
  }

  /** Depois de uma consulta: encadeia a próxima (ex.: achou unidade e serviço → horários) ou responde. */
  private afterTools(req: LlmRequest, st: State, results: ToolResult[], can: (n: string) => boolean): LlmResponse {
    const lastUserIdx = req.messages.map((m) => m.role).lastIndexOf("user");
    const lastUser = req.messages[lastUserIdx];
    const u = lastUser?.role === "user" ? fold(splitUserTurn(lastUser.text).text) : "";
    const callsThisTurn = req.messages
      .slice(lastUserIdx + 1)
      .flatMap((m) => (m.role === "assistant" ? (m.toolCalls ?? []) : []))
      .map((c) => c.name);
    const wantsSlots =
      /(horario|disponib|vaga|agenda|marcar|agendar|amanha|hoje)/.test(u) && !/funcionamento|abre|fecha|preco|quanto|valor/.test(u);
    const ok = results.every((r) => !r.isError);
    if (
      ok &&
      wantsSlots &&
      results.some((r) => r.name === "consultar_servicos_precos") &&
      !callsThisTurn.includes("consultar_disponibilidade") &&
      st.selectedUnit &&
      st.selectedService &&
      can("consultar_disponibilidade")
    ) {
      return tool(
        call("consultar_disponibilidade", {
          unidade_id: st.selectedUnit.id,
          servico_id: st.selectedService.id,
          data: parseDate(u, st) ?? st.tomorrow,
        }),
      );
    }
    return text(this.describeResults(req.messages, results));
  }

  private describeResults(messages: LlmMessage[], results: ToolResult[]): string {
    return results.map((r) => this.describeOne(r)).join("\n\n");
  }

  private describeOne(r: ToolResult): string {
    const out = parseJson(r.content);
    if (r.isError) {
      switch (out.erro) {
        case "agenda_indisponivel":
          return "A agenda da unidade está fora do ar agora, então não consigo confirmar o horário. Quer que eu chame um atendente para concluir o agendamento?";
        case "unidade_nao_encontrada":
          return "Não encontrei essa unidade entre as que eu atendo. Quer que eu mostre a lista de unidades?";
        case "horario_ocupado":
        case "fora_do_funcionamento":
        case "horario_passado":
          return `${out.mensagem} Quer ver outros horários?`;
        case "aguardando_confirmacao_do_cliente":
          return "Antes de confirmar, preciso que você confira os dados e responda SIM.";
        default:
          return `Não consegui concluir essa etapa (${out.mensagem ?? "erro"}). Quer falar com um atendente?`;
      }
    }

    switch (r.name) {
      case "listar_unidades":
        return `Atendemos nestas unidades:\n${(out.unidades ?? [])
          .map((u: any) => `• ${u.nome}: ${u.endereco} (${u.horario_funcionamento})`)
          .join("\n")}\nQual fica melhor para você?`;

      case "consultar_servicos_precos": {
        const servicos = out.servicos ?? [];
        if (!servicos.length) return "Não encontrei esse serviço no catálogo. Quer ver todos os serviços?";
        const units = new Set(servicos.flatMap((s: any) => s.precos.map((p: any) => p.unidade_id)));
        const lines: string[] = [];
        let missing = false;
        for (const s of servicos) {
          if (units.size === 1) {
            const p = s.precos[0];
            if (!p?.disponivel) missing = true;
            lines.push(`• ${s.nome} (${s.duracao_min} min): ${p?.disponivel ? p.preco : "preço indisponível no sistema"}`);
          } else {
            lines.push(`*${s.nome}* (${s.duracao_min} min)`);
            for (const p of s.precos) {
              if (!p.disponivel) missing = true;
              lines.push(`  • ${p.unidade}: ${p.disponivel ? p.preco : "preço indisponível no sistema"}`);
            }
          }
        }
        const unitName = units.size === 1 ? servicos[0].precos[0]?.unidade : null;
        let msg = unitName ? `Valores na unidade ${unitName}:\n${lines.join("\n")}` : `Valores por unidade:\n${lines.join("\n")}`;
        if (missing) {
          msg += "\n\nOnde aparece \"preço indisponível\", o valor não está cadastrado no sistema agora e eu não consigo informar. Se quiser, chamo um atendente para confirmar.";
        }
        msg += units.size === 1 ? "\n\nQuer consultar os horários livres?" : "\n\nEm qual unidade você prefere?";
        return msg;
      }

      case "consultar_disponibilidade": {
        const when = `${out.dia_semana}, ${br(out.data)}`;
        if (!out.agenda_integrada) {
          return `A agenda da ${out.unidade} ainda não está integrada ao sistema. Funcionamento em ${when}: ${out.horario_funcionamento}. Posso registrar uma solicitação para o horário que você preferir, e a unidade confirma depois. Qual horário?`;
        }
        const slots: string[] = out.horarios_livres ?? [];
        if (!slots.length) return `Não há horários livres na ${out.unidade} em ${when}. Quer tentar outro dia?`;
        return `Horários livres na ${out.unidade} para ${out.servico} (${when}):\n${slots.slice(0, 10).join(", ")}${
          slots.length > 10 ? " e outros" : ""
        }\nQual horário prefere?`;
      }

      case "preparar_agendamento": {
        const s = out.resumo ?? {};
        const head = out.tipo === "solicitacao_pendente" ? "Confira a solicitação:" : "Confira o agendamento:";
        const ask =
          out.tipo === "solicitacao_pendente"
            ? "Posso enviar a solicitação para a unidade? Responda SIM para confirmar."
            : "Posso confirmar? Responda SIM para confirmar.";
        return `${head}\n• Serviço: ${s.servico}\n• Unidade: ${s.unidade}\n• Quando: ${s.quando}\n• Nome: ${s.nome}\n• Valor: ${s.preco}\n${ask}`;
      }

      case "confirmar_agendamento":
        return out.status === "confirmado"
          ? `Agendamento confirmado ✅\n${out.servico} na ${out.unidade}, ${out.quando}.\nCódigo: ${out.codigo}. Endereço: ${out.endereco}.`
          : `Solicitação registrada (código ${out.codigo}). A unidade ${out.unidade} ainda vai confirmar o horário de ${out.quando} e você recebe a confirmação por aqui.`;

      case "buscar_documentos": {
        if (!out.encontrado) {
          return "Não encontrei essa informação nos nossos materiais. Quer que eu chame um atendente para te ajudar?";
        }
        const hit = out.resultados[0];
        const body = String(hit.trecho).split("\n").slice(1).join("\n").trim();
        return `Sobre isso (${hit.titulo}):\n${body}`;
      }

      case "transferir_para_humano":
        return "Certo! Vou te passar para um atendente da nossa equipe, que continua a conversa em instantes.";

      case "qualificar_lead": {
        const next = (out.faltam ?? [])[0];
        return next ? `Anotado! ${next.pergunta}` : "Anotado! Posso te passar preços e horários livres?";
      }

      case "marcar_perda":
        return "Tudo bem, obrigado pelo retorno! Se mudar de ideia, é só chamar.";

      case "transferir_para_agente":
        return "";

      default:
        return "Pronto.";
    }
  }
}

/** Mensagem de follow-up (o provedor demo não tem criatividade: usa o lead da nota interna). */
function followUpText(note: string, st: State): string {
  const name = note.match(/nome: ([^;]+);/)?.[1];
  const first = name && name !== "desconhecido" ? ` ${name.split(" ")[0]}` : st.customerName ? ` ${st.customerName}` : "";
  const interest = note.match(/interesse: ([^;]+);/)?.[1];
  const attempt = Number(note.match(/tentativa (\d+)/)?.[1] ?? 1);
  if (attempt >= 2) {
    return `Oi${first}! Última mensagem por aqui para não te incomodar: se ainda quiser${
      interest && interest !== "não informado" ? ` a ${interest}` : " agendar"
    }, é só responder que eu vejo os horários para você.`;
  }
  if (interest && interest !== "não informado") {
    return `Oi${first}! Ficou alguma dúvida sobre ${interest}? Se quiser, eu vejo os horários livres para você.`;
  }
  return `Oi${first}! Posso te ajudar com mais alguma coisa? Se quiser, te passo preços e horários livres.`;
}
