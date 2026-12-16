/**
 * Business checks on the result, on top of the JSON Schema. Example: the filters that were actually applied
 * must be the ones the job asked for, and at least one row must come back:
 *   [{ "path": "filters.region", "equals": "GCC" }, { "path": "rows", "minCount": 1 }]
 * A failed check is sent back to the LLM like a schema error, and makes a replay fall back to the LLM.
 */
export interface Check {
  /** Dot path into the result, with [n] for array items, e.g. "filters.region" or "rows[0].month". */
  path: string;
  equals?: unknown;
  minCount?: number;
}

export function runChecks(data: unknown, checks: Check[] | undefined): string | null {
  if (!checks?.length) return null;
  const errors: string[] = [];
  for (const c of checks) {
    const value = getPath(data, c.path);
    if (c.equals !== undefined && canonical(value) !== canonical(c.equals)) {
      errors.push(`result.${c.path} is ${JSON.stringify(value)}, expected ${JSON.stringify(c.equals)}`);
    }
    if (c.minCount !== undefined) {
      const n = Array.isArray(value) ? value.length : 0;
      if (n < c.minCount) errors.push(`result.${c.path} has ${n} items, expected at least ${c.minCount}`);
    }
  }
  return errors.length ? errors.join('\n') : null;
}

export function getPath(data: unknown, path: string): unknown {
  let cur: unknown = data;
  for (const part of path.match(/[^.[\]]+/g) ?? []) {
    if (cur === null || cur === undefined) return undefined;
    cur = (cur as Record<string, unknown>)[/^\d+$/.test(part) ? Number(part) : part];
  }
  return cur;
}

function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x,
  );
}
