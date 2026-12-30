import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

// Return NUMERIC and BIGINT as numbers: our values are small.
pg.types.setTypeParser(1700, Number);
pg.types.setTypeParser(20, Number);

export function createPool(url = process.env.DATABASE_URL || 'postgres://rpa:rpa@localhost:5432/rpa'): pg.Pool {
  return new pg.Pool({ connectionString: url, max: 10 });
}

export async function migrate(pool: pg.Pool): Promise<void> {
  const sql = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'schema.sql'), 'utf8');
  await pool.query(sql);
}

export type Db = pg.Pool | pg.PoolClient;
