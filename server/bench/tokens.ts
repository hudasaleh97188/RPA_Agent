/**
 * Offline token benchmark: same task, every backend, real browser, no API key needed.
 *
 *   npm run bench -w server
 *
 * Task (bench/site/index.html, an FAO-style page served locally): accept the cookie banner, open the
 * "Monthly" tab, return all 24 monthly rows (month + 6 indices).
 *
 * Each backend runs the real browser tools along a fixed, sensible tool-call path (what a good model would do).
 * At every LLM turn we rebuild the exact request this agent would send (system prompt, tool schemas,
 * compacted history) and count tokens with o200k_base. The model's choices are scripted; everything it would
 * read is real tool output. Stagehand's own LLM calls go to a local mock endpoint that records their size.
 * Replay rows run the real agent (runAgent) with no API key, which proves no LLM call happened.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getEncoding } from 'js-tiktoken';
import { buildTools, compactHistory, runAgent, SUBMIT, systemPrompt, truncate, userPrompt, type RunInput } from '../src/agent.js';
import { createBackend, type BackendName, type BrowserBackend } from '../src/backends/index.js';
import type { ChatMessage, ToolDef } from '../src/llm.js';
import { buildTrace, parseToolJson, saveTrace, traceKey, type TraceStep } from '../src/replay.js';
import { toJsonSchema } from '../src/schema.js';

process.env.NO_PROXY = [process.env.NO_PROXY, 'localhost', '127.0.0.1'].filter(Boolean).join(',');
const here = path.dirname(fileURLToPath(import.meta.url));
const enc = getEncoding('o200k_base');
const tok = (s: string) => enc.encode(s).length;
/** Key-order-insensitive equality (agent-browser returns object keys sorted). */
const same = (a: unknown, b: unknown) => canon(a) === canon(b);
const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => p.localeCompare(q))) : x));

// ---------- fixture ----------
const html = fs.readFileSync(path.join(here, 'site/index.html'), 'utf8');
const ROWS = JSON.parse(html.match(/const ROWS=(\[[\s\S]*?\]);/)![1]) as string[][];
const EXPECTED = {
  rows: ROWS.map((r) => ({
    month: r[0],
    food_price_index: +r[1],
    meat: +r[2],
    dairy: +r[3],
    cereals: +r[4],
    vegetable_oils: +r[5],
    sugar: +r[6],
  })),
};
const SCHEMA_EXAMPLE = { rows: [{ month: '', food_price_index: 0, meat: 0, dairy: 0, cereals: 0, vegetable_oils: 0, sugar: 0 }] };
const INSTRUCTIONS = 'Accept cookies, open the Monthly tab and return every monthly row.';
const EXTRACT_JS = `() => ({ rows: [...document.querySelectorAll('#mt tbody tr')].map(tr => { const c = [...tr.cells].map(td => td.textContent.trim()); return { month: c[0], food_price_index: +c[1], meat: +c[2], dairy: +c[3], cereals: +c[4], vegetable_oils: +c[5], sugar: +c[6] }; }) })`;

const site = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
});

// ---------- request accounting (mirrors agent.ts) ----------
interface Turn {
  prompt: number;
  completion: number;
}
interface Row {
  approach: string;
  tools: number;
  toolSchemaTokens: number;
  turns: Turn[];
  biggestObservation: number;
  innerPrompt: number;
  innerCompletion: number;
  innerCalls: number;
  correct: boolean | null;
  note: string;
}

function promptTokens(tools: ToolDef[], messages: ChatMessage[]): number {
  let n = tok(JSON.stringify(tools));
  for (const m of messages) {
    n += 4; // per-message framing
    if (m.content) n += tok(m.content);
    if (m.role === 'assistant' && m.tool_calls) n += tok(JSON.stringify(m.tool_calls));
  }
  return n;
}

