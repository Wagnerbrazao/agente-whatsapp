// Renderiza a conversa, inclusive as ações (ferramentas) quando showTools = true.
import { roleColor } from "./AgentAvatar";
export interface UiMessage {
  id: string;
  role: string;
  text: string | null;
  data: unknown;
  delivery: string | null;
  createdAt: string | Date;
}

interface MessageData {
  calls?: Array<{ name: string; args: unknown }>;
  results?: Array<{ name: string; content: string; isError?: boolean }>;
  agentId?: string;
  agentName?: string;
  kind?: string;
}

/** Negrito do modelo (**texto** ou *texto*) aparece em negrito; o resto fica como texto puro. */
function rich(text: string | null) {
  if (!text) return text;
  return text.split(/(\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g).map((part, i) =>
    /^\*\*?[^*]+\*?\*$/.test(part) ? <strong key={i}>{part.replace(/^\*+|\*+$/g, "")}</strong> : part,
  );
}

function time(d: string | Date) {
  return new Date(d).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });
}

export function MessageList({
  messages,
  showTools,
  agentName,
  agentNames = {},
  agentRoles = {},
}: {
  messages: UiMessage[];
  showTools: boolean;
  agentName: string;
  agentNames?: Record<string, string>;
  /** nome do agente → papel no time, para a cor do crachá */
  agentRoles?: Record<string, string>;
}) {
  return (
    <div className="chat">
      {messages.map((m) => {
        const data = (m.data ?? {}) as MessageData;
        const author = data.agentName ?? (data.agentId ? agentNames[data.agentId] : undefined);
        if (m.role === "TOOL_CALL") {
          if (!showTools) return null;
          return (
            <div key={m.id} className="tool">
              {(data.calls ?? []).map((c, i) => (
                <div key={i}>⚙ {author ? `${author}: ` : ""}{c.name}({JSON.stringify(c.args)})</div>
              ))}
            </div>
          );
        }
        if (m.role === "TOOL_RESULT") {
          if (!showTools) return null;
          return (data.results ?? []).map((r, i) => (
            <div key={`${m.id}-${i}`} className={`tool ${r.isError ? "err" : ""}`}>
              ↳ {r.isError ? "ERRO " : ""}
              {r.content.length > 400 ? `${r.content.slice(0, 400)}…` : r.content}
            </div>
          ));
        }
        if (m.role === "SYSTEM") return <div key={m.id} className="msg system">— {m.text} —</div>;
        const cls = m.role === "CUSTOMER" ? "customer" : m.role === "HUMAN" ? "human" : "agent";
        const who = m.role === "CUSTOMER" ? "Cliente" : m.role === "HUMAN" ? "Atendente" : (author ?? agentName);
        return (
          <div
            key={m.id}
            className={`msg ${cls}`}
            style={cls === "agent" ? { ["--av" as string]: roleColor(agentRoles[who]) } : undefined}
          >
            <div className="meta">
              {cls === "agent" && <span className="dot" />}
              {who} · {time(m.createdAt)}
              {data.kind === "followup" ? " · follow-up" : ""}
              {m.delivery === "FAILED" ? " · ⚠ falha no envio" : ""}
              {m.delivery === "QUEUED" ? " · na fila de envio" : ""}
              {m.delivery === "CANCELED" ? " · não enviada (o cliente escreveu antes)" : ""}
            </div>
            {rich(m.text)}
          </div>
        );
      })}
    </div>
  );
}
