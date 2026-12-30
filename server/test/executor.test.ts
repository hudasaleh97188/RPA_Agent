import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveBackend, type RunInput } from '../src/agent.js';
import { AgentExecutor, backendFor } from '../src/worker/executor.js';
import type { Trace } from '../src/replay.js';

const trace = (backend: string): Trace => ({ key: 'k', backend, url: 'https://x.test/', createdAt: '2026-12-01T00:00:00Z', steps: [], extract: { name: 'browser_eval', args: {} } });

test('agent-browser is the default backend', () => {
  const saved = process.env.BROWSER_BACKEND;
  delete process.env.BROWSER_BACKEND;
  try {
    assert.equal(resolveBackend(undefined), 'agent-browser');
    assert.equal(resolveBackend('mcp-curated'), 'mcp-curated');
  } finally {
    if (saved !== undefined) process.env.BROWSER_BACKEND = saved;
  }
});

test('a version keeps the backend its approved trace was recorded with', () => {
  assert.equal(backendFor({}, trace('mcp-curated')), 'mcp-curated');
  assert.equal(backendFor({ backend: 'mcp-minimal' }, trace('mcp-curated')), 'mcp-minimal', 'an explicit spec backend wins');
  assert.equal(backendFor({}, trace('demo')), undefined, 'unknown backends fall back to the default');
  assert.equal(backendFor({}, null), undefined);
});

test('AgentExecutor passes the pinned backend to the agent', async () => {
  let seen: RunInput | undefined;
  const fake = (async (input: RunInput) => { seen = input; return { rows: [] }; }) as never;
  const version = { spec: { start_url: 'https://x.test/', output_schema: { rows: [] } }, trace: trace('mcp-curated') };
  await new AgentExecutor(fake).run({ version, signal: new AbortController().signal } as never);
  assert.equal(seen?.backend, 'mcp-curated');
});