/** Drives one backend along a scripted path, building the same messages the agent would. */
class Episode {
  messages: ChatMessage[];
  turns: Turn[] = [];
  biggest = 0;
  calls: Array<TraceStep & { output: string; isError: boolean }> = [];
  private id = 0;
  constructor(
    public backend: BrowserBackend,
    public tools: ToolDef[],
    name: BackendName,
    canReplay: boolean,
    input: RunInput,
  ) {
    this.messages = [
      { role: 'system', content: systemPrompt(toJsonSchema(SCHEMA_EXAMPLE), false, name, canReplay) },
      { role: 'user', content: userPrompt(input) },
    ];
  }
  /** One LLM turn that calls one tool. Returns the tool's output text. */
  async step(name: string, args: Record<string, unknown>): Promise<string> {
    compactHistory(this.messages);
    const call = { id: `call_${++this.id}`, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } };
    this.turns.push({ prompt: promptTokens(this.tools, this.messages), completion: tok(JSON.stringify(call.function)) });
    this.messages.push({ role: 'assistant', content: null, tool_calls: [call] });
    if (name === SUBMIT) {
      this.messages.push({ role: 'tool', tool_call_id: call.id, content: 'Accepted.' });
      return 'Accepted.';
    }
    const out = await this.backend.call(name, args);
    if (out.isError) throw new Error(`${name} failed: ${out.text.slice(0, 300)}`);
    const text = truncate(out.text);
    this.calls.push({ name, args, output: out.text, isError: false });
    this.biggest = Math.max(this.biggest, tok(text));
    this.messages.push({ role: 'tool', tool_call_id: call.id, content: text });
    return out.text;
  }
}

const refOf = (text: string, re: RegExp) => {
  const m = text.match(re);
  if (!m) throw new Error(`ref not found for ${re}`);
  return m[1];
};
const COOKIE = /button "Accept all cookies"[^\n]*?\[ref=(e\d+)\]/;
const MONTHLY = /tab "Monthly"[^\n]*?\[ref=(e\d+)\]/;

function rowFrom(ep: Episode, approach: string, correct: boolean | null, note: string, inner = { p: 0, c: 0, n: 0 }): Row {
  return {
    approach,
    tools: ep.tools.length,
    toolSchemaTokens: tok(JSON.stringify(ep.tools)),
    turns: ep.turns,
    biggestObservation: ep.biggest,
    innerPrompt: inner.p,
    innerCompletion: inner.c,
    innerCalls: inner.n,
    correct,
    note,
  };
}

// ---------- scenarios ----------
async function playwrightMcp(name: 'mcp-full' | 'mcp-curated' | 'mcp-minimal', url: string, useEval: boolean): Promise<{ row: Row; ep: Episode }> {
  const b = createBackend(name);
  try {
    const tools = buildTools(await b.start(), toJsonSchema(SCHEMA_EXAMPLE));
    const ep = new Episode(b, tools, name, useEval, { url, outputSchema: SCHEMA_EXAMPLE, instructions: INSTRUCTIONS });
    const s1 = await ep.step('browser_navigate', { url });
    const s2 = await ep.step('browser_click', { element: 'Accept all cookies button', target: refOf(s1, COOKIE) });
    const s3 = await ep.step('browser_click', { element: 'Monthly tab', target: refOf(s2, MONTHLY) });
    let correct: boolean;
    if (useEval) {
      const out = await ep.step('browser_evaluate', { function: EXTRACT_JS });
      correct = same(parseToolJson(out), EXPECTED);
    } else {
      // The model reads the 24 rows out of the snapshot it already has.
      correct = EXPECTED.rows.every((r) => s3.includes(r.month));
    }
    await ep.step(SUBMIT, { result: EXPECTED });
    const how = useEval ? 'reads table with one browser_evaluate' : 'reads table from the snapshot';
    return { row: rowFrom(ep, `${name}${useEval ? '' : ' (no eval)'}`, correct, how), ep };
  } finally {
    await b.close();
  }
}

async function agentBrowser(url: string): Promise<{ row: Row; ep: Episode }> {
  const b = createBackend('agent-browser');
  try {
    const tools = buildTools(await b.start(), toJsonSchema(SCHEMA_EXAMPLE));
    const ep = new Episode(b, tools, 'agent-browser', true, { url, outputSchema: SCHEMA_EXAMPLE, instructions: INSTRUCTIONS });
    const s1 = await ep.step('browser_navigate', { url });
    await ep.step('browser_click', { ref: `@${refOf(s1, COOKIE)}` });
    await ep.step('browser_click', { ref: `@${refOf(s1, MONTHLY)}` });
    const out = await ep.step('browser_eval', { script: `(${EXTRACT_JS})()` });
    const correct = same(parseToolJson(out), EXPECTED);
    await ep.step(SUBMIT, { result: EXPECTED });
    return { row: rowFrom(ep, 'agent-browser', correct, 'interactive-only snapshot, deltas after clicks, one eval'), ep };
  } finally {
    await b.close();
  }
}

