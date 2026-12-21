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

/**
 * How to find the element again on replay. Element refs (e12, @e12) are renumbered whenever the page changes,
 * so the step stores the element's role and accessible name, and replay looks the ref up fresh before acting.
 */
export interface Locator {
  /** The tool argument that holds the ref: "ref" (agent-browser) or "target" (Playwright MCP). */
  arg: string;
  /** "@" for agent-browser refs, "" for Playwright MCP. */
  prefix: string;
  role: string;
  name: string;
  /** Position among elements with the same role and name, or -1 when it must be unique. */
  nth: number;
}

export interface TraceStep {
  name: string;
  args: Record<string, unknown>;
  locator?: Locator;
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
  /** The same shape fix the run applied to eval results (see fitToSchema). */
  fit: (d: unknown) => unknown = (d) => d,
): Trace | null {
  const want = canonical(submitted);
  for (let i = calls.length - 1; i >= 0; i--) {
    const c = calls[i];
    if (!EVAL_TOOLS.has(c.name) || c.isError) continue;
    const parsed = parseToolJson(c.output);
    if (parsed === undefined || canonical(fit(parsed)) !== want) continue;
    const steps: TraceStep[] = [];
    for (let j = 0; j < i; j++) {
      const s = calls[j];
      if (s.isError || READ_ONLY.has(s.name) || EVAL_TOOLS.has(s.name)) continue;
      const refArg = REF_ARGS.find((k) => typeof s.args[k] === 'string' && REF_RE.test(s.args[k] as string));
      if (!refArg) {
        steps.push({ name: s.name, args: s.args });
        continue;
      }
      const locator = locate(refArg, s.args[refArg] as string, calls.slice(0, j).map((x) => x.output));
      // An action whose element cannot be described is not safe to replay: do not record this run.
      if (!locator) return null;
      steps.push({ name: s.name, args: s.args, locator });
    }
    return { ...meta, createdAt: new Date().toISOString(), steps, extract: { name: c.name, args: c.args } };
  }
  return null;
}

const REF_ARGS = ['ref', 'target'];
const REF_RE = /^@?(?:f\d+)?e\d+$/;
/** One accessibility-snapshot line: "- button "Apply" [ref=e12]" (Playwright MCP and agent-browser), "+ - ..." in deltas. */
const LINE_RE = /^[+ ]?\s*-\s+([A-Za-z]+)(?:\s+"((?:[^"\\]|\\.)*)")?[^\n]*?\bref=((?:f\d+)?e\d+)\b/gm;

interface SnapshotEl {
  role: string;
  name: string;
  ref: string;
}

function parseSnapshot(text: string): SnapshotEl[] {
  return [...text.matchAll(LINE_RE)].map((m) => ({ role: m[1], name: m[2] ?? '', ref: m[3] }));
}

/** Finds the element behind a ref in the most recent output that listed it. */
function locate(arg: string, value: string, outputs: string[]): Locator | null {
  const prefix = value.startsWith('@') ? '@' : '';
  const id = value.slice(prefix.length);
  for (let k = outputs.length - 1; k >= 0; k--) {
    const els = parseSnapshot(outputs[k]);
    const el = els.find((e) => e.ref === id);
    if (!el) continue;
    const same = els.filter((e) => e.role === el.role && e.name === el.name);
    const isDelta = /^\s*(?:✓[^\n]*\n)?delta /m.test(outputs[k]);
    return { arg, prefix, role: el.role, name: el.name, nth: same.length === 1 || isDelta ? -1 : same.indexOf(el) };
  }
  return null;
}

/** Looks the element up again in a fresh snapshot. Returns its current ref, or null when it is gone or ambiguous. */
export function resolveLocator(snapshot: string, loc: Locator): string | null {
  const same = parseSnapshot(snapshot).filter((e) => e.role === loc.role && e.name === loc.name);
  if (same.length === 1) return same[0].ref;
  if (same.length > 1 && loc.nth >= 0 && loc.nth < same.length) return same[loc.nth].ref;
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

export function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, val) =>
    val && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => a.localeCompare(b)))
      : val,
  );
}

/** Where recorded traces live. Default: files. The platform worker supplies a database-backed store (see worker/executor.ts). */
export interface TraceStore {
  load(key: string): Promise<Trace | null>;
  save(trace: Trace): Promise<void>;
  delete(key: string): Promise<void>;
}

export const fileTraceStore: TraceStore = { load: loadTrace, save: saveTrace, delete: deleteTrace };
