import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { resolveBackend, runAgent, type AgentEvent, type RunInput } from './agent.js';
import { BACKENDS } from './backends/index.js';
import { createApi } from './api/routes.js';
import { authenticate, requireRole } from './api/auth.js';
import { createPool, migrate } from './db/index.js';
import { seed } from './seed.js';
import { startPlatform } from './worker/main.js';

const pool = createPool();
await migrate(pool);
if (process.env.SEED_SAMPLE_DATA !== 'false' && process.env.NODE_ENV !== 'production') await seed(pool);

const app = express();
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    hasApiKey: Boolean(process.env.OPENROUTER_API_KEY),
    model: process.env.OPENROUTER_MODEL || 'openrouter/free',
    backend: resolveBackend(),
    backends: BACKENDS,
  });
});

/** Runs the agent and streams progress as newline-delimited JSON events. */
app.post('/api/run', authenticate(pool), requireRole('builder', 'admin'), async (req, res) => {
  const input = req.body as RunInput;
  if (!input?.url || input.outputSchema === undefined) {
    res.status(400).json({ error: '`url` and `outputSchema` are required' });
    return;
  }

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.flushHeaders();

  const controller = new AbortController();
  res.on('close', () => controller.abort());
  const emit = (e: AgentEvent) => {
    if (!res.writableEnded) res.write(`${JSON.stringify(e)}\n`);
  };

  try {
    await runAgent(input, emit, controller.signal);
  } catch (err) {
    emit({ type: 'error', message: (err as Error).message });
  } finally {
    res.end();
  }
});

app.use('/api', createApi(pool));

// Serve the built UI in production (`npm run build` then `npm start`).
const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
if (fs.existsSync(webDist)) {
  app.use(express.static(webDist));
  app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
}

// Development: scheduler and workers inside this process. Production runs them as separate containers (npm run worker).
if (process.env.EMBEDDED_WORKER === 'true') startPlatform(pool);

const port = Number(process.env.PORT) || 8787;
app.listen(port, () => console.log(`RPA Agent server listening on http://localhost:${port}`));
