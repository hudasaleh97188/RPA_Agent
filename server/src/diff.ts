export interface DiffLine { sign: ' ' | '+' | '-'; text: string }

/** Line diff by longest common subsequence: enough for reading a spec change. */
export function lineDiff(a: string[], b: string[]): DiffLine[] {
  const m = a.length, n = b.length;
  const t = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const out: DiffLine[] = [];
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) { out.push({ sign: ' ', text: a[i] }); i++; j++; }
    else if (t[i + 1][j] >= t[i][j + 1]) out.push({ sign: '-', text: a[i++] });
    else out.push({ sign: '+', text: b[j++] });
  }
  while (i < m) out.push({ sign: '-', text: a[i++] });
  while (j < n) out.push({ sign: '+', text: b[j++] });
  return out;
}

/** The spec as readable lines (what an Approver reads). */
export function specLines(spec: { start_url?: string; login?: string; steps?: string[]; checks?: string[]; destination?: string }): string[] {
  return [
    `start_url: ${spec.start_url ?? ''}`,
    `login: ${spec.login ?? 'none'}`,
    'steps:', ...(spec.steps ?? []).map((s) => `  - ${s}`),
    'checks:', ...(spec.checks ?? []).map((s) => `  - ${s}`),
    `destination: ${spec.destination ?? ''}`,
  ];
}
