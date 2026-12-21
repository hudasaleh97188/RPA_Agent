import crypto from 'node:crypto';
import type pg from 'pg';
import type { Db } from './db/index.js';

export const GENESIS = '0'.repeat(64);

export interface AuditInput {
  actor: string;
  eventType: string;
  rpaId?: number | null;
  subject: string;
  detail?: string;
  payload?: Record<string, unknown>;
  /** Only for loading history (seed). Live code never sets it. */
  at?: Date;
}

/** JSON with sorted keys, so the same record always hashes the same. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
}

export function chainHash(prev: string, rec: { ts: string; actor: string; event_type: string; rpa_id: number | null; subject: string; detail: string; payload: unknown }): string {
  return crypto.createHash('sha256').update(prev + canonical(rec)).digest('hex');
}

/** Appends one event. Must run inside a transaction on `client`: the advisory lock keeps the chain linear. */
export async function appendAudit(client: pg.PoolClient, e: AuditInput): Promise<{ seq: number; hash: string }> {
  await client.query('select pg_advisory_xact_lock(7001)');
  const last = await client.query('select hash from audit_events order by seq desc limit 1');
  const prev: string = last.rows[0]?.hash ?? GENESIS;
  const ts = (e.at ?? new Date()).toISOString();
  const rec = { ts, actor: e.actor, event_type: e.eventType, rpa_id: e.rpaId ?? null, subject: e.subject, detail: e.detail ?? '', payload: e.payload ?? {} };
  const hash = chainHash(prev, rec);
  const r = await client.query(
    'insert into audit_events (ts, actor, event_type, rpa_id, subject, detail, payload, prev_hash, hash) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning seq',
    [ts, rec.actor, rec.event_type, rec.rpa_id, rec.subject, rec.detail, JSON.stringify(rec.payload), prev, hash],
  );
  return { seq: r.rows[0].seq, hash };
}

export interface ChainReport { ok: boolean; checked: number; head: string; brokenAtSeq?: number; reason?: string; verifiedAt: string }

/** Re-computes every hash from the start and checks each link. */
export async function verifyChain(db: Db): Promise<ChainReport> {
  let prev = GENESIS, checked = 0, after = 0;
  for (;;) {
    const { rows } = await db.query('select * from audit_events where seq > $1 order by seq limit 1000', [after]);
    if (!rows.length) break;
    for (const r of rows) {
      after = r.seq;
      const rec = { ts: new Date(r.ts).toISOString(), actor: r.actor, event_type: r.event_type, rpa_id: r.rpa_id, subject: r.subject, detail: r.detail, payload: r.payload };
      if (r.prev_hash !== prev) return { ok: false, checked, head: prev, brokenAtSeq: r.seq, reason: 'link to the previous record does not match', verifiedAt: new Date().toISOString() };
      if (chainHash(prev, rec) !== r.hash) return { ok: false, checked, head: prev, brokenAtSeq: r.seq, reason: 'record content does not match its hash', verifiedAt: new Date().toISOString() };
      prev = r.hash; checked++;
    }
  }
  return { ok: true, checked, head: prev, verifiedAt: new Date().toISOString() };
}

export async function withTx<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (err) {
    await c.query('rollback').catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}
