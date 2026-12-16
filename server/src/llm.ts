/** Minimal OpenRouter (OpenAI-compatible) chat completions client with tool calling. */

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ToolDef {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  /** USD, when the provider reports it (OpenRouter does). */
  cost?: number;
}

export interface ChatResult {
  message: { content: string | null; tool_calls?: ToolCall[] };
  model: string;
  usage: Usage;
}

const ENDPOINT = `${process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1'}/chat/completions`;

export async function chat(opts: {
  model: string;
  messages: ChatMessage[];
  tools: ToolDef[];
  signal?: AbortSignal;
}): Promise<ChatResult> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error('OPENROUTER_API_KEY is not set. Copy .env.example to .env and add your key.');

  const body = JSON.stringify({
    model: opts.model,
    messages: opts.messages,
    tools: opts.tools,
    tool_choice: 'auto',
    temperature: 0.1,
  });

  // Free models are rate limited and occasionally flaky; retry transient failures with backoff.
  let lastError: Error | undefined;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt > 0) await sleep(2000 * 2 ** (attempt - 1), opts.signal);
    let res: Response;
    try {
      res = await fetch(ENDPOINT, {
        method: 'POST',
        signal: opts.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://github.com/hudasaleh97188/rpa_agent',
          'X-Title': 'RPA Agent',
        },
        body,
      });
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      lastError = err as Error;
      continue;
    }
    const text = await res.text();
    if (res.status === 429 || res.status >= 500) {
      lastError = new Error(`OpenRouter ${res.status}: ${text.slice(0, 300)}`);
      continue;
    }
    if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${text.slice(0, 500)}`);
    const json = JSON.parse(text);
    if (json.error) {
      lastError = new Error(`OpenRouter error: ${JSON.stringify(json.error).slice(0, 300)}`);
      continue;
    }
    const message = json.choices?.[0]?.message;
    if (!message) {
      lastError = new Error(`OpenRouter returned no choices: ${text.slice(0, 300)}`);
      continue;
    }
    const u = json.usage ?? {};
    return {
      message,
      model: json.model ?? opts.model,
      usage: { promptTokens: u.prompt_tokens ?? 0, completionTokens: u.completion_tokens ?? 0, cost: u.cost },
    };
  }
  throw lastError ?? new Error('OpenRouter request failed');
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new Error('aborted'));
    });
  });
}
