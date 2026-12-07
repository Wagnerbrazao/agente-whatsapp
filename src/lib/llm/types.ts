// Formato neutro de conversa: cada provedor traduz para a sua API.

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ToolResult {
  toolCallId: string;
  name: string;
  content: string;
  isError?: boolean;
}

/** Conteúdo original devolvido pelo provedor, repassado sem alteração nas próximas chamadas. */
export interface ProviderRaw {
  provider: string;
  content: unknown;
}

export type LlmMessage =
  | { role: "user"; text: string }
  | { role: "assistant"; text?: string; toolCalls?: ToolCall[]; raw?: ProviderRaw }
  | { role: "tool"; results: ToolResult[] };

export interface LlmTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LlmRequest {
  system: string;
  messages: LlmMessage[];
  tools: LlmTool[];
  model?: string | null;
}

export interface LlmResponse {
  text: string;
  toolCalls: ToolCall[];
  raw?: ProviderRaw;
  /** "refusal" quando o modelo recusou; "error" nunca chega aqui (vira exceção) */
  stopReason: string;
  model?: string;
}

export interface LlmProvider {
  name: string;
  generate(req: LlmRequest): Promise<LlmResponse>;
}
