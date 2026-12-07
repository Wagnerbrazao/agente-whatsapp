import OpenAI from "openai";
import type { LlmMessage, LlmProvider, LlmRequest, LlmResponse } from "./types";

type ChatMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;

// Gemini 3 exige devolver a thought_signature de cada chamada de ferramenta. Chamadas sem
// assinatura (de outra agente ou de outro provedor) usam o valor que a Google documenta para isso.
const GEMINI_SKIP_SIGNATURE = "skip_thought_signature_validator";

function toOpenAiMessages(system: string, messages: LlmMessage[], provider: string): ChatMessage[] {
  const out: ChatMessage[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (m.role === "user") out.push({ role: "user", content: m.text });
    else if (m.role === "assistant") {
      if (m.raw?.provider === provider && m.raw.content) {
        out.push(m.raw.content as ChatMessage);
        continue;
      }
      out.push({
        role: "assistant",
        content: m.text ?? null,
        ...(m.toolCalls?.length
          ? {
              tool_calls: m.toolCalls.map((c) => ({
                id: c.id,
                type: "function" as const,
                function: { name: c.name, arguments: JSON.stringify(c.args) },
                ...(provider === "gemini" ? { extra_content: { google: { thought_signature: GEMINI_SKIP_SIGNATURE } } } : {}),
              })),
            }
          : {}),
      });
    } else {
      for (const r of m.results) out.push({ role: "tool", tool_call_id: r.toolCallId, content: r.content });
    }
  }
  return out;
}

export class OpenAiProvider implements LlmProvider {
  name = "openai";
  protected defaultModel = process.env.OPENAI_MODEL || "gpt-5-mini";
  private _client?: OpenAI;
  /** reasoning_effort enviado ao modelo (vazio = padrão do modelo) */
  protected reasoningEffort = process.env.OPENAI_REASONING_EFFORT || "";

  protected makeClient(): OpenAI {
    return new OpenAI();
  }

  protected get client(): OpenAI {
    return (this._client ??= this.makeClient());
  }

  async generate(req: LlmRequest): Promise<LlmResponse> {
    const model = req.model || this.defaultModel;
    const res = await this.client.chat.completions.create({
      model,
      messages: toOpenAiMessages(req.system, req.messages, this.name),
      ...(this.reasoningEffort ? { reasoning_effort: this.reasoningEffort as OpenAI.ReasoningEffort } : {}),
      tools: req.tools.map((t) => ({
        type: "function" as const,
        function: { name: t.name, description: t.description, parameters: t.parameters },
      })),
    });
    const choice = res.choices[0];
    const msg = choice.message;
    const toolCalls = (msg.tool_calls ?? []).flatMap((c) => {
      if (c.type !== "function") return [];
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(c.function.arguments || "{}");
      } catch {
        args = { __invalid_json: c.function.arguments };
      }
      return [{ id: c.id, name: c.function.name, args }];
    });
    return {
      text: (msg.content ?? "").trim(),
      toolCalls,
      // mensagem original (com assinaturas do Gemini) para repassar igual na próxima chamada
      raw: { provider: this.name, content: { role: "assistant", content: msg.content ?? null, ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}) } },
      stopReason: msg.refusal ? "refusal" : (choice.finish_reason ?? "stop"),
      model: res.model,
    };
  }
}

/** Google Gemini pelo endpoint compatível com a API da OpenAI. */
export class GeminiProvider extends OpenAiProvider {
  name = "gemini";
  protected makeClient(): OpenAI {
    return new OpenAI({
      apiKey: process.env.GEMINI_API_KEY,
      baseURL: process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/openai/",
    });
  }
  // flash-lite responde em 1-2 s; o flash com raciocínio padrão leva até 60 s por chamada, lento para WhatsApp
  protected defaultModel = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  protected reasoningEffort = process.env.GEMINI_REASONING_EFFORT ?? "low";
}
