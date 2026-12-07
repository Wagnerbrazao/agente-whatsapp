import { AnthropicProvider } from "./anthropic";
import { DemoProvider } from "./demo";
import { GeminiProvider, OpenAiProvider } from "./openai";
import type { LlmProvider } from "./types";

export type ProviderName = "anthropic" | "openai" | "gemini" | "demo";

let override: LlmProvider | null = null;

/** Testes podem injetar um provedor roteirizado. */
export function setProviderOverride(p: LlmProvider | null) {
  override = p;
}

export function resolveProviderName(agentSetting?: string | null): ProviderName {
  const wanted = (agentSetting && agentSetting !== "auto" ? agentSetting : process.env.LLM_PROVIDER) || "auto";
  if (wanted === "anthropic" || wanted === "openai" || wanted === "gemini" || wanted === "demo") return wanted;
  if (process.env.ANTHROPIC_API_KEY) return "anthropic";
  if (process.env.OPENAI_API_KEY) return "openai";
  if (process.env.GEMINI_API_KEY) return "gemini";
  return "demo";
}

export function getProvider(agentSetting?: string | null): LlmProvider {
  if (override) return override;
  const name = resolveProviderName(agentSetting);
  if (name === "anthropic") return new AnthropicProvider();
  if (name === "openai") return new OpenAiProvider();
  if (name === "gemini") return new GeminiProvider();
  return new DemoProvider();
}
