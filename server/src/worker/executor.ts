import crypto from 'node:crypto';
import { runAgent as realRunAgent, type AgentEvent, type RunInput } from '../agent.js';
import { runChecks, type Check } from '../checks.js';
import type { Trace, TraceStore } from '../replay.js';
import { canonical } from '../audit.js';
import { isBackendName } from '../backends/index.js';

export interface StepRec { how: 'replay' | 'llm'; call: string; result: string; status: 'ok' | 'failed'; durationMs: number }
export interface ExecResult {
  path: 'replay' | 'llm';
  status: 'success' | 'failed';
  /** The recorded steps no longer worked and the LLM had to repair the run. */
  drift: boolean;
  steps: StepRec[];
  checks: { label: string; passed: boolean }[];
  rows: number;
  tokens: number;
  costUsd: number;
  outputHash: string | null;
  data?: unknown;
  error: string | null;
  /** True for network errors and timeouts: worth retrying. A changed site is not. */
  transient?: boolean;
  /** A trace recorded by an LLM run. It is never made the baseline here: the worker decides. */
  newTrace?: Trace | null;
}

export interface ExecContext {
  rpa: { id: number; name: string; site: string };
  version: { id: number; n: number; spec: Spec; trace: Trace | null };
  signal: AbortSignal;
}
export interface Executor { run(ctx: ExecContext): Promise<ExecResult> }

/** The parts of a version's spec the executor reads. Older, text-only specs still load but cannot run. */
export interface Spec {
  start_url?: string;
  output_schema?: unknown;
  instructions?: string;
  check_defs?: Check[];
  credential_ref?: string;
  rows_path?: string;
  backend?: RunInput['backend'];
  demo_outcome?: 'replay' | 'drift' | 'fail';
  demo_rows?: number;
}

const TRANSIENT = /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|fetch failed|timed? ?out|\b429\b|\b5\d\d\b|rate.?limit/i;
export const hashOf = (data: unknown) => crypto.createHash('sha256').update(canonical(data)).digest('hex');

export function countRows(data: unknown, rowsPath?: string): number {
  if (rowsPath) { const v = rowsPath.split('.').reduce<any>((o, k) => o?.[k], data); return Array.isArray(v) ? v.length : 0; }
  if (Array.isArray(data)) return data.length;
  if (data && typeof data === 'object') { const a = Object.values(data).find(Array.isArray); return a ? (a as unknown[]).length : 1; }
  return 0;
}

/** Credentials come from the environment by reference name (RPA_CRED_<REF>_USERNAME / _PASSWORD) until the vault exists (phase 5). */
export function credentialsFor(ref: string | undefined, env = process.env) {
  if (!ref) return undefined;
  const k = ref.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  const username = env[`RPA_CRED_${k}_USERNAME`], password = env[`RPA_CRED_${k}_PASSWORD`];
  return username || password ? { username, password } : undefined;
}

/**
 * A replay trace only matches the backend that recorded it. So a version keeps the backend of its approved
 * trace, and changing the default backend never turns existing RPAs into drift.
 */
export function backendFor(spec: Spec, baseline: Trace | null | undefined): RunInput['backend'] {
  if (spec.backend) return spec.backend;
  return baseline && isBackendName(baseline.backend) ? baseline.backend : undefined;
}

/** Runs the real browser agent: replays the approved trace with no LLM, and falls back to the LLM when the site changed. */
export class AgentExecutor implements Executor {
  constructor(private runAgent: typeof realRunAgent = realRunAgent) {}

