import type { HandoffSummary } from "@/lib/services/handoff";
import { phoneFmt } from "./ui";

/** Resumo do encaminhamento: o que o atendente precisa saber sem ler a conversa inteira. */
export function HandoffSummaryView({ summary }: { summary: unknown }) {
  const s = summary as HandoffSummary | null;
  if (!s) return <p className="small muted">Sem resumo (encaminhamento antigo ou aberto pelo atendente).</p>;
  const rows: Array<[string, string | null | undefined]> = [
    ["Cliente", `${s.cliente} · ${phoneFmt(s.telefone)}`],
    ["Interesse", s.interesse],
    ["Unidade", s.unidade],
    ["Funil", s.etapa ? `${s.etapa} · ${s.pontuacao ?? 0} pts${s.valor ? ` · ${s.valor}` : ""}` : null],
    ...s.qualificacao.map((q) => [q.campo, q.valor] as [string, string]),
    ["Agendamentos", s.agendamentos.join("; ") || null],
    ["Já feito", s.acoes.join(", ") || null],
    ["Última msg.", s.ultima_mensagem_cliente ? `“${s.ultima_mensagem_cliente}”` : null],
  ];
  return (
    <div className="summary">
      {s.resumo ? <p style={{ margin: "0 0 6px" }}>{s.resumo}</p> : <p className="small muted" style={{ margin: "0 0 6px" }}>Sem resumo do agente ({s.motivo}).</p>}
      {s.proximo_passo && <div className="notice info" style={{ margin: "6px 0" }}><strong>Próximo passo:</strong> {s.proximo_passo}</div>}
      <dl>
        {rows.filter(([, v]) => v).map(([k, v]) => (
          <div key={k} style={{ display: "contents" }}><dt>{k}</dt><dd>{v}</dd></div>
        ))}
      </dl>
    </div>
  );
}
