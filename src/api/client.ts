import * as https from "node:https";
import type { ChatContentPart, ChatRequestPayload, SupportedModel } from "../types";

const BASE_HOST = "agentrouter.org";
const USER_AGENT = "opencode/1.18.16";

export class AgentRouterClient {
  constructor(private readonly getApiKey: () => Promise<string | undefined>) {}

  private async getHeaders(): Promise<Record<string, string>> {
    const key = await this.getApiKey();
    if (!key) {
      throw new Error("Clé API AgentRouter non configurée. Utilise la commande 'AgentRouter : Définir la clé API'.");
    }
    return {
      "Authorization": `Bearer ${key.trim()}`,
      "Content-Type": "application/json",
      "User-Agent": USER_AGENT,
      "Accept-Encoding": "identity",
    };
  }

  private normalizeContent(content: string | ChatContentPart[] | undefined, role: string): string | unknown[] {
    if (!content) return "";
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      const hasImages = content.some((p) => typeof p === "object" && p.type === "image_url");
      if (!hasImages) {
        return content
          .map((p) => (typeof p === "string" ? p : p.text || ""))
          .filter(Boolean)
          .join("\n");
      }
      return content.map((p) => {
        if (typeof p === "string") {
          return { type: role === "assistant" ? "output_text" : "input_text", text: p };
        }
        const copy = { ...p };
        if (copy.type === "text" || copy.type === "input_text" || copy.type === "output_text") {
          copy.type = role === "assistant" ? "output_text" : "input_text";
        } else if (copy.type === "image_url") {
          copy.type = "input_image";
        }
        return copy;
      });
    }
    return String(content);
  }

  private transformToResponsesPayload(payload: ChatRequestPayload): Record<string, unknown> {
    const responsesInput: unknown[] = [];

    for (const msg of payload.messages) {
      if (msg.role === "tool") {
        responsesInput.push({
          type: "function_call_output",
          call_id: msg.tool_call_id || "",
          output: String(this.normalizeContent(msg.content, "tool")),
        });
      } else if (msg.role === "assistant" && msg.tool_calls && msg.tool_calls.length > 0) {
        const norm = msg.content ? this.normalizeContent(msg.content, "assistant") : "";
        if (norm) {
          responsesInput.push({ role: "assistant", content: norm });
        }
        for (const tc of msg.tool_calls) {
          responsesInput.push({
            type: "function_call",
            call_id: tc.id,
            name: tc.function.name,
            arguments: tc.function.arguments,
          });
        }
      } else {
        responsesInput.push({
          role: msg.role,
          content: this.normalizeContent(msg.content, msg.role || "user"),
        });
      }
    }

    const res: Record<string, unknown> = {
      model: payload.model,
      stream: payload.stream ?? false,
      input: responsesInput,
    };

    if (payload.tools && payload.tools.length > 0) {
      res.tools = payload.tools.map((t: any) => {
        if (t.type === "function" && t.function) {
          return {
            type: "function",
            name: t.function.name,
            description: t.function.description || "",
            parameters: t.function.parameters || {},
          };
        }
        return t;
      });
    }

    if (payload.temperature !== undefined) res.temperature = payload.temperature;
    if (payload.top_p !== undefined) res.top_p = payload.top_p;

    const maxTokens = payload.max_output_tokens ?? payload.max_tokens ?? 4096;
    res.max_output_tokens = Math.max(16, maxTokens);

    return res;
  }

  public async *streamChat(
    payload: ChatRequestPayload,
    autoFallback = true
  ): AsyncGenerator<string, void, unknown> {
    const isAstra = payload.model.toLowerCase().includes("astra");
    const targetPath = isAstra ? "/v1/responses" : "/v1/chat/completions";
    const bodyObj = isAstra ? this.transformToResponsesPayload({ ...payload, stream: true }) : { ...payload, stream: true };
    const bodyStr = JSON.stringify(bodyObj);
    const headers = await this.getHeaders();

    try {
      yield* this.executeStreamingRequest(targetPath, bodyStr, headers, isAstra);
    } catch (err: any) {
      if (autoFallback && err.message?.includes("402") && payload.model !== "deepseek-v4-flash") {
        yield "\n[AgentRouter: Quota du modèle principal épuisé. Basculement automatique sur DeepSeek V4 Flash...]\n\n";
        const fallbackPayload = { ...payload, model: "deepseek-v4-flash" };
        yield* this.streamChat(fallbackPayload, false);
      } else {
        throw err;
      }
    }
  }

  private async *executeStreamingRequest(
    path: string,
    body: string,
    headers: Record<string, string>,
    isResponsesApi: boolean
  ): AsyncGenerator<string, void, unknown> {
    const options: https.RequestOptions = {
      hostname: BASE_HOST,
      port: 443,
      path,
      method: "POST",
      headers: {
        ...headers,
        "Content-Length": Buffer.byteLength(body),
      },
    };

    const streamQueue: { chunk?: string; done?: boolean; error?: Error }[] = [];
    let notifyResolver: (() => void) | null = null;

    const pushQueue = (item: { chunk?: string; done?: boolean; error?: Error }) => {
      streamQueue.push(item);
      if (notifyResolver) {
        notifyResolver();
        notifyResolver = null;
      }
    };

    const req = https.request(options, (res) => {
      if (res.statusCode && res.statusCode >= 400) {
        let errData = "";
        res.on("data", (d) => (errData += d));
        res.on("end", () => {
          let msg = `Erreur HTTP ${res.statusCode}`;
          try {
            const parsed = JSON.parse(errData);
            if (parsed.error?.message) msg += ` : ${parsed.error.message}`;
          } catch {
            if (errData) msg += ` : ${errData.slice(0, 100)}`;
          }
          pushQueue({ error: new Error(msg) });
        });
        return;
      }

      let buffer = "";
      res.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf-8");
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith("data:")) continue;
          const dataStr = trimmed.slice(5).trim();
          if (dataStr === "[DONE]") {
            pushQueue({ done: true });
            return;
          }

          try {
            const parsed = JSON.parse(dataStr);
            if (parsed.object === "billing.summary") continue;

            if (isResponsesApi) {
              // Format OpenAI Responses API (/v1/responses)
              if (parsed.type === "response.output_text.delta" && typeof parsed.delta === "string") {
                pushQueue({ chunk: parsed.delta });
              } else if (typeof parsed.delta === "string") {
                pushQueue({ chunk: parsed.delta });
              } else if (parsed.delta?.content) {
                pushQueue({ chunk: parsed.delta.content });
              } else if (parsed.delta?.value) {
                pushQueue({ chunk: parsed.delta.value });
              } else if (parsed.output) {
                for (const out of parsed.output) {
                  if (out.type === "message" && Array.isArray(out.content)) {
                    for (const c of out.content) {
                      if (c.text) pushQueue({ chunk: c.text });
                    }
                  }
                }
              }

              if (parsed.type === "response.done" || parsed.type === "response.completed") {
                pushQueue({ done: true });
                return;
              }
            } else {
              // Format OpenAI Chat Completions (/v1/chat/completions)
              const delta = parsed.choices?.[0]?.delta;
              if (delta) {
                if (delta.content) {
                  pushQueue({ chunk: delta.content });
                } else if (delta.reasoning_content) {
                  pushQueue({ chunk: delta.reasoning_content });
                }
              }
            }
          } catch {
            // Ignore parse errors sur frames incomplètes
          }
        }
      });

      res.on("end", () => {
        pushQueue({ done: true });
      });

      res.on("error", (err) => {
        pushQueue({ error: err });
      });
    });

    req.on("error", (err) => {
      pushQueue({ error: err });
    });

    req.write(body);
    req.end();

    while (true) {
      if (streamQueue.length === 0) {
        await new Promise<void>((resolve) => {
          notifyResolver = resolve;
        });
      }

      while (streamQueue.length > 0) {
        const item = streamQueue.shift()!;
        if (item.error) throw item.error;
        if (item.chunk) yield item.chunk;
        if (item.done) return;
      }
    }
  }

  public async checkQuota(model: SupportedModel): Promise<{ available: boolean; message: string }> {
    const isAstra = model.toLowerCase().includes("astra");
    const targetPath = isAstra ? "/v1/responses" : "/v1/chat/completions";
    const bodyObj = isAstra
      ? { model, input: "ping", max_output_tokens: 16 }
      : { model, messages: [{ role: "user", content: "ping" }], max_tokens: 5 };

    const bodyStr = JSON.stringify(bodyObj);
    const headers = await this.getHeaders();

    return new Promise((resolve) => {
      const options: https.RequestOptions = {
        hostname: BASE_HOST,
        port: 443,
        path: targetPath,
        method: "POST",
        headers: {
          ...headers,
          "Content-Length": Buffer.byteLength(bodyStr),
        },
      };

      const req = https.request(options, (res) => {
        let raw = "";
        res.on("data", (d) => (raw += d));
        res.on("end", () => {
          if (res.statusCode === 200) {
            resolve({ available: true, message: "Disponible (200 OK)" });
          } else if (res.statusCode === 402) {
            resolve({ available: false, message: "Quota épuisé (402)" });
          } else {
            resolve({ available: false, message: `Code HTTP ${res.statusCode}` });
          }
        });
      });

      req.on("error", (err) => {
        resolve({ available: false, message: `Erreur réseau : ${err.message}` });
      });

      req.setTimeout(10000, () => {
        req.destroy();
        resolve({ available: false, message: "Délai d'attente dépassé (timeout)" });
      });

      req.write(bodyStr);
      req.end();
    });
  }

  public async checkIn(): Promise<{ success: boolean; message: string }> {
    const headers = await this.getHeaders();
    return new Promise((resolve) => {
      const options: https.RequestOptions = {
        hostname: BASE_HOST,
        port: 443,
        path: "/api/user/checkin",
        method: "POST",
        headers,
      };

      const req = https.request(options, (res) => {
        let raw = "";
        res.on("data", (d) => (raw += d));
        res.on("end", () => {
          if (res.statusCode === 200) {
            try {
              const data = JSON.parse(raw);
              const bonus = data.bonus || 25;
              resolve({ success: true, message: `Check-in réussi : +${bonus} $ ajoutés à ton solde.` });
            } catch {
              resolve({ success: true, message: "Check-in validé avec succès." });
            }
          } else {
            resolve({ success: false, message: `Check-in indisponible ou déjà effectué aujourd'hui (${res.statusCode}).` });
          }
        });
      });

      req.on("error", (err) => {
        resolve({ success: false, message: `Erreur lors du check-in : ${err.message}` });
      });

      req.end();
    });
  }
}
