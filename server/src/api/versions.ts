import type pg from 'pg';
import { appendAudit, withTx } from '../audit.js';
import type { User } from './auth.js';

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

type Decision = 'approve' | 'reject';

/** Builder sends a dry-run-passed version for approval. */
export async function submitVersion(pool: pg.Pool, versionId: number, user: User) {
  return withTx(pool, async (c) => {
    const v = (await c.query('select * from rpa_versions where id = $1 for update', [versionId])).rows[0];
    if (!v) throw new HttpError(404, 'Version not found');
    if (v.state !== 'dry_run_passed') throw new HttpError(409, `Only a version with a passed dry run can be submitted (it is ${v.state})`);
    if (user.role !== 'admin' && v.built_by !== user.id) throw new HttpError(403, 'Only its Builder can submit it');
    await c.query("update rpa_versions set state = 'submitted', submitted_at = now() where id = $1", [versionId]);
    await appendAudit(c, { actor: user.name, eventType: 'version.submitted', rpaId: v.rpa_id, subject: `v${v.n}`, detail: `content hash ${v.spec_hash.slice(0, 8)}…`, payload: { versionId, specHash: v.spec_hash } });
    return { state: 'submitted' };
  });
}

/**
 * An Approver approves or rejects a submitted version. Rules from the plan:
 * a second person must decide (never the Builder), and a reason is always recorded.
 */
export async function decideVersion(pool: pg.Pool, versionId: number, user: User, decision: Decision, reason: string) {
  if (!reason?.trim()) throw new HttpError(400, 'A reason is required');
  return withTx(pool, async (c) => {
    const v = (await c.query('select * from rpa_versions where id = $1 for update', [versionId])).rows[0];
    if (!v) throw new HttpError(404, 'Version not found');
    if (v.state !== 'submitted') throw new HttpError(409, `Only a submitted version can be decided (it is ${v.state})`);
    if (v.built_by === user.id) throw new HttpError(403, 'You built this version, so a second person must approve it');
    const state = decision === 'approve' ? 'approved' : 'rejected';
    await c.query('update rpa_versions set state = $2, decided_by = $3, decided_at = now(), decision_reason = $4 where id = $1', [versionId, state, user.id, reason.trim()]);
    if (decision === 'approve') {
      await c.query("update rpa_versions set state = 'retired' where rpa_id = $1 and state = 'approved' and id <> $2", [v.rpa_id, versionId]);
      await c.query('update rpas set active_version_id = $2 where id = $1', [v.rpa_id, versionId]);
    }
    await appendAudit(c, {
      actor: user.name, eventType: decision === 'approve' ? (v.kind === 'drift' ? 'drift.approved' : 'version.approved') : 'version.rejected',
      rpaId: v.rpa_id, subject: `v${v.n}`, detail: `${reason.trim()} · impact ${v.impact_class}`, payload: { versionId, specHash: v.spec_hash, impactClass: v.impact_class },
    });
    return { state };
  });
}

export async function setPaused(pool: pg.Pool, rpaId: number, user: User, paused: boolean, reason: string) {
  if (paused && !reason?.trim()) throw new HttpError(400, 'A reason is required to pause');
  return withTx(pool, async (c) => {
    const r = (await c.query('select id, name from rpas where id = $1 for update', [rpaId])).rows[0];
    if (!r) throw new HttpError(404, 'RPA not found');
    if (paused) await c.query('update rpas set paused_by = $2, paused_reason = $3, paused_at = now() where id = $1', [rpaId, user.id, reason.trim()]);
    else await c.query('update rpas set paused_by = null, paused_reason = null, paused_at = null where id = $1', [rpaId]);
    await appendAudit(c, { actor: user.name, eventType: paused ? 'rpa.paused' : 'rpa.resumed', rpaId, subject: r.name, detail: paused ? reason.trim() : '' });
    return { paused };
  });
}
