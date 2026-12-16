/**
 * Record-and-replay cache: the biggest token saving for scheduled RPA runs.
 *
 * When a run ends with the model submitting exactly the JSON that one eval call returned
 * (browser_evaluate / browser_eval), the browser steps and that eval call are saved.
 * The next run with the same backend, URL, instructions and schema replays them with no LLM call.
 * If any step fails or the result no longer validates (site changed), the agent falls back to a normal LLM run
 * and records a fresh trace.
 *
 * Traces store tool arguments with the {{USERNAME}}/{{PASSWORD}} placeholders, never real credentials.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface TraceStep {
  name: string;
  args: Record<string, unknown>;
}

export interface Trace {
  key: string;
  backend: string;
  url: string;
  createdAt: string;
  steps: TraceStep[];
  extract: TraceStep;
}

const EVAL_TOOLS = new Set(['browser_evaluate', 'browser_eval']);
/** Calls that only read the page; they are not needed to reach the same page state. */
const READ_ONLY = new Set(['browser_snapshot', 'browser_find', 'browser_observe', 'browser_extract', 'browser_tabs']);

const dir = () => process.env.RPA_CACHE_DIR || path.resolve('.rpa-cache/replays');

export function traceKey(backend: string, url: string, instructions: string | undefined, schema: unknown): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([backend, url, instructions?.trim() ?? '', schema]))
    .digest('hex')
    .slice(0, 24);
}

export async function loadTrace(key: string): Promise<Trace | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(dir(), `${key}.json`), 'utf8')) as Trace;
  } catch {
    return null;
  }
}

export async function saveTrace(trace: Trace): Promise<void> {
  await fs.mkdir(dir(), { recursive: true });
  await fs.writeFile(path.join(dir(), `${trace.key}.json`), JSON.stringify(trace, null, 2));
}

export async function deleteTrace(key: string): Promise<void> {
  await fs.rm(path.join(dir(), `${key}.json`), { force: true });
}

/**
 * Builds a trace from a finished run, or returns null when the result did not come from a single eval call
 * (then the model did the extraction itself and there is nothing deterministic to replay).
 */
export function buildTrace(
  meta: { key: string; backend: string; url: string },
  calls: Array<TraceStep & { output: string; isError: boolean }>,
  submitted: unknown,
): Trace | null {
  const want = canonical(submitted);
  for (let i = calls.length - 1; i >= 0; i--) {
    const c = calls[i];
    if (!EVAL_TOOLS.has(c.name) || c.isError) continue;
    if (canonical(parseToolJson(c.output)) !== want) continue;
    const steps = calls
      .slice(0, i)
      .filter((s) => !s.isError && !READ_ONLY.has(s.name) && !EVAL_TOOLS.has(s.name))
      .map(({ name, args }) => ({ name, args }));
    return { ...meta, createdAt: new Date().toISOString(), steps, extract: { name: c.name, args: c.args } };
  }
  return null;
}

/** Pulls the JSON value out of an eval tool's text output (Playwright MCP wraps it in "### Result" sections). */
export function parseToolJson(text: string): unknown {
  const section = text.match(/### Result\s*\n([\s\S]*?)(?:\n###|$)/)?.[1] ?? text;
  const candidates = [section.trim(), section.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1]?.trim()];
  for (const c of candidates) {
    if (!c) continue;
    try {
      let v = JSON.parse(c);
      // Some tools return the JSON as a quoted string.
      if (typeof v === 'string') {
        try {
          v = JSON.parse(v);
        } catch {
          // keep the string
        }
      }
      return v;
    } catch {
      // try next
    }
  }
  return undefined;
}

function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, val) =>
    val && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => a.localeCompare(b)))
      : val,
  );
}
