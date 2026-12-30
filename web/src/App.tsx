import { useEffect, useRef, useState } from 'react';

type AgentEvent =
  | { type: 'status'; message: string }
  | { type: 'thought'; text: string }
  | { type: 'tool_call'; step: number; name: string; args: unknown }
  | { type: 'tool_result'; step: number; name: string; text: string; isError: boolean }
  | { type: 'usage'; step: number; promptTokens: number; completionTokens: number }
  | {
      type: 'result';
      data: unknown;
      model: string;
      steps: number;
      usage?: {
        backend: string;
        replayed: boolean;
        llmCalls: number;
        promptTokens: number;
        completionTokens: number;
        innerPromptTokens: number;
        innerCompletionTokens: number;
        totalTokens: number;
        cost?: number;
      };
    }
  | { type: 'error'; message: string };

interface FormState {
  url: string;
  schema: string;
  instructions: string;
  username: string;
  password: string;
  loginUrl: string;
  model: string;
  maxSteps: string;
  backend: string;
  checks: string;
}

const EXAMPLES: Record<string, Pick<FormState, 'url' | 'schema' | 'instructions'>> = {
  'Hacker News top stories': {
    url: 'https://news.ycombinator.com',
    schema: JSON.stringify({ stories: [{ title: '', url: '', points: 0 }] }, null, 2),
    instructions: 'Get the top 5 stories on the front page.',
  },
  'Books to Scrape (JSON Schema)': {
    url: 'https://books.toscrape.com',
    schema: JSON.stringify(
      {
        type: 'object',
        properties: {
          books: {
            type: 'array',
            items: {
              type: 'object',
              properties: { title: { type: 'string' }, price: { type: 'number' }, inStock: { type: 'boolean' } },
              required: ['title', 'price', 'inStock'],
            },
          },
        },
        required: ['books'],
      },
      null,
      2,
    ),
    instructions: 'Open the "Travel" category and return every book listed there.',
  },
  'Login demo (the-internet)': {
    url: 'https://the-internet.herokuapp.com/login',
    schema: JSON.stringify({ loggedIn: true, flashMessage: '' }, null, 2),
    instructions: 'Log in with the provided credentials (username: tomsmith, password: SuperSecretPassword!) and report the flash message.',
  },
};

const STORAGE_KEY = 'rpa-agent-form';
const EMPTY: FormState = {
  url: '',
  schema: '',
  instructions: '',
  username: '',
  password: '',
  loginUrl: '',
  model: '',
  maxSteps: '',
  backend: '',
  checks: '',
};

function loadForm(): FormState {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (saved) return { ...EMPTY, ...saved, password: '' };
  } catch {
    // ignore
  }
  return { ...EMPTY, ...EXAMPLES['Hacker News top stories'] };
}

