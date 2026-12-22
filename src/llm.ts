/** Minimal OpenAI-compatible chat client (works with Gemini, Groq, OpenRouter, OpenAI…). */
export interface ChatMsg { role: "system" | "user" | "assistant" | "tool"; content: string | null; tool_calls?: ToolCall[]; tool_call_id?: string }
export interface ToolCall { id: string; type: "function"; function: { name: string; arguments: string } }
export interface ToolDef { type: "function"; function: { name: string; description: string; parameters: unknown } }
export interface LlmResult { message: ChatMsg; usage: { prompt: number; completion: number } }
export interface Llm { chat(messages: ChatMsg[], tools: ToolDef[]): Promise<LlmResult> }

export function openAiCompatible(cfg = {
  baseUrl: process.env.LLM_BASE_URL ?? "", apiKey: process.env.LLM_API_KEY ?? "", model: process.env.LLM_MODEL ?? "",
}): Llm {
  if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) throw new Error("Set LLM_BASE_URL, LLM_API_KEY and LLM_MODEL (see .env.example)");
  return {
    async chat(messages, tools) {
      for (let attempt = 0; ; attempt++) {
        const r = await fetch(cfg.baseUrl.replace(/\/$/, "") + "/chat/completions", {
          method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
          body: JSON.stringify({ model: cfg.model, messages, tools, tool_choice: "auto", temperature: 0 }),
        });
        if ((r.status === 429 || r.status >= 500) && attempt < 3) { await new Promise((x) => setTimeout(x, 1500 * (attempt + 1))); continue; }
        if (!r.ok) throw new Error(`LLM ${r.status}: ${(await r.text()).slice(0, 300)}`);
        const j: any = await r.json();
        return { message: j.choices[0].message, usage: { prompt: j.usage?.prompt_tokens ?? 0, completion: j.usage?.completion_tokens ?? 0 } };
      }
    },
  };
}
