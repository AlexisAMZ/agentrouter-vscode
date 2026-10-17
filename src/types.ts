export type SupportedModel =
  | "gpt-6-astra"
  | "claude-opus-5"
  | "claude-opus-4-8"
  | "deepseek-v4-flash"
  | "gpt-5.6-sol"
  | "glm-5.3";

export interface QuotaStatus {
  model: SupportedModel;
  available: boolean;
  statusText: string;
  lastChecked: Date;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | ChatContentPart[];
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface ChatContentPart {
  type: string;
  text?: string;
  [key: string]: unknown;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface ChatRequestPayload {
  model: string;
  messages: ChatMessage[];
  stream?: boolean;
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  max_output_tokens?: number;
  tools?: unknown[];
}
