/**
 * Safety and accuracy test for login -> filter -> extract jobs (no API key needed).
 *
 *   npm run replay-check -w server
 *
 * For each backend (agent-browser, mcp-curated) it records one run on portal.html v1, then checks:
 *   1. replay on the same page: correct data, no LLM
 *   2. replay after the site reorders options and inserts a "Reset" button where "Apply filter" was:
 *      the element is found again by role + name, data still correct (and shows what the stale ref would have hit)
 *   3. replay after "Apply filter" is renamed: replay stops and the agent falls back to the LLM
 *   4. replay where the site silently applies the wrong region: the result check catches it and falls back
 *   5. the password never appears in the saved trace or in any agent-browser command line
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAgent } from '../src/agent.js';
import { createBackend, type BackendName } from '../src/backends/index.js';
import type { Check } from '../src/checks.js';
import { buildTrace, resolveLocator, saveTrace, traceKey, type TraceStep } from '../src/replay.js';
import { toJsonSchema } from '../src/schema.js';

process.env.NO_PROXY = [process.env.NO_PROXY, 'localhost', '127.0.0.1'].filter(Boolean).join(',');
const here = path.dirname(fileURLToPath(import.meta.url));
const template = fs.readFileSync(path.join(here, 'site/portal.html'), 'utf8');
let version = 1;
const site = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(template.replace('__VERSION__', String(version)));
});

const USER = 'analyst@example.test';
const PASS = 'Corr3ct-Horse!';
const creds = { username: USER, password: PASS };
const SCHEMA = { filters: { region: '', commodity: '' }, rows: [{ month: '', region: '', commodity: '', price: 0 }] };
const CHECKS: Check[] = [
  { path: 'filters.region', equals: 'GCC' },
  { path: 'filters.commodity', equals: 'Wheat' },
  { path: 'rows', minCount: 1 },
];
const INSTRUCTIONS = 'Sign in, filter Region = GCC and Commodity = Wheat, return the applied filters and all rows.';
const EXTRACT = `() => { const a = document.getElementById('applied'); return { filters: { region: a.dataset.region, commodity: a.dataset.commodity }, rows: [...document.querySelectorAll('#t tbody tr')].map(tr => { const c = [...tr.cells].map(td => td.textContent.trim()); return { month: c[0], region: c[1], commodity: c[2], price: +c[3] }; }) }; }`;

const results: Array<{ backend: string; test: string; pass: boolean; detail: string }> = [];
const record = (backend: string, test: string, pass: boolean, detail: string) => {
  results.push({ backend, test, pass, detail });
  console.error(`${pass ? '✓' : '✗'} [${backend}] ${test}: ${detail}`);
};

const refIn = (outputs: string[], role: string, name: string) => {
  const re = new RegExp(`${role} "${name}"[^\\n]*?\\bref=(e\\d+)\\b`);
  for (let i = outputs.length - 1; i >= 0; i--) {
    const m = outputs[i].match(re);
    if (m) return m[1];
  }
  throw new Error(`no ${role} "${name}" in outputs`);
};

async function recordRun(name: BackendName, url: string) {
  const b = createBackend(name);
  b.setSecrets?.(creds, url);
  await b.start();
  const calls: Array<TraceStep & { output: string; isError: boolean }> = [];
  const outs = () => calls.map((c) => c.output);
  // Same split as the agent: backends with setSecrets get placeholders; others get real values (over MCP stdio).
  const call = async (tool: string, args: Record<string, unknown>) => {
    const real = b.setSecrets ? args : JSON.parse(JSON.stringify(args).replaceAll('{{USERNAME}}', USER).replaceAll('{{PASSWORD}}', PASS));
    const out = await b.call(tool, real);
    if (out.isError) throw new Error(`${tool}: ${out.text.slice(0, 300)}`);
    calls.push({ name: tool, args, output: out.text, isError: false });
    return out.text;
  };
  const ab = name === 'agent-browser';
  const r = (role: string, label: string) => (ab ? `@${refIn(outs(), role, label)}` : refIn(outs(), role, label));
  try {
    await call('browser_navigate', { url });
    const fill = ab ? 'browser_fill' : 'browser_type';
    const key = ab ? 'ref' : 'target';
    await call(fill, { [key]: r('textbox', 'Username'), text: '{{USERNAME}}' });
    await call(fill, { [key]: r('textbox', 'Password'), text: '{{PASSWORD}}' });
    await call('browser_click', { [key]: r('button', 'Sign in') });
    if (ab) await call('browser_snapshot', {});
    const sel = ab ? 'browser_select' : 'browser_select_option';
    const val = (v: string) => (ab ? { value: v } : { values: [v] });
    await call(sel, { [key]: r('combobox', 'Region'), ...val('GCC') });
    await call(sel, { [key]: r('combobox', 'Commodity'), ...val('Wheat') });
    await call('browser_click', { [key]: r('button', 'Apply filter') });
    const ev = ab ? await call('browser_eval', { script: `(${EXTRACT})()` }) : await call('browser_evaluate', { function: EXTRACT });
    const applyRef = r('button', 'Apply filter');
    return { calls, extracted: ev, applyRef };
  } finally {
    await b.close();
  }
}

async function replayOnce(name: BackendName, url: string) {
  const events: string[] = [];
  let replayed = false;
  try {
    const data = await runAgent(
      { url, outputSchema: SCHEMA, instructions: INSTRUCTIONS, backend: name, checks: CHECKS, credentials: creds },
      (e) => {
        if (e.type === 'status') events.push(e.message);
        if (e.type === 'result') replayed = e.usage.replayed;
      },
    );
    return { data, replayed, events, error: '' };
  } catch (err) {
    return { data: undefined, replayed, events, error: (err as Error).message };
  }
}

async function suite(name: BackendName, url: string) {
  version = 1;
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), `rpa-${name}-`));
  process.env.RPA_CACHE_DIR = cache;
  const argvLog = path.join(cache, 'argv.log');
  process.env.RPA_DEBUG_ARGV_FILE = argvLog;

  const { calls, extracted } = await recordRun(name, url);
  const data = JSON.parse(name === 'agent-browser' ? extracted : extracted.match(/### Result\s*\n([\s\S]*?)(?:\n###|$)/)![1]);
  record(name, 'record: login + filters worked', data.filters.region === 'GCC' && data.rows.length === 6, `filters=${JSON.stringify(data.filters)}, ${data.rows.length} rows`);

  const schema = toJsonSchema(SCHEMA);
  const trace = buildTrace({ key: traceKey(name, url, INSTRUCTIONS, { schema, checks: CHECKS }), backend: name, url }, calls, data);
  record(name, 'trace recorded with locators', Boolean(trace && trace.steps.every((s) => !('ref' in s.args || 'target' in s.args) || s.locator)), trace ? trace.steps.map((s) => (s.locator ? `${s.name}→${s.locator.role} "${s.locator.name}"` : s.name)).join(', ') : 'none');
  await saveTrace(trace!);
  const traceText = fs.readFileSync(path.join(cache, `${trace!.key}.json`), 'utf8');
  record(name, 'password not in trace file', !traceText.includes(PASS), traceText.includes('{{PASSWORD}}') ? 'stores {{PASSWORD}} placeholder only' : 'no password field');

  delete process.env.OPENROUTER_API_KEY; // any LLM call would throw "OPENROUTER_API_KEY is not set"

  // 1. same page
  const r1 = await replayOnce(name, url);
  record(name, 'replay v1 (unchanged site)', r1.replayed && (r1.data as any)?.filters?.region === 'GCC', r1.replayed ? 'replayed, 0 LLM calls, correct filters' : `${r1.error} ${r1.events.join(' | ')}`);

  // 2. reordered + Reset inserted
  version = 2;
  // What the old behaviour (replaying raw refs) would have done on v2.
  const staleWouldHit = await (async () => {
    const b = createBackend(name);
    b.setSecrets?.(creds, url);
    await b.start();
    try {
      const applyStep = trace!.steps.find((s) => s.locator?.name === 'Apply filter')!;
      for (const s of trace!.steps) {
        if (s === applyStep) break;
        const real = b.setSecrets ? s.args : JSON.parse(JSON.stringify(s.args).replaceAll('{{USERNAME}}', USER).replaceAll('{{PASSWORD}}', PASS));
        const out = await b.call(s.name, real);
        if (out.isError) return { line: `raw replay already broke at ${s.name} ${JSON.stringify(s.args)}` };
      }
      const snap = (await b.call('browser_snapshot', {})).text;
      const oldRef = String(applyStep.args[applyStep.locator!.arg]).replace('@', '');
      const line = snap.split('\n').find((l) => new RegExp(`\\bref=${oldRef}\\b`).test(l))?.trim() ?? '(no element)';
      return { line };
    } finally {
      await b.close();
    }
  })();
  const r2 = await replayOnce(name, url);
  const ok2 = r2.replayed && (r2.data as any)?.filters?.region === 'GCC' && (r2.data as any)?.rows?.length === 6;
  record(name, 'replay v2 (options reordered, Reset button inserted)', ok2, `${ok2 ? 'replayed with re-resolved refs, correct data' : `${r2.error} ${r2.events.join(' | ')}`}; with the old raw-ref replay, the recorded \"Apply filter\" ref would now hit: ${staleWouldHit.line}`);

  // 3. renamed button
  version = 3;
  const r3 = await replayOnce(name, url);
  const stopped = r3.events.some((m) => m.startsWith('Replay stopped')) && /OPENROUTER_API_KEY/.test(r3.error);
  record(name, 'replay v3 ("Apply filter" renamed "Search")', stopped && !r3.replayed, stopped ? `${r3.events.find((m) => m.startsWith('Replay stopped'))} → fell back to LLM` : `${r3.error} ${r3.events.join(' | ')}`);

  // 4. wrong filter silently applied (need the trace back: v3 fallback deleted it)
  version = 4;
  await saveTrace(trace!);
  const r4 = await replayOnce(name, url);
  const caught = r4.events.some((m) => m.includes('expected "GCC"')) && /OPENROUTER_API_KEY/.test(r4.error);
  record(name, 'replay v4 (site applies wrong region)', caught && !r4.replayed, caught ? `${r4.events.find((m) => m.includes('expected'))} → fell back to LLM` : `${r4.error} ${r4.events.join(' | ')}`);

  if (name === 'agent-browser') {
    const argv = fs.existsSync(argvLog) ? fs.readFileSync(argvLog, 'utf8') : '';
    record(name, 'password never on a command line', argv.length > 0 && !argv.includes(PASS), `${argv.split('\n').filter(Boolean).length} agent-browser commands checked`);
  }
  delete process.env.RPA_DEBUG_ARGV_FILE;
}

async function main() {
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()));
  const url = `http://localhost:${(site.address() as { port: number }).port}/`;
  const only = process.argv[2] as BackendName | undefined;
  for (const b of (only ? [only] : ['agent-browser', 'mcp-curated']) as BackendName[]) {
    try {
      await suite(b, url);
    } catch (err) {
      record(b, 'suite', false, (err as Error).message);
    }
  }
  site.close();
  fs.mkdirSync(path.join(here, 'results'), { recursive: true });
  const md = ['| Backend | Test | Result | Detail |', '|---|---|:---:|---|', ...results.map((r) => `| ${r.backend} | ${r.test} | ${r.pass ? 'pass' : '**FAIL**'} | ${r.detail.replaceAll('|', '\\|')} |`)].join('\n');
  fs.writeFileSync(path.join(here, 'results/replay-check.md'), `${md}\n`);
  console.log(md);
  process.exit(results.every((r) => r.pass) ? 0 : 1);
}

main();
