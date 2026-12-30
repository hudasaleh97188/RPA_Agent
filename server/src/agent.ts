import { createBackend, isBackendName, type BackendName, type BrowserBackend, type BrowserTool } from './backends/index.js';
import { chat, type ChatMessage, type ToolDef } from './llm.js';
import { runChecks, type Check } from './checks.js';
import { buildTrace, canonical, fileTraceStore, parseToolJson, resolveLocator, traceKey, type Trace, type TraceStep, type TraceStore } from './replay.js';
import { fitToSchema, makeValidator, toJsonSchema } from './schema.js';

export interface RunInput {
  url: string;
  /** JSON Schema, or an example of the desired output. */
  outputSchema: unknown;
  instructions?: string;
  credentials?: { username?: string; password?: string; loginUrl?: string };
  model?: string;
  maxSteps?: number;
  /** Browser backend. Default: BROWSER_BACKEND env, else agent-browser. */
  backend?: BackendName;
  /** Replay a recorded run with no LLM when possible. Default: on, unless RPA_REPLAY=off. */
  replay?: boolean;
  /** Business checks on the result (e.g. applied filter values), enforced on LLM runs and replays. */
  checks?: Check[];
  /** Where recorded traces are loaded from and saved to. Default: files in RPA_CACHE_DIR. */
  traces?: TraceStore;
}

export interface RunUsage {
  backend: BackendName;
  replayed: boolean;
  llmCalls: number;
  promptTokens: number;
  completionTokens: number;
  /** Tokens spent by the backend's own LLM (Stagehand). */
  innerPromptTokens: number;
  innerCompletionTokens: number;
  totalTokens: number;
  cost?: number;
}

export type AgentEvent =
  | { type: 'status'; message: string }
  | { type: 'thought'; text: string }
  | { type: 'tool_call'; step: number; name: string; args: unknown }
  | { type: 'tool_result'; step: number; name: string; text: string; isError: boolean }
  | { type: 'usage'; step: number; promptTokens: number; completionTokens: number }
  | { type: 'result'; data: unknown; model: string; steps: number; usage: RunUsage }
  | { type: 'error'; message: string };

export const SUBMIT = 'submit_result';
export const GIVE_UP = 'give_up';
const MAX_TOOL_CHARS = 30_000;
const KEEP_FULL_RESULTS = 2;
const PLACEHOLDERS = { username: '{{USERNAME}}', password: '{{PASSWORD}}' } as const;
const EVAL_TOOLS = new Set(['browser_evaluate', 'browser_eval']);

export function resolveBackend(name?: unknown): BackendName {
  if (isBackendName(name)) return name;
  if (isBackendName(process.env.BROWSER_BACKEND)) return process.env.BROWSER_BACKEND;
  return 'agent-browser';
}