export default function App() {
  const [form, setForm] = useState<FormState>(loadForm);
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<Extract<AgentEvent, { type: 'result' }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [health, setHealth] = useState<{ hasApiKey: boolean; model: string; backend: string; backends: string[] } | null>(null);
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch('/api/health')
      .then((r) => r.json())
      .then(setHealth)
      .catch(() => setHealth(null));
  }, []);

  useEffect(() => {
    try {
      const { password: _omit, ...rest } = form;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(rest));
    } catch {
      // ignore
    }
  }, [form]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [events]);

  const set = (k: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const schemaError = (() => {
    if (!form.schema.trim()) return 'Required';
    try {
      JSON.parse(form.schema);
      return null;
    } catch (e) {
      return `Invalid JSON: ${(e as Error).message}`;
    }
  })();

  const checksError = (() => {
    if (!form.checks.trim()) return null;
    try {
      return Array.isArray(JSON.parse(form.checks)) ? null : 'Must be a JSON array';
    } catch (e) {
      return `Invalid JSON: ${(e as Error).message}`;
    }
  })();

  async function run(e: React.FormEvent) {
    e.preventDefault();
    if (schemaError || checksError) return;
    setEvents([]);
    setResult(null);
    setError(null);
    setRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch('/api/run', {
        method: 'POST',
        // Development sign-in: the console stores the chosen user. Replaced by OIDC in phase 5.
        headers: { 'Content-Type': 'application/json', 'x-user-id': localStorage.getItem('rpa-user') ?? '' },
        signal: controller.signal,
        body: JSON.stringify({
          url: form.url,
          outputSchema: JSON.parse(form.schema),
          instructions: form.instructions || undefined,
          credentials:
            form.username || form.password
              ? { username: form.username, password: form.password, loginUrl: form.loginUrl || undefined }
              : undefined,
          model: form.model || undefined,
          maxSteps: form.maxSteps ? Number(form.maxSteps) : undefined,
          backend: form.backend || undefined,
          checks: form.checks.trim() ? JSON.parse(form.checks) : undefined,
        }),
      });
      if (!res.ok || !res.body) throw new Error((await res.text()) || `HTTP ${res.status}`);

      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          const ev = JSON.parse(line) as AgentEvent;
          setEvents((prev) => [...prev, ev]);
          if (ev.type === 'result') setResult(ev);
          if (ev.type === 'error') setError(ev.message);
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) setError((err as Error).message);
      else setError('Stopped.');
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  }

  const status = [...events].reverse().find((e) => e.type === 'status') as { message: string } | undefined;
  const log = events.filter((e) => e.type !== 'status');

  return (
    <div className="app">
      <header>
        <h1>RPA Agent</h1>
        <p>Give it a URL and the output shape you want. It drives a browser with Playwright MCP and returns JSON.</p>
        {health && !health.hasApiKey && (
          <div className="banner">OPENROUTER_API_KEY is not set on the server. Add it to <code>.env</code> and restart.</div>
        )}
      </header>

      <main>
        <form className="panel" onSubmit={run}>
          <div className="examples">
            <span>Examples:</span>
            {Object.keys(EXAMPLES).map((name) => (
              <button
                type="button"
                key={name}
                className="chip"
                onClick={() => setForm((f) => ({ ...f, ...EXAMPLES[name] }))}
                disabled={running}
              >
                {name}
              </button>
            ))}
          </div>

          <label>
            URL
            <input type="url" required value={form.url} onChange={set('url')} placeholder="https://example.com" />
          </label>

          <label>
            Output schema
            <small>A JSON Schema, or just an example of the JSON you want back.</small>
            <textarea className="mono" rows={10} value={form.schema} onChange={set('schema')} spellCheck={false} />
            {schemaError && form.schema && <span className="field-error">{schemaError}</span>}
          </label>

          <label>
            Instructions <small>(optional)</small>
            <textarea rows={3} value={form.instructions} onChange={set('instructions')} placeholder="e.g. Search for 'laptops', sort by price, take the first 10 results" />
          </label>

          <details>
            <summary>Sign-in details (optional)</summary>
            <p className="hint">Credentials are never sent to the LLM: it types placeholders that are swapped for the real values inside the browser.</p>
            <div className="row">
              <label>
                Username / email
                <input value={form.username} onChange={set('username')} autoComplete="off" />
              </label>
              <label>
                Password
                <input type="password" value={form.password} onChange={set('password')} autoComplete="new-password" />
              </label>
            </div>
            <label>
              Login page URL <small>(if different from the start URL)</small>
              <input type="url" value={form.loginUrl} onChange={set('loginUrl')} />
            </label>
          </details>

          <details>
            <summary>Advanced</summary>
            <div className="row">
              <label>
                Model
                <input value={form.model} onChange={set('model')} placeholder={health?.model ?? 'openrouter/free'} />
              </label>
              <label>
                Max steps
                <input type="number" min={1} max={200} value={form.maxSteps} onChange={set('maxSteps')} placeholder="40" />
              </label>
            </div>
            <label>
              Browser backend
              <small>Changes how many tokens each run costs. See the README benchmark.</small>
              <select value={form.backend} onChange={set('backend')}>
                <option value="">Server default ({health?.backend ?? 'agent-browser'})</option>
                {(health?.backends ?? []).map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Result checks <small>(optional JSON, e.g. the filters that must be applied)</small>
              <textarea
                className="mono"
                rows={3}
                value={form.checks}
                onChange={set('checks')}
                spellCheck={false}
                placeholder='[{"path": "filters.region", "equals": "GCC"}, {"path": "rows", "minCount": 1}]'
              />
              {checksError && <span className="field-error">{checksError}</span>}
            </label>
          </details>

          <div className="actions">
            {running ? (
              <button type="button" className="danger" onClick={() => abortRef.current?.abort()}>
                Stop
              </button>
            ) : (
              <button type="submit" disabled={Boolean(schemaError || checksError)}>
                Run agent
              </button>
            )}
            {running && <span className="status"><span className="spinner" /> {status?.message ?? 'Starting…'}</span>}
          </div>
        </form>

        <section className="output">
          <div className="panel">
            <div className="panel-head">
              <h2>Result</h2>
              {result && (
                <button
                  className="ghost"
                  onClick={() => {
                    navigator.clipboard.writeText(JSON.stringify(result.data, null, 2));
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }}
                >
                  {copied ? 'Copied' : 'Copy'}
                </button>
              )}
            </div>
            {error && <div className="error">{error}</div>}
            {result ? (
              <>
                <p className="meta">
                  {result.steps} steps · model: {result.model}
                  {result.usage && (
                    <>
                      {' · '}
                      {result.usage.backend} ·{' '}
                      {result.usage.replayed
                        ? 'replayed from cache, 0 LLM tokens'
                        : `${result.usage.totalTokens.toLocaleString()} tokens (${result.usage.promptTokens.toLocaleString()} in / ${result.usage.completionTokens.toLocaleString()} out${
                            result.usage.innerPromptTokens ? ` + ${(result.usage.innerPromptTokens + result.usage.innerCompletionTokens).toLocaleString()} in Stagehand` : ''
                          })${result.usage.cost !== undefined ? ` · $${result.usage.cost.toFixed(4)}` : ''}`}
                    </>
                  )}
                </p>
                <pre className="mono json">{JSON.stringify(result.data, null, 2)}</pre>
              </>
            ) : (
              !error && <p className="empty">{running ? 'Working…' : 'Run the agent to see output here.'}</p>
            )}
          </div>

          <div className="panel">
            <h2>Activity</h2>
            <div className="log" ref={logRef}>
              {log.length === 0 && <p className="empty">Tool calls and the agent's reasoning will stream here.</p>}
              {log.map((ev, i) => (
                <LogItem key={i} ev={ev} />
              ))}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

function LogItem({ ev }: { ev: AgentEvent }) {
  switch (ev.type) {
    case 'thought':
      return <div className="log-item thought">💭 {ev.text}</div>;
    case 'tool_call':
      return (
        <div className="log-item call">
          <span className="step">#{ev.step}</span> <strong>{ev.name}</strong>{' '}
          <code>{JSON.stringify(ev.args)}</code>
        </div>
      );
    case 'tool_result':
      return (
        <details className={`log-item result ${ev.isError ? 'is-error' : ''}`}>
          <summary>
            {ev.isError ? '✗' : '✓'} {ev.name} result ({ev.text.length.toLocaleString()} chars)
          </summary>
          <pre className="mono">{ev.text}</pre>
        </details>
      );
    case 'usage':
      return (
        <div className="log-item thought">
          #{ev.step} tokens: {ev.promptTokens.toLocaleString()} in / {ev.completionTokens.toLocaleString()} out
        </div>
      );
    case 'result':
      return <div className="log-item done">✅ Result accepted</div>;
    case 'error':
      return <div className="log-item is-error">⚠️ {ev.message}</div>;
    default:
      return null;
  }
}
