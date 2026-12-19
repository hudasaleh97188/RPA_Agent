import fs from 'node:fs/promises';
import path from 'node:path';
import type pg from 'pg';

export interface Destination { kind: 'table' | 'file' | 'none'; name: string }
const NAME = /^[a-z][a-z0-9_]{0,40}$/;

/** "table:licences" (a table in the `output` schema), "file:prices" (JSON files in OUTPUT_DIR), or "none" (record only). */
export function parseDestination(d: string): Destination {
  if (d === 'none') return { kind: 'none', name: '' };
  const [kind, name] = d.split(':');
  if ((kind !== 'table' && kind !== 'file') || !NAME.test(name ?? '')) throw new Error(`Bad destination "${d}". Use table:<name>, file:<name> or none (lowercase letters, digits and _, starting with a letter).`);
  return { kind, name };
}

/** The rows of a result: the array at rowsPath, else the first array property, else the value itself as one row. */
export function extractRows(data: unknown, rowsPath?: string): unknown[] {
  if (rowsPath) { const v = rowsPath.split('.').reduce<any>((o, k) => o?.[k], data); return Array.isArray(v) ? v : []; }
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') { const a = Object.values(data).find(Array.isArray); return a ? (a as unknown[]) : [data]; }
  return data === undefined ? [] : [data];
}

export interface Delivery { runId: number; sourceUrl: string; extractedAt: Date; rows: unknown[] }

/**
 * Writes the rows in one transaction with run_id, source_url and extracted_at on every row (data lineage).
 * Idempotent: delivering the same run_id again replaces its rows, never duplicates them.
 */
export async function deliver(pool: pg.Pool, dest: Destination, d: Delivery): Promise<string> {
  if (dest.kind === 'none') return 'No destination: result recorded only';
  if (dest.kind === 'table') {
    const c = await pool.connect();
    try {
      const t = `output."${dest.name}"`;
      await c.query('begin');
      await c.query('create schema if not exists output');
      await c.query(`create table if not exists ${t} (run_id int not null, row_n int not null, source_url text, extracted_at timestamptz not null, data jsonb not null, primary key (run_id, row_n))`);
      await c.query(`create or replace view output."${dest.name}_latest" as select * from ${t} where run_id = (select max(run_id) from ${t})`);
      await c.query(`delete from ${t} where run_id = $1`, [d.runId]);
      await c.query(`insert into ${t} select $1, (w.ord - 1)::int, $2, $3, w.value from jsonb_array_elements($4::jsonb) with ordinality as w(value, ord)`, [d.runId, d.sourceUrl, d.extractedAt, JSON.stringify(d.rows)]);
      await c.query('commit');
    } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
    return `output.${dest.name}`;
  }
  const dir = path.join(process.env.OUTPUT_DIR || path.resolve('output'), dest.name);
  await fs.mkdir(dir, { recursive: true });
  const body = JSON.stringify({ run_id: d.runId, source_url: d.sourceUrl, extracted_at: d.extractedAt, rows: d.rows }, null, 2);
  await fs.writeFile(path.join(dir, `run-${d.runId}.json`), body);
  await fs.writeFile(path.join(dir, 'latest.json.tmp'), body);
  await fs.rename(path.join(dir, 'latest.json.tmp'), path.join(dir, 'latest.json'));
  return path.join(dir, `run-${d.runId}.json`);
}
