import Anthropic from "@anthropic-ai/sdk";
import type { LlmMessage, LlmProvider, LlmRequest, LlmResponse, ToolCall } from "./types";

type BetaParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type BetaContentBlockParam = Anthropic.Beta.Messages.BetaContentBlockParam;

function toAnthropicMessages(messages: LlmMessage[]): BetaMessageParam[] {
  const out: BetaMessageParam[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      out.push({ role: "user", content: m.text });
    } else if (m.role === "assistant") {
      if (m.raw?.provider === "anthropic") {
        // Repassa os blocos originais (inclusive thinking) sem alterar
        out.push({ role: "assistant", content: m.raw.content as BetaContentBlockParam[] });
        continue;
      }
      const content: BetaContentBlockParam[] = [];
      if (m.text) content.push({ type: "text", text: m.text });
      for (const c of m.toolCalls ?? []) {
        content.push({ type: "tool_use", id: c.id, name: c.name, input: c.args });
      }
      if (content.length) out.push({ role: "assistant", content });
    } else {
      out.push({
        role: "user",
        content: m.results.map((r) => ({
          type: "tool_result" as const,
          tool_use_id: r.toolCallId,
          content: r.content,
          is_error: r.isError ?? false,
        })),
      });
    }
  }
  return out;
}

export class AnthropicProvider implements LlmProvider {
  name = "anthropic";
  private client = new Anthropic();

  async generate(req: LlmRequest): Promise<LlmResponse> {
    const model = req.model || process.env.ANTHROPIC_MODEL || "claude-opus-5-5";
    const effort = (process.env.ANTHROPIC_EFFORT || "low") as "low" | "medium" | "high";
    const useFallbacks = (process.env.ANTHROPIC_FALLBACKS ?? "true") !== "false";

    // Raciocínio adaptativo com "preserved thinking". O histórico é montado só por acréscimo
    // (ver loadHistory), mas o prompt muda quando a conversa passa para outro agente do
    // time ou quando a empresa edita o agente: nesses casos o raciocínio antigo deixa de
    // valer e a API descarta esses blocos (drop_block) em vez de recusar a chamada.
    const betas = ["thinking-binding-controls-2026-08-01", ...(useFallbacks ? ["server-side-fallback-2026-07-01"] : [])];

    const params: BetaParams = {
      model,
      max_tokens: 8192,
      thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } },
      system: req.system,
      messages: toAnthropicMessages(req.messages),
      tools: req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters as Anthropic.Beta.Messages.BetaTool.InputSchema,
      })),
      output_config: { effort },
      betas,
      ...(useFallbacks ? { fallbacks: "default" } : {}),
    } as BetaParams;

    const res = await this.client.beta.messages.create(params);

    const toolCalls: ToolCall[] = [];
    const texts: string[] = [];
    for (const block of res.content) {
      if (block.type === "text") texts.push(block.text);
      if (block.type === "tool_use") {
        toolCalls.push({ id: block.id, name: block.name, args: (block.input ?? {}) as Record<string, unknown> });
      }
    }
    return {
      text: texts.join("\n").trim(),
      toolCalls,
      raw: { provider: "anthropic", content: res.content },
      stopReason: res.stop_reason ?? "end_turn",
      model: res.model,
    };
  }
}
