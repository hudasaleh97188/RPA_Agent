import { BrowserSession } from './browser.js';
import { chat, type ChatMessage, type ToolDef } from './llm.js';
import { makeValidator, toJsonSchema } from './schema.js';

export interface RunInput {
  url: string;
  /** JSON Schema, or an example of the desired output. */
  outputSchema: unknown;
  instructions?: string;
  credentials?: { username?: string; password?: string; loginUrl?: string };
  model?: string;
  maxSteps?: number;
}

export type AgentEvent =
  | { type: 'status'; message: string }
  | { type: 'thought'; text: string }
  | { type: 'tool_call'; step: number; name: string; args: unknown }
  | { type: 'tool_result'; step: number; name: string; text: string; isError: boolean }
  | { type: 'result'; data: unknown; model: string; steps: number }
  | { type: 'error'; message: string };

const SUBMIT = 'submit_result';
const GIVE_UP = 'give_up';
const MAX_TOOL_CHARS = 30_000;
const KEEP_FULL_RESULTS = 2;
const PLACEHOLDERS = { username: '{{USERNAME}}', password: '{{PASSWORD}}' } as const;

export async function runAgent(input: RunInput, emit: (e: AgentEvent) => void, signal?: AbortSignal): Promise<unknown> {
  const schema = toJsonSchema(input.outputSchema);
  const validate = makeValidator(schema);
  const model = input.model?.trim() || process.env.OPENROUTER_MODEL || 'openrouter/free';
  const maxSteps = input.maxSteps || Number(process.env.MAX_STEPS) || 40;
  const creds = input.credentials ?? {};
  const secrets: Array<[string, string]> = [];
  if (creds.username) secrets.push([creds.username, PLACEHOLDERS.username]);
  if (creds.password) secrets.push([creds.password, PLACEHOLDERS.password]);

  const browser = new BrowserSession();
  emit({ type: 'status', message: 'Starting browser (Playwright MCP)…' });
  try {
    const browserTools = await browser.start();
    const tools: ToolDef[] = [
      ...browserTools.map((t) => ({
        type: 'function' as const,
        function: { name: t.name, description: t.description, parameters: t.inputSchema },
      })),
      {
        type: 'function',
        function: {
          name: SUBMIT,
          description:
            'Submit the final extracted data. Call this exactly once, when you have everything. `result` MUST match the required output schema.',
          parameters: { type: 'object', properties: { result: schema }, required: ['result'] },
        },
      },
      {
        type: 'function',
        function: {
          name: GIVE_UP,
          description: 'Stop because the task is impossible (e.g. login rejected, page unavailable, data does not exist).',
          parameters: { type: 'object', properties: { reason: { type: 'string' } }, required: ['reason'] },
        },
      },
    ];

    const messages: ChatMessage[] = [
      { role: 'system', content: systemPrompt(schema, Boolean(creds.username || creds.password)) },
      { role: 'user', content: userPrompt(input) },
    ];

    let usedModel = model;
    let nudges = 0;

    for (let step = 1; step <= maxSteps; step++) {
      if (signal?.aborted) throw new Error('Run cancelled');
      emit({ type: 'status', message: `Step ${step}/${maxSteps}: thinking…` });
      compactHistory(messages);
      const { message, model: served } = await chat({ model, messages, tools, signal });
      usedModel = served;
      messages.push({ role: 'assistant', content: message.content ?? null, tool_calls: message.tool_calls });
      if (message.content?.trim()) emit({ type: 'thought', text: redact(message.content, secrets) });

      const calls = message.tool_calls ?? [];
      if (calls.length === 0) {
        // Some models answer in plain text instead of calling submit_result; accept it if it is valid JSON for the schema.
        const parsed = extractJson(message.content ?? '');
        if (parsed !== undefined && validate(parsed) === null) {
          emit({ type: 'result', data: parsed, model: usedModel, steps: step });
          return parsed;
        }
        if (++nudges > 3) throw new Error('The model stopped calling tools. Try again or pick a different model.');
        messages.push({
          role: 'user',
          content: `You must call a tool. Use the browser_* tools to continue, or call ${SUBMIT} with the final data.`,
        });
        continue;
      }
      nudges = 0;

      let final: { data: unknown } | undefined;
      for (const call of calls) {
        const name = call.function.name;
        let args: Record<string, unknown>;
        try {
          args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
        } catch {
          messages.push({ role: 'tool', tool_call_id: call.id, content: 'Error: arguments were not valid JSON. Retry.' });
          continue;
        }
        emit({ type: 'tool_call', step, name, args: redactDeep(args, secrets) });

        if (name === SUBMIT) {
          let data = args.result;
          if (typeof data === 'string') data = extractJson(data) ?? data;
          const errors = validate(data);
          if (errors) {
            const text = `Result does not match the schema:\n${errors}\nFix it and call ${SUBMIT} again.`;
            emit({ type: 'tool_result', step, name, text, isError: true });
            messages.push({ role: 'tool', tool_call_id: call.id, content: text });
          } else {
            final = { data };
            messages.push({ role: 'tool', tool_call_id: call.id, content: 'Accepted.' });
          }
          continue;
        }
        if (name === GIVE_UP) {
          throw new Error(`Agent gave up: ${String(args.reason ?? 'no reason given')}`);
        }

        const { text, isError } = await browser.call(name, substituteSecrets(args, creds));
        const safe = truncate(redact(text, secrets));
        emit({ type: 'tool_result', step, name, text: safe, isError });
        messages.push({ role: 'tool', tool_call_id: call.id, content: safe });
      }

      if (final) {
        emit({ type: 'result', data: final.data, model: usedModel, steps: step });
        return final.data;
      }
    }
    throw new Error(`Reached the step limit (${maxSteps}) without a result.`);
  } finally {
    await browser.close();
  }
}