/** Local OpenAI-compatible endpoint standing in for Stagehand's LLM: records request size, answers like a good model. */
function startMockLlm(log: Array<{ prompt: number; completion: number }>): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const j = JSON.parse(body || '{}');
      const msgs = (j.messages ?? []) as Array<{ content: unknown }>;
      const promptText = msgs.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
      const schema = j.response_format?.json_schema?.schema ?? {};
      const answer = JSON.stringify(mockAnswer(schema, promptText));
      const usage = { prompt: tok(promptText) + tok(JSON.stringify(j.response_format ?? '')), completion: tok(answer) };
      log.push(usage);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'mock',
          object: 'chat.completion',
          created: 0,
          model: j.model,
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: answer } }],
          usage: { prompt_tokens: usage.prompt, completion_tokens: usage.completion, total_tokens: usage.prompt + usage.completion },
        }),
      );
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function mockAnswer(schema: any, prompt: string): unknown {
  const props = schema?.properties ?? {};
  if ('action' in props) {
    // act(): pick the tree line whose label appears in the instruction.
    const instruction = prompt.match(/following action: ([^\n]*)/)?.[1]?.toLowerCase() ?? '';
    let best: { id: string; label: string } | undefined;
    for (const m of prompt.matchAll(/\[(\d+-\d+)\] (?:button|tab|link): ([^\n]+)/g)) {
      const label = m[2].trim();
      if (instruction.includes(label.toLowerCase()) && (!best || label.length > best.label.length)) best = { id: m[1], label };
    }
    return { action: best ? { elementId: best.id, description: best.label, method: 'click', arguments: [] } : null, twoStep: false };
  }
  return instance(schema);
}

/** Minimal valid instance of a JSON schema; string fields named like the payload get the real table so output size is realistic. */
function instance(s: any, key = ''): unknown {
  if (s?.anyOf) return instance(s.anyOf[0], key);
  switch (s?.type) {
    case 'object':
      return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, instance(v, k)]));
    case 'array':
      return [];
    case 'string':
      return /extract/i.test(key) ? JSON.stringify(EXPECTED) : 'done';
    case 'number':
    case 'integer':
      return 1;
    case 'boolean':
      return true;
    default:
      return null;
  }
}

async function stagehand(url: string, cacheDir: string, label: string): Promise<Row> {
  const log: Array<{ prompt: number; completion: number }> = [];
  const mock = await startMockLlm(log);
  process.env.STAGEHAND_BASE_URL = `http://127.0.0.1:${(mock.address() as { port: number }).port}/v1`;
  process.env.STAGEHAND_API_KEY = 'mock';
  process.env.STAGEHAND_CACHE_DIR = cacheDir;
  const b = createBackend('stagehand');
  try {
    const tools = buildTools(await b.start(), toJsonSchema(SCHEMA_EXAMPLE));
    const ep = new Episode(b, tools, 'stagehand', false, { url, outputSchema: SCHEMA_EXAMPLE, instructions: INSTRUCTIONS });
    await ep.step('browser_navigate', { url });
    await ep.step('browser_act', { action: 'click the Accept all cookies button' });
    await ep.step('browser_act', { action: 'click the Monthly tab' });
    await ep.step('browser_extract', { instruction: 'every row of the Monthly values table: month and the six index values' });
    await ep.step(SUBMIT, { result: EXPECTED });
    const inner = { p: log.reduce((a, x) => a + x.prompt, 0), c: log.reduce((a, x) => a + x.completion, 0), n: log.length };
    return rowFrom(ep, label, null, `${inner.n} inner LLM calls (act/extract see the page)`, inner);
  } finally {
    await b.close();
    mock.close();
  }
}

async function replayRun(name: BackendName, url: string, ep: Episode): Promise<Row> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpa-replay-'));
  process.env.RPA_CACHE_DIR = dir;
  const schema = toJsonSchema(SCHEMA_EXAMPLE);
  const trace = buildTrace({ key: traceKey(name, url, INSTRUCTIONS, { schema, checks: [] }), backend: name, url }, ep.calls, EXPECTED);
  if (!trace) throw new Error(`no replayable trace for ${name}`);
  await saveTrace(trace);
  // No API key: if the agent tried to call the LLM it would throw.
  const savedKey = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  let replayed = false;
  const data = await runAgent({ url, outputSchema: SCHEMA_EXAMPLE, instructions: INSTRUCTIONS, backend: name }, (e) => {
    if (e.type === 'result') replayed = e.usage.replayed;
  });
  if (savedKey) process.env.OPENROUTER_API_KEY = savedKey;
  return {
    approach: `replay (${name}), 2nd+ run`,
    tools: 0,
    toolSchemaTokens: 0,
    turns: [],
    biggestObservation: 0,
    innerPrompt: 0,
    innerCompletion: 0,
    innerCalls: 0,
    correct: replayed && same(data, EXPECTED),
    note: `${trace.steps.length} recorded steps + 1 eval, no LLM`,
  };
}

