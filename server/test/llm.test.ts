import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';

let server: http.Server;
let hits = 0;
let delayMs = 0;

before(async () => {
  server = http.createServer((_req, res) => {
    hits++;
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: 'local', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }));
    }, delayMs);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  process.env.OPENROUTER_API_KEY = 'local';
  process.env.LLM_TIMEOUT_MS = '400';
  process.env.NO_PROXY = [process.env.NO_PROXY, '127.0.0.1', 'localhost'].filter(Boolean).join(',');
});
after(() => server.close());

test('a slow answer within LLM_TIMEOUT_MS is returned', async () => {
  const { chat } = await import('../src/llm.js');
  delayMs = 150;
  hits = 0;
  const r = await chat({ model: 'local', messages: [{ role: 'user', content: 'hi' }], tools: [] });
  assert.equal(r.message.content, 'ok');
  assert.equal(hits, 1);
});

test('a request past LLM_TIMEOUT_MS fails once, without retries', async () => {
  const { chat } = await import('../src/llm.js');
  delayMs = 1500;
  hits = 0;
  await assert.rejects(chat({ model: 'local', messages: [{ role: 'user', content: 'hi' }], tools: [] }), /timed out after 0 s|timed out/);
  assert.equal(hits, 1);
});