function systemPrompt(schema: unknown, hasCreds: boolean): string {
  return [
    'You are an RPA (robotic process automation) agent that controls a real web browser through tools.',
    'Your job: navigate the website, perform any steps needed, and extract data that matches the required output schema.',
    '',
    'How to work:',
    '- Start by navigating to the start URL with browser_navigate. Tool results include an accessibility snapshot of the page.',
    '- Elements in snapshots have refs like [ref=e12]. Use that ref (e.g. "e12") to target elements in click/type/select tools, as described in each tool\'s parameters.',
    '- Call browser_snapshot whenever you need a fresh view of the page. Use browser_find to search large pages for text.',
    '- Close cookie banners or popups if they block you. Paginate or scroll if the data requires it.',
    '- Only extract data you actually saw on the page. Never invent values; use null or empty values when the schema allows it.',
    `- When done, call ${SUBMIT} with { "result": <data> }. If the task is impossible, call ${GIVE_UP}.`,
    '- Be efficient: do not repeat identical actions.',
    hasCreds
      ? `\nSign-in: when you need to log in, type the literal placeholders ${PLACEHOLDERS.username} and ${PLACEHOLDERS.password} into the fields. They are replaced with the real credentials automatically. Never ask for the real values.`
      : '',
    '',
    'Required output JSON Schema:',
    JSON.stringify(schema, null, 2),
  ].join('\n');
}

function userPrompt(input: RunInput): string {
  const parts = [`Start URL: ${input.url}`];
  const creds = input.credentials;
  if (creds?.username || creds?.password) {
    parts.push(
      `Sign-in credentials are available (username: ${PLACEHOLDERS.username}, password: ${PLACEHOLDERS.password}).` +
        (creds.loginUrl ? ` Login page: ${creds.loginUrl}` : ' Log in if the site requires it.'),
    );
  }
  parts.push(input.instructions?.trim() ? `Instructions:\n${input.instructions.trim()}` : 'Instructions: extract the data described by the output schema.');
  return parts.join('\n\n');
}

/** Replace {{USERNAME}}/{{PASSWORD}} placeholders in tool args with real values, right before they reach the browser. */
function substituteSecrets(value: unknown, creds: RunInput['credentials'] & object): any {
  if (typeof value === 'string') {
    return value
      .replaceAll(PLACEHOLDERS.username, creds.username ?? '')
      .replaceAll(PLACEHOLDERS.password, creds.password ?? '');
  }
  if (Array.isArray(value)) return value.map((v) => substituteSecrets(v, creds));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substituteSecrets(v, creds)]));
  }
  return value;
}

/** Keep real credentials out of the LLM context and the UI log. */
function redact(text: string, secrets: Array<[string, string]>): string {
  return secrets.reduce((t, [secret, placeholder]) => (secret.length >= 3 ? t.replaceAll(secret, placeholder) : t), text);
}

function redactDeep(value: unknown, secrets: Array<[string, string]>): unknown {
  return JSON.parse(redact(JSON.stringify(value), secrets));
}

function truncate(text: string): string {
  return text.length > MAX_TOOL_CHARS ? `${text.slice(0, MAX_TOOL_CHARS)}\n… [truncated ${text.length - MAX_TOOL_CHARS} chars; use browser_find to search the page]` : text;
}

/** Page snapshots are large; shrink all but the most recent tool results so free models with small context windows cope. */
function compactHistory(messages: ChatMessage[]): void {
  const toolIdx = messages.flatMap((m, i) => (m.role === 'tool' ? [i] : []));
  for (const i of toolIdx.slice(0, -KEEP_FULL_RESULTS)) {
    const m = messages[i] as Extract<ChatMessage, { role: 'tool' }>;
    if (m.content.length > 1500) {
      m.content = `${m.content.slice(0, 600)}\n… [older page state removed; call browser_snapshot for the current page]`;
    }
  }
}

function extractJson(text: string): unknown {
  const candidates = [text, text.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1], text.match(/[[{][\s\S]*[\]}]/)?.[0]];
  for (const c of candidates) {
    if (!c) continue;
    try {
      return JSON.parse(c.trim());
    } catch {
      // try next candidate
    }
  }
  return undefined;
}