export async function runAgent(input: RunInput, emit: (e: AgentEvent) => void, signal?: AbortSignal): Promise<unknown> {
  const schema = toJsonSchema(input.outputSchema);
  const validateSchema = makeValidator(schema);
  const validate = (d: unknown) => validateSchema(d) ?? runChecks(d, input.checks);
  const fit = (d: unknown) => fitToSchema(d, schema);
  const model = input.model?.trim() || process.env.OPENROUTER_MODEL || 'openrouter/free';
  const maxSteps = input.maxSteps || Number(process.env.MAX_STEPS) || 40;
  const backendName = resolveBackend(input.backend);
  const creds = input.credentials ?? {};
  const secrets: Array<[string, string]> = [];
  if (creds.username) secrets.push([creds.username, PLACEHOLDERS.username]);
  if (creds.password) secrets.push([creds.password, PLACEHOLDERS.password]);

  const usage: RunUsage = {
    backend: backendName,
    replayed: false,
    llmCalls: 0,
    promptTokens: 0,
    completionTokens: 0,
    innerPromptTokens: 0,
    innerCompletionTokens: 0,
    totalTokens: 0,
  };

  // 1. Replay a recorded run with no LLM at all.
  const replayOn = (input.replay ?? process.env.RPA_REPLAY !== 'off') && backendName !== 'stagehand';
  const traces = input.traces ?? fileTraceStore;
  const key = traceKey(backendName, input.url, input.instructions, { schema, checks: input.checks ?? [] });
  if (replayOn) {
    const trace = await traces.load(key);
    if (trace) {
      emit({ type: 'status', message: `Replaying ${trace.steps.length + 1} recorded steps with no LLM…` });
      const data = await replay(trace, backendName, creds, validate, fit, secrets, emit);
      if (data !== undefined) {
        usage.replayed = true;
        emit({ type: 'result', data, model: 'none (replay)', steps: 0, usage });
        return data;
      }
      emit({ type: 'status', message: 'Replay failed (the page probably changed). Running the LLM and re-recording…' });
      await traces.delete(key);
    }
  }

  // 2. Normal LLM-driven run.
  const browser = createBackend(backendName);
  browser.setSecrets?.(creds, input.url);
  emit({ type: 'status', message: `Starting browser (${backendName})…` });
  try {
    const browserTools = await browser.start();
    const tools = buildTools(browserTools, schema);
    const canReplay = replayOn && browserTools.some((t) => EVAL_TOOLS.has(t.name));
    const messages: ChatMessage[] = [
      { role: 'system', content: systemPrompt(schema, Boolean(creds.username || creds.password), backendName, canReplay, input.checks) },
      { role: 'user', content: userPrompt(input) },
    ];
    const calls: Array<TraceStep & { output: string; isError: boolean }> = [];
    /** What the last successful browser_eval returned; submit_result {use_last_eval} sends it unchanged. */
    let lastEval: unknown;
    /** A valid result the model typed by hand, held while it is asked once to extract it with browser_eval. */
    let provisional: { data: unknown } | undefined;

    let usedModel = model;
    let nudges = 0;

    for (let step = 1; step <= maxSteps; step++) {
      if (signal?.aborted) throw new Error('Run cancelled');
      emit({ type: 'status', message: `Step ${step}/${maxSteps}: thinking…` });
      compactHistory(messages);
      const { message, model: served, usage: u } = await chat({ model, messages, tools, signal });
      usedModel = served;
      usage.llmCalls++;
      usage.promptTokens += u.promptTokens;
      usage.completionTokens += u.completionTokens;
      if (u.cost !== undefined) usage.cost = (usage.cost ?? 0) + u.cost;
      emit({ type: 'usage', step, promptTokens: u.promptTokens, completionTokens: u.completionTokens });

      messages.push({ role: 'assistant', content: message.content ?? null, tool_calls: message.tool_calls });
      if (message.content?.trim()) emit({ type: 'thought', text: redact(message.content, secrets) });

      const toolCalls = message.tool_calls ?? [];
      if (toolCalls.length === 0) {
        // Some models answer in plain text instead of calling submit_result; accept it if it is valid JSON for the schema.
        const parsed = extractJson(message.content ?? '');
        if (parsed !== undefined && validate(parsed) === null) {
          return await finish(parsed, step);
        }
        if (++nudges > 3 && provisional) return await finish(provisional.data, step);
        if (++nudges > 3) throw new Error('The model stopped calling tools. Try again or pick a different model.');
        messages.push({
          role: 'user',
          content: `You must call a tool. Use the browser_* tools to continue, or call ${SUBMIT} with the final data.`,
        });
        continue;
      }
      nudges = 0;

      let final: { data: unknown } | undefined;
      for (const call of toolCalls) {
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
          if (args.use_last_eval === true || (data === undefined && lastEval !== undefined)) {
            // Take the data straight from the page instead of letting the model retype it: retyping is slow on
            // small models and is where they miscopy values.
            if (lastEval === undefined) {
              const text = `There is no successful browser_eval result to submit yet. Run one, or pass "result".`;
              emit({ type: 'tool_result', step, name, text, isError: true });
              messages.push({ role: 'tool', tool_call_id: call.id, content: text });
              continue;
            }
            data = lastEval;
          }
          if (typeof data === 'string') data = extractJson(data) ?? data;
          const errors = validate(data);
          if (errors) {
            const text = `Result does not match the schema or the checks:\n${errors}\nFix it and call ${SUBMIT} again.`;
            emit({ type: 'tool_result', step, name, text, isError: true });
            messages.push({ role: 'tool', tool_call_id: call.id, content: text });
          } else if (canReplay && !provisional && (lastEval === undefined || canonical(data) !== canonical(lastEval))) {
            // Typed by hand, so nothing deterministic to replay: every scheduled run would need the LLM.
            // Ask once for an eval; if the model cannot, the held result is used, so this never makes a run worse.
            provisional = { data };
            const text =
              `Result is valid and held. To let this job run next time without an LLM, extract the same data with ONE browser_eval ` +
              `that returns JSON in the schema's shape, then call ${SUBMIT} with { "use_last_eval": true }. ` +
              `If you cannot, call ${SUBMIT} again with the same result.`;
            emit({ type: 'tool_result', step, name, text, isError: false });
            messages.push({ role: 'tool', tool_call_id: call.id, content: text });
          } else {
            final = { data };
            messages.push({ role: 'tool', tool_call_id: call.id, content: 'Accepted.' });
          }
          continue;
        }
        if (name === GIVE_UP) {
          if (provisional) return await finish(provisional.data, step);
          throw new Error(`Agent gave up: ${String(args.reason ?? 'no reason given')}`);
        }

        const out = await browser.call(name, browser.setSecrets ? args : substituteSecrets(args, creds));
        const clean = redact(out.text, secrets);
        calls.push({ name, args, output: clean, isError: out.isError });
        if (EVAL_TOOLS.has(name) && !out.isError) {
          const parsed = parseToolJson(clean);
          if (parsed !== undefined) lastEval = fit(parsed);
        }
        const safe = truncate(clean);
        emit({ type: 'tool_result', step, name, text: safe, isError: out.isError });
        messages.push({ role: 'tool', tool_call_id: call.id, content: safe });
      }

      if (final) return await finish(final.data, step);
    }
    if (provisional) return await finish(provisional.data, maxSteps);
    throw new Error(`Reached the step limit (${maxSteps}) without a result.`);

    async function finish(data: unknown, steps: number): Promise<unknown> {
      const inner = await browser.innerUsage?.();
      if (inner) {
        usage.innerPromptTokens = inner.promptTokens;
        usage.innerCompletionTokens = inner.completionTokens;
      }
      usage.totalTokens = usage.promptTokens + usage.completionTokens + usage.innerPromptTokens + usage.innerCompletionTokens;
      if (canReplay) {
        const trace = buildTrace({ key, backend: backendName, url: input.url }, calls, data, fit);
        if (trace) {
          await traces.save(trace);
          emit({ type: 'status', message: 'Recorded this run: the next identical run replays with no LLM.' });
        }
      }
      emit({ type: 'result', data, model: usedModel, steps, usage });
      return data;
    }
  } finally {
    await browser.close();
  }
}

