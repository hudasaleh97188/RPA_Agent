import crypto from 'node:crypto';
import type pg from 'pg';
import { appendAudit, canonical, withTx } from '../audit.js';
import { toJsonSchema } from '../schema.js';
import type { Check } from '../checks.js';
import { appTimezone } from '../tz.js';
import { describeCheck } from '../worker/executor.js';
import { parseDestination } from '../worker/destination.js';
import type { User } from './auth.js';
import { HttpError } from './versions.js';

export interface DraftInput {
  name?: string; startUrl?: string; outputSchema?: unknown; instructions?: string; checks?: Check[];
  scheduleTime?: string | null; destination?: string; credentialRef?: string; rowsPath?: string;
  impactClass?: 'low' | 'medium' | 'high'; affects?: string; personalData?: string;
}

const hashSpec = (spec: unknown) => crypto.createHash('sha256').update(canonical(spec)).digest('hex');

/** Turns the Designer form into a version spec, rejecting anything that could not run. */
export function buildSpec(i: DraftInput, base: Record<string, any> = {}): Record<string, any> {
  const spec: Record<string, any> = { ...base };
  if (i.startUrl !== undefined) {
    try { const u = new URL(i.startUrl); if (!/^https?:$/.test(u.protocol)) throw 0; } catch { throw new HttpError(400, 'Start URL must be a full http(s) address'); }
    spec.start_url = i.startUrl;
  }
  if (i.outputSchema !== undefined) {
    let schema = i.outputSchema;
    if (typeof schema === 'string') { try { schema = JSON.parse(schema); } catch { throw new HttpError(400, 'Output must be JSON: a JSON Schema or an example object'); } }
    try { toJsonSchema(schema); } catch (e) { throw new HttpError(400, `Output is not usable: ${(e as Error).message}`); }
    spec.output_schema = schema;
  }
  if (i.instructions !== undefined) { spec.instructions = i.instructions.trim(); spec.steps = spec.instructions.split('\n').map((x: string) => x.trim()).filter(Boolean); }
  if (i.checks !== undefined) {
    if (!Array.isArray(i.checks) || i.checks.some((c) => typeof c?.path !== 'string' || (c.equals === undefined && typeof c.minCount !== 'number'))) throw new HttpError(400, 'Each check needs a path and either equals or minCount');
    spec.check_defs = i.checks; spec.checks = i.checks.map(describeCheck);
  }
  if (i.credentialRef !== undefined) { spec.credential_ref = i.credentialRef.trim() || undefined; spec.login = spec.credential_ref ? `stored credential “${spec.credential_ref}”` : 'none'; }
  if (i.rowsPath !== undefined) spec.rows_path = i.rowsPath.trim() || undefined;
  if (i.destination !== undefined) { try { parseDestination(i.destination); } catch (e) { throw new HttpError(400, (e as Error).message); } spec.destination = i.destination; }
  return spec;
}

export async function createDraft(pool: pg.Pool, user: User, i: DraftInput) {
  if (!i.name?.trim()) throw new HttpError(400, 'Give the RPA a name');
  if (!i.startUrl || i.outputSchema === undefined || !i.destination) throw new HttpError(400, 'Start URL, output and destination are required');
  if (i.scheduleTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(i.scheduleTime)) throw new HttpError(400, 'Schedule time must look like 06:30');
  const spec = buildSpec({ ...i, instructions: i.instructions ?? '', checks: i.checks ?? [], credentialRef: i.credentialRef ?? '' });
  const impact = { affects: i.affects?.trim() || '', personalData: i.personalData || 'none' };
  return withTx(pool, async (c) => {
    const site = new URL(spec.start_url).hostname;
    const rpa = (await c.query('insert into rpas (name, site, destination, schedule_label, schedule_time, schedule_hours, owner_id) values ($1,$2,$3,$4,$5,24,$6) returning id', [i.name!.trim(), site, spec.destination, i.scheduleTime ? `Daily ${i.scheduleTime} ${appTimezone()}` : 'Manual only', i.scheduleTime || null, user.id])).rows[0].id as number;
    const v = (await c.query("insert into rpa_versions (rpa_id, n, state, spec, spec_hash, impact_class, impact, built_by) values ($1,1,'draft',$2,$3,$4,$5,$6) returning id", [rpa, JSON.stringify(spec), hashSpec(spec), i.impactClass ?? 'low', JSON.stringify(impact), user.id])).rows[0].id as number;
    await appendAudit(c, { actor: user.name, eventType: 'rpa.created', rpaId: rpa, subject: i.name!.trim(), detail: `Draft v1 · ${site}`, payload: { versionId: v } });
    return { rpaId: rpa, versionId: v };
  });
}

