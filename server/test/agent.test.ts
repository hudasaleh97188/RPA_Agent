/**
 * Real browser (agent-browser) driven by a scripted, OpenAI-compatible fake LLM.
 * Checks that submit_result {use_last_eval: true} delivers exactly what the page eval returned,
 * and that such a run is recorded and then replays with no LLM call.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import type { Trace, TraceStore } from '../src/replay.js';

const PAGE = `<!doctype html><title>Prices</title><table id="p"><tbody>
<tr><td>Wheat</td><td>212.5</td></tr><tr><td>Maize</td><td>180.25</td></tr><tr><td>Rice</td><td>401</td></tr></tbody></table>`;
const EXPECTED = { rows: [ { item: 'Wheat', price: 212.5 }, { item: 'Maize', price: 180.25 }, { item: 'Rice', price: 401 } ] };
const SCRIPT = `() => ({ rows: [...document.querySelectorAll('#p tr')].map(tr => ({ item: tr.cells[0].textContent, price: +tr.cells[1].textContent })) })`;

let site: http.Server;
let llm: http.Server;
let siteUrl = '';
let llmCalls = 0;
let script: Array<{ name: string; args: Record<string, unknown> }> = [];

function listen(s: http.Server): Promise<string> {
  return new Promise((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
}

before(async () => {
  site = http.createServer((_q, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(PAGE);
  });
  llm = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const step = script[llmCalls++];
      const message = step
        ? { role: 'assistant', content: null, tool_calls: [{ id: `c${llmCalls}`, type: 'function', function: { name: step.name, arguments: JSON.stringify(step.args) } }] }
        : { role: 'assistant', content: 'done' };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: 'fake', choices: [{ message }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    });
  });
  siteUrl = await listen(site);
  process.env.OPENROUTER_BASE_URL = `${await listen(llm)}/v1`;
  process.env.OPENROUTER_API_KEY = 'fake';
  process.env.NO_PROXY = [process.env.NO_PROXY, '127.0.0.1', 'localhost'].filter(Boolean).join(',');
});
after(() => {
  site.close();
  llm.close();
});

test('use_last_eval submits the page data unchanged, records a trace and replays without the LLM', { timeout: 120_000 }, async () => {
  const { runAgent } = await import('../src/agent.js');
  const saved: Trace[] = [];
  const traces: TraceStore = {
    load: async (k) => saved.find((t) => t.key === k) ?? null,
    save: async (t) => void saved.push(t),
    delete: async () => {},
  };
  const input = {
    url: `${siteUrl}/`,
    outputSchema: { rows: [{ item: '', price: 0 }] },
    instructions: 'Return every row.',
    backend: 'agent-browser' as const,
    traces,
  };

  script = [
    { name: 'browser_navigate', args: { url: `${siteUrl}/` } },
    { name: 'browser_eval', args: { script: `(${SCRIPT})()` } },
    { name: 'submit_result', args: { use_last_eval: true } },
  ];
  llmCalls = 0;
  const first = await runAgent(input, (e) => process.env.DEBUG_AGENT && console.error(JSON.stringify(e).slice(0, 300)));
  assert.deepEqual(first, EXPECTED);
  assert.equal(llmCalls, 3);
  assert.equal(saved.length, 1, 'the run was recorded for replay');

  llmCalls = 0;
  const second = await runAgent(input, () => {});
  assert.deepEqual(second, EXPECTED);
  assert.equal(llmCalls, 0, 'replay made no LLM call');
});

test('use_last_eval before any eval is refused and the model can recover', { timeout: 120_000 }, async () => {
  const { runAgent } = await import('../src/agent.js');
  const events: Array<{ type: string; isError?: boolean; text?: string }> = [];
  script = [
    { name: 'submit_result', args: { use_last_eval: true } },
    { name: 'browser_navigate', args: { url: `${siteUrl}/` } },
    { name: 'browser_eval', args: { script: `(${SCRIPT})()` } },
    { name: 'submit_result', args: { use_last_eval: true } },
  ];
  llmCalls = 0;
  const out = await runAgent(
    { url: `${siteUrl}/`, outputSchema: { rows: [{ item: '', price: 0 }] }, backend: 'agent-browser', replay: false },
    (e) => events.push(e as never),
  );
  assert.deepEqual(out, EXPECTED);
  assert.ok(events.some((e) => e.type === 'tool_result' && e.isError && /no successful browser_eval/.test(e.text ?? '')));
});

test('a bare-array eval written with top-level return fits { rows }, is recorded and replays', { timeout: 120_000 }, async () => {
  const { runAgent } = await import('../src/agent.js');
  const saved: Trace[] = [];
  const traces: TraceStore = { load: async (k) => saved.find((t) => t.key === k) ?? null, save: async (t) => void saved.push(t), delete: async () => {} };
  const body = `const out = []; for (const tr of document.querySelectorAll('#p tr')) out.push({ item: tr.cells[0].textContent, price: +tr.cells[1].textContent }); return out;`;
  const input = { url: `${siteUrl}/`, outputSchema: { rows: [{ item: '', price: 0 }] }, instructions: 'Every row, bare array.', backend: 'agent-browser' as const, traces };
  script = [
    { name: 'browser_navigate', args: { url: `${siteUrl}/` } },
    { name: 'browser_eval', args: { script: body } },
    { name: 'submit_result', args: { use_last_eval: true } },
  ];
  llmCalls = 0;
  assert.deepEqual(await runAgent(input, () => {}), EXPECTED);
  assert.equal(llmCalls, 3, 'no retry of the eval, no retyping');
  assert.equal(saved.length, 1);
  llmCalls = 0;
  assert.deepEqual(await runAgent(input, () => {}), EXPECTED);
  assert.equal(llmCalls, 0, 'replayed with no LLM call');
});

test('a hand-typed result is held while the model is asked once for an eval, then recorded', { timeout: 120_000 }, async () => {
  const { runAgent } = await import('../src/agent.js');
  const saved: Trace[] = [];
  const traces: TraceStore = { load: async (k) => saved.find((t) => t.key === k) ?? null, save: async (t) => void saved.push(t), delete: async () => {} };
  const input = { url: `${siteUrl}/`, outputSchema: { rows: [{ item: '', price: 0 }] }, instructions: 'Typed first.', backend: 'agent-browser' as const, traces };
  script = [
    { name: 'browser_navigate', args: { url: `${siteUrl}/` } },
    { name: 'submit_result', args: { result: EXPECTED } },
    { name: 'browser_eval', args: { script: `(${SCRIPT})()` } },
    { name: 'submit_result', args: { use_last_eval: true } },
  ];
  llmCalls = 0;
  assert.deepEqual(await runAgent(input, () => {}), EXPECTED);
  assert.equal(llmCalls, 4);
  assert.equal(saved.length, 1, 'recorded after the eval');
});

test('a model that cannot eval keeps its hand-typed result (never worse than before)', { timeout: 120_000 }, async () => {
  const { runAgent } = await import('../src/agent.js');
  const saved: Trace[] = [];
  const traces: TraceStore = { load: async () => null, save: async (t) => void saved.push(t), delete: async () => {} };
  const input = { url: `${siteUrl}/`, outputSchema: { rows: [{ item: '', price: 0 }] }, instructions: 'Typed twice.', backend: 'agent-browser' as const, traces };
  script = [
    { name: 'browser_navigate', args: { url: `${siteUrl}/` } },
    { name: 'submit_result', args: { result: EXPECTED } },
    { name: 'give_up', args: { reason: 'cannot write scripts' } },
  ];
  llmCalls = 0;
  assert.deepEqual(await runAgent(input, () => {}), EXPECTED);
  assert.equal(saved.length, 0, 'nothing to replay');

  script = [
    { name: 'browser_navigate', args: { url: `${siteUrl}/` } },
    { name: 'submit_result', args: { result: EXPECTED } },
    { name: 'submit_result', args: { result: EXPECTED } },
  ];
  llmCalls = 0;
  assert.deepEqual(await runAgent(input, () => {}), EXPECTED);
  assert.equal(llmCalls, 3);
});