// ---------- run + report ----------
async function main() {
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()));
  const url = `http://localhost:${(site.address() as { port: number }).port}/`;
  const only = process.argv.slice(2);
  const want = (k: string) => only.length === 0 || only.some((o) => k.startsWith(o));
  const rows: Row[] = [];
  const run = async (k: string, f: () => Promise<Row>) => {
    if (!want(k)) return;
    process.stderr.write(`… ${k}\n`);
    try {
      rows.push(await f());
    } catch (err) {
      process.stderr.write(`  ✗ ${k}: ${(err as Error).message}\n`);
    }
  };

  let curated: Episode | undefined;
  let ab: Episode | undefined;
  await run('mcp-full', async () => (await playwrightMcp('mcp-full', url, true)).row);
  await run('mcp-curated', async () => {
    const r = await playwrightMcp('mcp-curated', url, true);
    curated = r.ep;
    return r.row;
  });
  await run('mcp-curated-noeval', async () => (await playwrightMcp('mcp-curated', url, false)).row);
  await run('mcp-minimal', async () => (await playwrightMcp('mcp-minimal', url, false)).row);
  await run('agent-browser', async () => {
    const r = await agentBrowser(url);
    ab = r.ep;
    return r.row;
  });
  const shCache = fs.mkdtempSync(path.join(os.tmpdir(), 'stagehand-cache-'));
  await run('stagehand', () => stagehand(url, shCache, 'stagehand, 1st run'));
  await run('stagehand', () => stagehand(url, shCache, 'stagehand, 2nd run (action cache)'));
  if (curated) await run('replay', () => replayRun('mcp-curated', url, curated!));
  if (ab) await run('replay', () => replayRun('agent-browser', url, ab!));
  site.close();

  const total = (r: Row) => r.turns.reduce((a, t) => a + t.prompt + t.completion, 0) + r.innerPrompt + r.innerCompletion;
  const base = rows.find((r) => r.approach === 'mcp-full');
  const results = rows.map((r) => ({
    approach: r.approach,
    llmTurns: r.turns.length,
    tools: r.tools,
    toolSchemaTokensPerTurn: r.toolSchemaTokens,
    biggestObservationTokens: r.biggestObservation,
    agentPromptTokens: r.turns.reduce((a, t) => a + t.prompt, 0),
    agentCompletionTokens: r.turns.reduce((a, t) => a + t.completion, 0),
    innerLlmTokens: r.innerPrompt + r.innerCompletion,
    totalTokens: total(r),
    vsMcpFull: base ? `${(((total(base) - total(r)) / total(base)) * 100).toFixed(0)}% less` : '',
    correctData: r.correct,
    note: r.note,
  }));
  fs.mkdirSync(path.join(here, 'results'), { recursive: true });
  fs.writeFileSync(path.join(here, 'results/latest.json'), JSON.stringify({ date: new Date().toISOString(), tokenizer: 'o200k_base', results }, null, 2));

  const md = [
    '| Approach | LLM turns | Tools | Tool schemas / turn | Biggest page state | Agent prompt | Agent output | Inner LLM | **Total** | vs mcp-full | Data correct |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|:---:|',
    ...results.map(
      (r) =>
        `| ${r.approach} | ${r.llmTurns} | ${r.tools} | ${r.toolSchemaTokensPerTurn.toLocaleString()} | ${r.biggestObservationTokens.toLocaleString()} | ${r.agentPromptTokens.toLocaleString()} | ${r.agentCompletionTokens.toLocaleString()} | ${r.innerLlmTokens.toLocaleString()} | **${r.totalTokens.toLocaleString()}** | ${r.vsMcpFull} | ${r.correctData === null ? 'n/a (mock)' : r.correctData ? 'yes' : 'NO'} |`,
    ),
  ].join('\n');
  fs.writeFileSync(path.join(here, 'results/latest.md'), `${md}\n`);
  console.log(md);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
