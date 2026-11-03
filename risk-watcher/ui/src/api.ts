export type Relevance = 'High' | 'Medium' | 'Low';
export type Domain = 'Food' | 'Animal' | 'Plant';
export type AnalystStatus = 'New' | 'Follow-up' | 'False positive' | 'Closed';

export interface RiskEvent {
  event_id: string;
  first_seen: string;
  last_updated: string;
  domain: Domain;
  hazard: string;
  hazard_category: string;
  product: string | null;
  species: string | null;
  origin_country: string | null;
  affected_countries: string[];
  uae_relevance: Relevance;
  relevance_reason: string;
  summary_en: string;
  summary_ar: string;
  analyst_status: AnalystStatus;
  analyst_note: string;
  source_ids: string[];
  item_count: number;
  last_run_id: string | null;
  is_new_in_run: boolean;
  links?: { source: string; url: string; title: string }[];
  labels_ar?: { hazard: string; subject: string; origin: string };
}

export interface RawItem {
  id: string;
  source_id: string;
  source_name: string;
  title: string;
  url: string;
  text: string;
  lang: string;
  published_at: string | null;
  fetched_at: string;
  run_id: string;
  classification: { method: string; confidence: number; hazard: string | null } | null;
}

export interface SourceHealth {
  source_id: string;
  name: string;
  status: 'ok' | 'failed' | 'skipped' | 'fallback' | 'running';
  items: number;
  error: string;
  duration_s: number;
  method: string;
}

export interface RunReport {
  run_id: string;
  started_at: string;
  finished_at: string | null;
  trigger: string;
  status: 'running' | 'succeeded' | 'failed';
  llm: string;
  sources_ok: number;
  sources_failed: number;
  items_fetched: number;
  items_kept: number;
  events_created: number;
  events_updated: number;
  counts: Record<Relevance, number>;
  health: SourceHealth[];
  published_teams: boolean;
  error: string;
}

export interface Digest {
  run: RunReport | null;
  date: string;
  high: RiskEvent[];
  medium: RiskEvent[];
  low_count: number;
  counts: Record<Relevance, number>;
  health: string;
  empty: boolean;
}

export interface Facets {
  uae_relevance: Record<string, number>;
  domain: Record<string, number>;
  analyst_status: Record<string, number>;
  origins: { country: string; n: number }[];
  total: number;
}

export interface Overview {
  version: string;
  now: string;
  timezone: string;
  llm: 'claude' | 'rules';
  model: string | null;
  outputs: { teams: boolean; sheets: boolean };
  schedule: { enabled: boolean; time: string; next: string };
  running: boolean;
  digest: Digest;
  facets: Facets;
  trend: { date: string; High: number; Medium: number; Low: number }[];
  sources: { total: number; enabled: number; failing: number };
}

export interface SourceRow {
  id: string;
  name: string;
  domain: string;
  lang: string[];
  priority: 'P1' | 'P2' | 'P3';
  method: string;
  access: string;
  enabled: boolean;
  url: string;
  has_fallback: boolean;
  prefiltered: boolean;
  state: {
    last_success_at?: string | null;
    last_run_at?: string | null;
    last_status?: string | null;
    last_error?: string | null;
    last_items?: number;
    consecutive_failures?: number;
    method?: string;
  };
}

export type LiveEvent =
  | { type: 'run'; status: 'running'; run_id: string; llm: string; ts: string }
  | { type: 'stage'; stage: string; status: 'running' | 'done'; detail: string; ts: string }
  | ({ type: 'source'; ts: string } & SourceHealth)
  | { type: 'log'; message: string; level?: 'warn' | 'error'; ts: string }
  | { type: 'done'; report: RunReport; ts: string };

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...init });
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (body?.detail) msg = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail);
    } catch {
      /* not JSON */
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  overview: () => req<Overview>('/api/overview'),
  events: (params: Record<string, string | undefined>) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][]);
    return req<{ events: RiskEvent[]; facets: Facets }>(`/api/events?${qs}`);
  },
  event: (id: string) => req<{ event: RiskEvent; items: RawItem[] }>(`/api/events/${encodeURIComponent(id)}`),
  patchEvent: (id: string, body: { analyst_status?: AnalystStatus; analyst_note?: string }) =>
    req<{ event: RiskEvent }>(`/api/events/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  sources: () => req<{ sources: SourceRow[] }>('/api/sources'),
  testSource: (id: string) =>
    req<{ health: SourceHealth; items: { title: string; url: string; published_at: string | null; lang: string; passes_filter: boolean; filter_reason: string }[] }>(
      `/api/sources/${encodeURIComponent(id)}/test`,
      { method: 'POST' },
    ),
  runs: () => req<{ runs: RunReport[]; running: boolean }>('/api/runs'),
  startRun: (publish: boolean) => req<{ started: boolean; stages: string[] }>('/api/runs', { method: 'POST', body: JSON.stringify({ publish }) }),
  teamsCard: (runId: string) => req<{ attachments: { content: AdaptiveCard }[] }>(`/api/runs/${encodeURIComponent(runId)}/teams`),
  publish: (runId: string) => req<{ published: boolean }>(`/api/runs/${encodeURIComponent(runId)}/publish`, { method: 'POST' }),
};

export interface AdaptiveElement {
  type: string;
  text?: string;
  weight?: string;
  size?: string;
  isSubtle?: boolean;
  color?: string;
  style?: string;
  rtl?: boolean;
  horizontalAlignment?: string;
  items?: AdaptiveElement[];
  columns?: AdaptiveElement[];
  facts?: { title: string; value: string }[];
  separator?: boolean;
}
export interface AdaptiveCard {
  body: AdaptiveElement[];
  actions?: { type: string; title: string; url: string }[];
}