/** A new draft copied from the active version (or the newest one), for changing a running RPA. */
export async function newVersion(pool: pg.Pool, user: User, rpaId: number) {
  return withTx(pool, async (c) => {
    const r = (await c.query('select id, name, owner_id, active_version_id from rpas where id = $1 for update', [rpaId])).rows[0];
    if (!r) throw new HttpError(404, 'RPA not found');
    if (user.role !== 'admin' && r.owner_id !== user.id) throw new HttpError(403, 'Only the owner can change this RPA');
    const open = (await c.query("select n from rpa_versions where rpa_id = $1 and state in ('draft','dry_run_passed','submitted') and kind = 'spec'", [rpaId])).rows[0];
    if (open) throw new HttpError(409, `Version ${open.n} is still open. Finish or reject it first.`);
    const src = (await c.query('select spec, impact_class, impact from rpa_versions where id = coalesce($2, (select id from rpa_versions where rpa_id = $1 order by n desc limit 1))', [rpaId, r.active_version_id])).rows[0];
    const n = (await c.query('select max(n) + 1 as n from rpa_versions where rpa_id = $1', [rpaId])).rows[0].n;
    const v = (await c.query("insert into rpa_versions (rpa_id, n, state, spec, spec_hash, impact_class, impact, built_by) values ($1,$2,'draft',$3,$4,$5,$6,$7) returning id", [rpaId, n, JSON.stringify(src.spec), hashSpec(src.spec), src.impact_class, JSON.stringify(src.impact), user.id])).rows[0].id as number;
    await appendAudit(c, { actor: user.name, eventType: 'version.created', rpaId, subject: `v${n}`, detail: 'Copied from the active version', payload: { versionId: v } });
    return { versionId: v, n };
  });
}

/** Edits an open version. Any edit clears the dry run: the new spec has to be proven again. */
export async function editVersion(pool: pg.Pool, user: User, versionId: number, i: DraftInput) {
  return withTx(pool, async (c) => {
    const v = (await c.query('select * from rpa_versions where id = $1 for update', [versionId])).rows[0];
    if (!v) throw new HttpError(404, 'Version not found');
    if (user.role !== 'admin' && v.built_by !== user.id) throw new HttpError(403, 'Only its Builder can edit it');
    if (!['draft', 'dry_run_passed', 'rejected'].includes(v.state)) throw new HttpError(409, `A ${v.state} version cannot be edited. Create a new version instead.`);
    const spec = buildSpec(i, v.spec);
    const impact = { ...v.impact, ...(i.affects !== undefined ? { affects: i.affects.trim() } : {}), ...(i.personalData !== undefined ? { personalData: i.personalData } : {}) };
    await c.query("update rpa_versions set spec = $2, spec_hash = $3, state = 'draft', trace = null, sample = '[]', impact = $4, impact_class = $5 where id = $1", [versionId, JSON.stringify(spec), hashSpec(spec), JSON.stringify(impact), i.impactClass ?? v.impact_class]);
    if (i.destination !== undefined && v.n === 1 && !(await c.query('select 1 from rpas where id = $1 and active_version_id is not null', [v.rpa_id])).rowCount) await c.query('update rpas set destination = $2 where id = $1', [v.rpa_id, spec.destination]);
    await appendAudit(c, { actor: user.name, eventType: 'version.edited', rpaId: v.rpa_id, subject: `v${v.n}`, detail: 'Spec changed; dry run must be repeated', payload: { versionId } });
    return { state: 'draft' };
  });
}

export async function requestDryRun(pool: pg.Pool, user: User, versionId: number) {
  return withTx(pool, async (c) => {
    const v = (await c.query('select v.*, r.name from rpa_versions v join rpas r on r.id = v.rpa_id where v.id = $1 for update of v', [versionId])).rows[0];
    if (!v) throw new HttpError(404, 'Version not found');
    if (user.role !== 'admin' && v.built_by !== user.id) throw new HttpError(403, 'Only its Builder can run it');
    if (!['draft', 'dry_run_passed', 'rejected'].includes(v.state)) throw new HttpError(409, `A ${v.state} version cannot be dry-run`);
    const job = await c.query("insert into run_jobs (rpa_id, version_id, trigger, triggered_by) values ($1,$2,'dry_run',$3) on conflict do nothing returning id", [v.rpa_id, versionId, user.id]);
    if (!job.rowCount) throw new HttpError(409, 'A run for this RPA is already queued or running');
    await appendAudit(c, { actor: user.name, eventType: 'dry_run.queued', rpaId: v.rpa_id, subject: `${v.name} · v${v.n}`, detail: '', payload: { jobId: job.rows[0].id, versionId } });
    return { jobId: job.rows[0].id };
  });
}