  async run({ version, signal }: ExecContext): Promise<ExecResult> {
    const spec = version.spec;
    const base: ExecResult = { path: 'llm', status: 'failed', drift: false, steps: [], checks: [], rows: 0, tokens: 0, costUsd: 0, outputHash: null, error: null };
    if (!spec.start_url || spec.output_schema === undefined) return { ...base, error: 'This version has no start_url or output_schema, so it cannot run yet. Edit it in the Designer.' };

    const baseline = version.trace;
    let captured: Trace | null = null;
    const traces: TraceStore = {
      load: async (key) => (baseline && baseline.key === key ? baseline : null),
      save: async (t) => { captured = t; },
      delete: async () => {},                       // the approved baseline is never deleted by a run
    };

    const steps: StepRec[] = [];
    let phase: 'replay' | 'llm' = baseline ? 'replay' : 'llm';
    let pending: { call: string; at: number } | null = null;
    const emit = (e: AgentEvent) => {
      if (e.type === 'tool_call') pending = { call: `${e.name} ${JSON.stringify(e.args)}`, at: Date.now() };
      else if (e.type === 'tool_result' && pending) { steps.push({ how: phase, call: pending.call, result: e.text.slice(0, 300), status: e.isError ? 'failed' : 'ok', durationMs: Date.now() - pending.at }); pending = null; }
      else if (e.type === 'status' && /^Replay (stopped|result rejected)/.test(e.message)) steps.push({ how: 'replay', call: 'replay', result: e.message, status: 'failed', durationMs: 0 });
      else if (e.type === 'status' && /^Replay failed/.test(e.message)) phase = 'llm';
    };

    let usage: { replayed: boolean; totalTokens: number; cost?: number } = { replayed: false, totalTokens: 0 };
    const off = (e: AgentEvent) => { emit(e); if (e.type === 'result') usage = e.usage; };
    try {
      const data = await this.runAgent({
        url: spec.start_url, outputSchema: spec.output_schema, instructions: spec.instructions, checks: spec.check_defs, backend: backendFor(spec, baseline),
        credentials: credentialsFor(spec.credential_ref), traces,
      }, off, signal);
      const rows = countRows(data, spec.rows_path);
      const checks = [{ label: 'Output matches the schema', passed: true }, ...(spec.check_defs ?? []).map((c) => ({ label: describeCheck(c), passed: runChecks(data, [c]) === null }))];
      const replayed = usage.replayed;
      return { ...base, path: replayed ? 'replay' : 'llm', status: 'success', drift: Boolean(baseline) && !replayed, steps, checks, rows, tokens: usage.totalTokens, costUsd: usage.cost ?? 0, outputHash: hashOf(data), data, newTrace: replayed ? null : captured };
    } catch (err) {
      const msg = (err as Error).message || String(err);
      return { ...base, steps, tokens: usage.totalTokens, error: msg, transient: signal.aborted || TRANSIENT.test(msg), drift: false };
    }
  }
}
export const describeCheck = (c: Check) => c.equals !== undefined ? `${c.path} equals ${JSON.stringify(c.equals)}` : `${c.path} has at least ${c.minCount} items`;

/** Simulated runs for local development without a browser or an LLM key. Clearly labelled in the run's steps. */
export class DemoExecutor implements Executor {
  async run({ version }: ExecContext): Promise<ExecResult> {
    const o = version.spec.demo_outcome ?? 'replay', rows = version.spec.demo_rows ?? 100;
    const ok = (call: string, how: 'replay' | 'llm' = 'replay'): StepRec => ({ how, call, result: 'Simulated (demo executor).', status: 'ok', durationMs: 5 });
    const data = { rows: Array.from({ length: rows }, (_, i) => ({ n: i })) };
    const mk = (over: Partial<ExecResult>): ExecResult => ({ path: 'replay', status: 'success', drift: false, steps: [ok('navigate start_url')], checks: [{ label: 'Output matches the schema', passed: true }], rows, tokens: 0, costUsd: 0, outputHash: hashOf(data), data, error: null, ...over });
    if (o === 'fail') return mk({ status: 'failed', rows: 0, outputHash: null, data: undefined, error: 'Simulated failure', checks: [{ label: 'At least one row', passed: false }], steps: [ok('navigate start_url'), { how: 'replay', call: 'click button “Apply filter”', result: 'Not found by role + name', status: 'failed', durationMs: 5 }] });
    if (o === 'drift') return mk({ path: 'llm', drift: Boolean(version.trace), tokens: 19000, costUsd: 0.03, steps: [ok('navigate start_url'), { how: 'replay', call: 'click button “Apply filter”', result: 'Not found by role + name', status: 'failed', durationMs: 5 }, ok('click button “Apply filters”', 'llm')], newTrace: { key: 'demo', backend: 'demo', url: version.spec.start_url ?? '', createdAt: new Date().toISOString(), steps: [], extract: { name: 'browser_evaluate', args: {} } } });
    return mk({});
  }
}