async function replay(
  trace: Trace,
  backendName: BackendName,
  creds: NonNullable<RunInput['credentials']>,
  validate: (d: unknown) => string | null,
  fit: (d: unknown) => unknown,
  secrets: Array<[string, string]>,
  emit: (e: AgentEvent) => void,
): Promise<unknown> {
  const browser: BrowserBackend = createBackend(backendName);
  browser.setSecrets?.(creds, trace.url);
  try {
    await browser.start();
    for (const s of [...trace.steps, trace.extract]) {
      let args = s.args;
      if (s.locator) {
        // Find the element again by role + name: refs are renumbered when the page changes,
        // and a stale ref could silently click the wrong button or filter.
        const snap = await browser.call('browser_snapshot', {});
        const ref = snap.isError ? null : resolveLocator(snap.text, s.locator);
        if (!ref) {
          emit({ type: 'status', message: `Replay stopped: ${s.locator.role} "${s.locator.name}" is no longer on the page.` });
          return undefined;
        }
        args = { ...args, [s.locator.arg]: `${s.locator.prefix}${ref}` };
      }
      emit({ type: 'tool_call', step: 0, name: s.name, args });
      const out = await browser.call(s.name, browser.setSecrets ? args : substituteSecrets(args, creds));
      if (out.isError) {
        emit({ type: 'tool_result', step: 0, name: s.name, text: truncate(redact(out.text, secrets)), isError: true });
        return undefined;
      }
      if (s === trace.extract) {
        const parsed = parseToolJson(out.text);
        const data = parsed === undefined ? undefined : fit(parsed);
        const problem = data === undefined ? 'no JSON returned' : (validate(data) ?? (isEmpty(data) ? 'empty result' : null));
        if (problem) {
          emit({ type: 'status', message: `Replay result rejected: ${problem}` });
          return undefined;
        }
        return data;
      }
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    await browser.close();
  }
}

/** Browser tools plus submit_result (parameters = the user's schema) and give_up. */
export function buildTools(browserTools: BrowserTool[], schema: unknown): ToolDef[] {
  return [
    ...browserTools.map((t) => ({
      type: 'function' as const,
      function: { name: t.name, description: t.description, parameters: t.inputSchema },
    })),
    {
      type: 'function',
      function: {
        name: SUBMIT,
        description:
          'Submit the final extracted data. Call this exactly once, when you have everything. Either pass `result` (MUST match the required output schema) or set `use_last_eval: true` to submit what your last browser_eval returned.',
        parameters: {
          type: 'object',
          properties: {
            result: schema,
            use_last_eval: {
              type: 'boolean',
              description: 'true = submit exactly what your last browser_eval returned, instead of retyping it in "result". Preferred for tables and lists.',
            },
          },
        },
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
}

const BACKEND_HINTS: Record<BackendName, string[]> = {
  'mcp-full': mcpHints(),
  'mcp-curated': mcpHints(),
  'mcp-minimal': mcpHints(),
  'agent-browser': [
    '- Start with browser_navigate. Results list interactive elements with refs like [ref=e12]; pass them as "@e12".',
    '- After a click or fill you get only what changed. Call browser_snapshot for the full list of interactive elements.',
    '- Page text and tables are not in the default snapshot. Read them with browser_snapshot {selector} or, better, browser_eval.',
  ],
  stagehand: [
    '- Start with browser_navigate. Then describe each action in plain words with browser_act (one action per call).',
    '- Use browser_extract to read data from the page, and browser_observe when you are unsure what is clickable.',
  ],
};

function mcpHints(): string[] {
  return [
    '- Start by navigating to the start URL with browser_navigate. Tool results include an accessibility snapshot of the page.',
    '- Elements in snapshots have refs like [ref=e12]. Use that ref (e.g. "e12") to target elements in click/type/select tools, as described in each tool\'s parameters.',
    '- Call browser_snapshot whenever you need a fresh view of the page. Use browser_find, if available, to search large pages for text.',
  ];
}

export function systemPrompt(schema: unknown, hasCreds: boolean, backend: BackendName = 'agent-browser', canReplay = false, checks?: Check[]): string {
  return [
    'You are an RPA (robotic process automation) agent that controls a real web browser through tools.',
    'Your job: navigate the website, perform any steps needed, and extract data that matches the required output schema.',
    '',
    'How to work:',
    ...BACKEND_HINTS[backend],
    '- Close cookie banners or popups if they block you. Paginate or scroll if the data requires it.',
    '- Only extract data you actually saw on the page. Never invent values; use null or empty values when the schema allows it.',
    canReplay
      ? '- For tables and lists, extract with ONE JavaScript eval call that returns JSON exactly matching the schema, then call ' + SUBMIT + ' with { "use_last_eval": true } instead of retyping the data. This is faster, avoids copying mistakes and lets the next run replay without an LLM.'
      : '- For tables and lists, prefer one JavaScript eval call that returns JSON matching the schema, then call ' + SUBMIT + ' with { "use_last_eval": true }.',
    `- When done, call ${SUBMIT} with { "result": <data> }. If the task is impossible, call ${GIVE_UP}.`,
    '- Be efficient: do not repeat identical actions.',
    hasCreds
      ? `\nSign-in: when you need to log in, type the literal placeholders ${PLACEHOLDERS.username} and ${PLACEHOLDERS.password} into the fields. They are replaced with the real credentials automatically. Never ask for the real values.`
      : '',
    checks?.length ? `\nThe result must also pass these checks (include the values that prove them, e.g. the filters you applied):\n${JSON.stringify(checks)}` : '',
    '',
    'Required output JSON Schema:',
    JSON.stringify(schema, null, 2),
  ]
    .filter((l) => l !== '')
    .join('\n');
}

export function userPrompt(input: RunInput): string {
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

export function truncate(text: string): string {
  return text.length > MAX_TOOL_CHARS ? `${text.slice(0, MAX_TOOL_CHARS)}\n… [truncated ${text.length - MAX_TOOL_CHARS} chars; use browser_find to search the page]` : text;
}

/** Page snapshots are large; shrink all but the most recent tool results so free models with small context windows cope. */
export function compactHistory(messages: ChatMessage[]): void {
  const toolIdx = messages.flatMap((m, i) => (m.role === 'tool' ? [i] : []));
  for (const i of toolIdx.slice(0, -KEEP_FULL_RESULTS)) {
    const m = messages[i] as Extract<ChatMessage, { role: 'tool' }>;
    if (m.content.length > 1500) {
      m.content = `${m.content.slice(0, 600)}\n… [older page state removed; call browser_snapshot for the current page]`;
    }
  }
}

/** An empty result usually means a replay hit a changed page; treat it as a failure rather than "no data". */
function isEmpty(data: unknown): boolean {
  if (data === null || data === undefined) return true;
  if (Array.isArray(data)) return data.length === 0;
  if (typeof data === 'object') {
    const vals = Object.values(data as object);
    return vals.length === 0 || vals.every((v) => v === null || (Array.isArray(v) && v.length === 0));
  }
  return false;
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
