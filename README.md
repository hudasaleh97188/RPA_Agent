# RPA Agent

An LLM-driven browser automation agent. You give it:

- a **URL** to start from,
- the **output schema** you want back (a JSON Schema, or just an example JSON object),
- optional **instructions** (e.g. "search for laptops and take the first 10 results"),
- optional **sign-in details**,

and it drives a real Chromium browser through the [Playwright MCP](https://github.com/microsoft/playwright-mcp) server until it can return JSON that validates against your schema.

The LLM is any model on [OpenRouter](https://openrouter.ai). The default is `openrouter/free`, which routes each request to a free model that supports tool calling.

![UI screenshot](docs/screenshot.png)

## Quick start

Requires Node.js 22+.

```bash
npm install
npx playwright install chromium     # one-time browser download
cp .env.example .env                # then put your OpenRouter key in OPENROUTER_API_KEY
npm run dev
```

Open http://localhost:5173, pick an example or fill in your own, and click **Run agent**. Tool calls, the model's reasoning and the final JSON stream into the page as the run goes.

Set `HEADLESS=false` in `.env` to watch the browser while the agent works.

### Production build

```bash
npm run build && npm start          # UI + API on http://localhost:8787
```

### CLI

```bash
npm run cli -w server -- https://news.ycombinator.com '{"stories":[{"title":"","points":0}]}' "top 5 stories"
# with credentials: RPA_USERNAME=... RPA_PASSWORD=... npm run cli -w server -- ...
```

## How it works

```
React UI ──POST /api/run──▶ Express server ──▶ agent loop ──▶ OpenRouter (tool calling)
   ▲                                              │
   └──────── NDJSON event stream ◀────────────────┤
                                                  ▼
                                   Playwright MCP (stdio child process) ──▶ Chromium
```

1. Each run starts its own isolated browser session (no cookies or profile carry over between runs). If a recorded trace exists for the same job, it is replayed first with no LLM.
2. The model gets the browser tools of the chosen backend (see [Saving tokens](#saving-tokens-browser-backends-and-replay)) plus two of ours:
   - `submit_result`, whose parameters are **your schema**. Results are validated with Ajv, and validation errors are sent back so the model can fix them.
   - `give_up`, for when the task is impossible (bad login, missing page).
3. The page is described to the model through Playwright's accessibility snapshots, which are text, so free models without vision can work with it. Older snapshots are trimmed from the history to fit small context windows.

### Credentials stay out of the LLM

The model is only told about `{{USERNAME}}` and `{{PASSWORD}}` placeholders. It types those, and the server swaps in the real values just before the call reaches the browser. The real values are also redacted from every page snapshot before it goes back to the model or the UI.

## Operations console (production platform, phase 1)

A console for people who design, approve, schedule and watch RPAs. Pages: Overview, RPA detail, Run detail, Approvals (with a two-person rule), Audit log (hash-chained), Platform, and a preview of the Designer. The page designs are in the design canvas; the full plan is the "RPA Agent Platform — production plan" doc.

```bash
# PostgreSQL 16 with a database named rpa (see DATABASE_URL in .env.example)
npm run dev            # console at http://localhost:5173, API on :8787
npm test -w server     # needs a second database, rpa_test, on the same server
```

On first start in development the server creates the tables and loads sample data (`SEED_SAMPLE_DATA=false` to skip). The earlier single-run tool is still at `/playground.html`.

What is real in this phase: versions and approvals (a version's Builder can never approve it; a reason is always recorded), health status per RPA computed from its runs, and an append-only audit table. The database rejects UPDATE, DELETE and TRUNCATE on it, every record stores `sha256(previous hash + record)`, and `GET /api/audit/verify` re-computes the whole chain.

**Scheduler and workers (phase 2).** `npm run worker -w server` starts the scheduler and workers (for development, `EMBEDDED_WORKER=true` runs them inside the server). The queue is a PostgreSQL table, not pg-boss: one job per RPA at a time, one run per target site at a time, `FOR UPDATE SKIP LOCKED` claiming, heartbeats with a stale-job reaper, a 10-minute timeout, and two retries with backoff for network errors only. A slot that does not start within 30 minutes is recorded as a missed run. A run replays the approved trace with no LLM; if the site changed, the LLM repairs the run, the data is delivered, the run is flagged as drift, and the new trace is stored as a separate version that needs an Approver. The approved baseline is never overwritten by a run. Failures and drift send a message to `ALERT_WEBHOOK_URL` (a Teams/Slack-style webhook) and are always written to the audit log. `EXECUTOR=demo` simulates runs for development without a browser or LLM key.

**Designing an RPA (phase 3, form-based).** `New RPA` takes the start URL, the steps in plain words, the output shape, checks, sign-in reference, destination, schedule and impact. It saves a draft. A dry run executes it for real in an isolated browser, proves the checks, records the replay baseline and shows a sample of the data; nothing is delivered. The Builder then submits it and a second person approves it, and only then does it run on its schedule. Editing a version clears its dry run. `New version` on a live RPA copies it into a new draft.

**Destinations.** `table:<name>` writes to `output.<name>` in the same PostgreSQL (columns: `run_id`, `row_n`, `source_url`, `extracted_at`, `data` as JSON; plus a `<name>_latest` view), `file:<name>` writes `run-<id>.json` and `latest.json` under `OUTPUT_DIR`, and `none` only records the run. Delivery is one transaction per run and idempotent by `run_id`. A row count that moves more than 10% from the last good run is held, not delivered, and the run fails with an alert; set `row_tolerance` in the spec (null turns it off).

**Time zone.** Daily schedules use `APP_TIMEZONE` (an IANA name such as `Europe/London`, default `UTC`), with daylight saving handled. Times in the console show in your browser's zone.

Until the vault exists (phase 5), sign-in credentials come from `RPA_CRED_<REF>_USERNAME` and `_PASSWORD` environment variables, where `<REF>` is the credential name in upper case with `_` for other characters.

What is not built yet, and the console says so rather than faking it: the live Designer walk-through with screenshot picking, SQL Server and other destinations, backups and disk metrics (phase 4), and real sign-in with Entra ID and the egress proxy (phase 5). Until then sign-in is a development user switcher, which is not secure and refuses to run in production unless `AUTH_MODE=dev` is set on purpose. The existing `/api/run` now needs a Builder or Admin for the same reason.

## Saving tokens: browser backends and replay

The agent can drive the browser five ways (`BROWSER_BACKEND`, `--backend`, or **Advanced → Browser backend** in the UI), and it can replay a recorded run with no LLM at all. Every run now reports its token use (per LLM call in the activity log, and a total next to the result).

| Backend | What the LLM sees |
| --- | --- |
| `mcp-full` | All 25 Playwright MCP tools, full page snapshot after every action |
| `mcp-curated` | 14 Playwright MCP tools, full snapshots |
| `mcp-minimal` | 4 tools (navigate, snapshot, click, type), full snapshots. No eval, so no replay |
| `agent-browser` (default) | 7 short tools on [agent-browser](https://github.com/vercel-labs/agent-browser): interactive-only snapshots, only the changes after a click, content read on demand with `browser_eval` |
| `stagehand` | 4 tools on [Stagehand](https://github.com/browserbase/stagehand) v3 (`navigate`, `act`, `observe`, `extract`). The page goes to Stagehand's own LLM, and those tokens are counted too |

**Replay (on by default, `RPA_REPLAY=off` to disable).** When a run ends with the model submitting exactly the JSON that one eval call returned, the browser steps and that call are saved in `.rpa-cache/replays/`. The next run with the same backend, URL, instructions and schema replays them with **zero LLM calls**. If a step fails, or the result is empty or no longer matches the schema (the site changed), the agent runs the LLM as usual and records a new trace. Traces keep the `{{USERNAME}}`/`{{PASSWORD}}` placeholders, never real credentials. Works with `mcp-full`, `mcp-curated` and `agent-browser`.

### Benchmark

`npm run bench -w server` runs the same task on every backend in a real Chrome, with no API key: an FAO-style page (`server/bench/site/`) where the agent must accept a cookie banner, open the *Monthly* tab and return all 24 rows. Each backend follows the path a good model would take, and at every turn the benchmark rebuilds the exact request this agent sends (system prompt, tool schemas, compacted history) and counts tokens with `o200k_base`. Stagehand's internal LLM calls go to a local mock endpoint that records their size. The replay rows call the real `runAgent` with no API key, which proves no LLM call happened.

Results on 16 Dec 2026 (`@playwright/mcp` 0.0.87, `agent-browser` 0.45.1, Stagehand 3.7.5):

| Approach | LLM turns | Tool schemas per turn | Biggest page state | Total tokens | vs `mcp-full` |
| --- | ---: | ---: | ---: | ---: | ---: |
| `mcp-full` | 5 | 4,400 | 5,077 | 54,583 | baseline |
| `mcp-curated` (eval, enables replay) | 5 | 2,384 | 5,077 | 44,503 | -18% |
| `mcp-curated`, reading the snapshot | 4 | 2,384 | 5,077 | 33,644 | -38% |
| `mcp-minimal` | 4 | 831 | 5,077 | 27,432 | -50% |
| **`agent-browser`** | 5 | 667 | 3,155 | **20,025** | **-63%** |
| `stagehand`, 1st run | 5 | 460 | 1,272 | 24,924 (17,307 inside Stagehand) | -54% |
| `stagehand`, 2nd run (action cache) | 5 | 460 | 1,272 | 15,594 (7,977 inside Stagehand) | -71% |
| **replay**, any run after the first | 0 | 0 | 0 | **0** | **-100%** |

Full numbers: `server/bench/results/latest.md` and `latest.json`.

What this shows:

- **For scheduled runs, replay wins by far**: after one successful run, the same job costs nothing until the site changes. Pair it with `agent-browser` so the runs that do need the LLM are cheap too.
- **Tool schemas are paid on every turn.** The full Playwright MCP tool list costs about 4,400 tokens per turn. Cutting it to 4 tools halves the run, before any other change.
- **Page state is the other big cost.** Full Playwright snapshots (about 5,000 tokens here) are re-sent in the history on the next turns. agent-browser sends interactive elements only and, after a click, only what changed (the cookie click returned 4 lines).
- **Stagehand moves tokens rather than removing them.** The agent's own prompt is the smallest of all (about 7,600 tokens), but each `act`/`extract` sends the page to Stagehand's LLM. Its action cache removed the two `act` calls on the second run; `extract` is not cached. The mock gave perfect answers, so a real model can only add calls.
- **An eval step costs one more turn** (44.5k vs 33.6k for `mcp-curated`) but makes the run replayable, so it pays back from the second run.

When another option is the better choice:

- **The data has an API or a CSV link**: skip the browser. A plain HTTP fetch costs no tokens and is the most reliable.
- **Small or free models**: `mcp-minimal` or `agent-browser`. Fewer tools also means fewer wrong tool picks. `mcp-minimal` has no fill/select tools, so it is a bad fit for forms.
- **Sites that change layout often, or tasks described in words** ("click the second result's price"): `stagehand`. It self-heals selectors, at the cost of its inner LLM calls.
- **You must stay on your own model endpoint** (OpenRouter, a sovereign or on-prem OpenAI-compatible endpoint): all backends work, but use Stagehand **v3**. In Stagehand v4 (4.5.0) the model setting takes `openai/`, `anthropic/`, `google/`, `groq/` or `cerebras/` model names with a key and headers, and has no `baseURL` field (its `source: "client"` option was not tested here).
- **Screenshots**: none of these send images. This agent already runs Playwright MCP with `--image-responses omit`.

Caveats: one page and one task, scripted model choices, and `o200k_base` counts, which differ a little from other models' tokenizers. Real sites are usually bigger than the test page, which widens the gap between snapshot-heavy and compact backends. Use the token totals the agent now reports to check this on your own sources.

### Logins, accuracy and replay safety

`npm run replay-check -w server` tests a login → filter → extract job (`server/bench/site/portal.html`) on `agent-browser` and `mcp-curated`, with no API key. Latest results: `server/bench/results/replay-check.md`.

- **Credentials.** The model only ever types `{{USERNAME}}` / `{{PASSWORD}}`. With Playwright MCP, the real values go to the browser over the MCP stdio pipe. With agent-browser, the field is focused and its value set by a script sent on **stdin**, so the password never appears in a command line (the test checks all ~130 agent-browser commands) and is never written to disk. The script refuses to fill unless the page is on the login origin (`loginUrl`, else the start URL), so a redirect to another site cannot receive the password. Values are set with the native setter plus `input`/`change` events, which React, Angular and Vue forms pick up. Traces store placeholders only.
- **Replay finds elements by role and name, not by position.** Refs like `e12` are renumbered whenever a page changes. Replaying a recorded ref after the site inserted a *Reset* button would have clicked *Reset* instead of *Apply filter* (the test shows this). Each recorded action now stores the element's role and accessible name (`button "Apply filter"`) and looks up its current ref before acting. If the element is gone or ambiguous, replay stops and the LLM takes over.
- **Result checks.** The JSON Schema only checks the shape of the data. `checks` also checks the content, e.g. that the filters actually applied are the ones asked for:
  ```bash
  npm run cli -w server -- <url> '<schema>' "instructions" --backend agent-browser \
    --checks '[{"path":"filters.region","equals":"GCC"},{"path":"rows","minCount":1}]'
  ```
  The model is told to return the values that prove each check. A failed check goes back to the model like a schema error, and makes a replay fall back to the LLM. Put the applied filters in your output schema so they can be checked.
- **Not covered:** one-time codes, MFA and CAPTCHAs need a person. Replay compares role and name, not wording changes that keep the same label; keep `checks` on anything that matters.

### Using the backends

```bash
# agent-browser needs a Chrome: point it at one, or run `npx agent-browser install` once
npm run cli -w server -- <url> '<schema>' "instructions"            # agent-browser (default)
npm run cli -w server -- <url> '<schema>' --backend mcp-minimal --no-replay

# Stagehand v3 is optional
npm install @browserbasehq/stagehand@3 -w server
STAGEHAND_MODEL=openai/openai/gpt-4.1-mini npm run cli -w server -- <url> '<schema>' --backend stagehand
```

### Why agent-browser as the default?

It used the fewest tokens of the backends that support replay (20,025 vs 44,503 for `mcp-curated` in the benchmark). It sends interactive elements only and, after a click, only what changed, which also keeps prompts small enough for local models. The login and replay safety tests cover it, and so do the real-browser agent tests (`server/test/agent.test.ts`).

Switching the default does not disturb existing RPAs. A replay trace only matches the backend that recorded it, so the worker runs each version on the backend of its approved trace (a `backend` in the spec overrides this). New RPAs and RPAs without a trace use the default. Playwright MCP (`mcp-curated`) is still there: set `BROWSER_BACKEND=mcp-curated`, or `backend` per RPA, for sites where agent-browser struggles.

## Configuration (`.env`)

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | `postgres://rpa:rpa@localhost:5432/rpa` | PostgreSQL for the console |
| `OPENROUTER_API_KEY` | — | Required. Get a free key at https://openrouter.ai/keys |
| `OPENROUTER_MODEL` | `openrouter/free` | Any OpenRouter model id. Can also be overridden per run in the UI. |
| `PORT` | `8787` | API server port |
| `HEADLESS` | `true` | `false` shows the browser window |
| `MAX_STEPS` | `40` | Maximum LLM turns per run |
| `BROWSER_EXECUTABLE_PATH` | — | Use a specific Chrome/Chromium binary |
| `IGNORE_HTTPS_ERRORS` | `false` | Accept self-signed certificates |
| `BROWSER_NO_SANDBOX` | `false` | Needed when running as root, e.g. in Docker |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api/v1` | Point at any OpenAI-compatible endpoint |
| `LLM_TIMEOUT_MS` | `1800000` (30 min) | How long one LLM request may take. Timeouts are not retried |
| `BROWSER_BACKEND` | `agent-browser` | `mcp-full`, `mcp-curated`, `mcp-minimal`, `agent-browser` or `stagehand` |
| `RPA_REPLAY` | `on` | `off` disables record and replay |
| `RPA_CACHE_DIR` | `.rpa-cache/replays` | Where replay traces are stored |
| `PW_SNAPSHOT_MODE` | `full` | `none` stops Playwright MCP attaching a snapshot to every action |
| `STAGEHAND_MODEL` | `openai/openai/gpt-4.1-mini` | Stagehand strips the first `openai/`, so this sends `openai/gpt-4.1-mini` to OpenRouter |
| `STAGEHAND_BASE_URL` / `STAGEHAND_API_KEY` | OpenRouter values | Any OpenAI-compatible endpoint for Stagehand's own LLM |
| `STAGEHAND_CACHE_DIR` | `.rpa-cache/stagehand` | Stagehand action cache |

## Tested with a hosted model (OpenRouter)

21 Dec 2026, `agent-browser`, free OpenRouter model `nvidia/nemotron-3.5-super-vl:free`, on the two test pages:

| Task | Run | Result | Time | Tokens |
| --- | --- | --- | ---: | ---: |
| Cookie banner → Monthly tab → 24 rows | 1 (LLM) | 24/24 rows exact | 1 m 55 s | 22,299 |
| same | 2 (LLM, extracted by eval and recorded) | 24/24 exact | 43 s | 34,596 |
| same | 3 (replay) | 24/24 exact | 2.3 s | 0 |
| Sign in → Region GCC, Wheat → rows, with checks | 1 (LLM, recorded) | 6/6 rows exact, checks passed | 53 s | 33,718 |
| same | 2 (replay) | 6/6 exact | 3.0 s | 0 |

The password never appeared in the logs, the output or the saved trace. Free models are often rate-limited (`429`) or unavailable: `z-ai/glm-5.3:free` and Gemma 4 were rate-limited during the test, so pin a model that answers, or add credits.

These runs led to three fixes that make a run replayable more often:

- A bare array of rows from an eval fits a `{ rows: [...] }` schema (`fitToSchema`), also on replay.
- On agent-browser, an eval script written with a top-level `return` is run again wrapped in a function.
- A result the model typed by hand is held, and the model is asked once to extract it with `browser_eval` and `use_last_eval`. If it cannot, the typed result is used, so a run is never worse.

## Running with a local open-weight model

Any OpenAI-compatible server works, so you can keep page content on your own machine with [Ollama](https://ollama.com):

```bash
ollama pull qwen2.5:7b-instruct
# .env
OPENROUTER_BASE_URL=http://127.0.0.1:11434/v1
OPENROUTER_API_KEY=local            # any non-empty value; Ollama ignores it
OPENROUTER_MODEL=qwen2.5:7b-instruct
NO_PROXY=localhost,127.0.0.1        # only if you use an HTTP proxy
```

Use an instruct (non-thinking) model: thinking models such as `qwen3:4b` write about 2,000 hidden tokens per step, which takes minutes on a CPU. Because scheduled runs replay without the LLM, a slow local model mostly costs time on the first run, dry runs and drift, not on every run.

Measured on a 4 vCPU / 16 GB machine with no GPU, on the benchmark page (`server/bench/site`, 24 monthly rows):

| Model (Ollama, CPU) | Time | Outcome |
| --- | --- | --- |
| `qwen3:4b` (thinking) | over 10 min on step 1 | Stopped: ~2,000 hidden tokens per step at ~6 tokens/s |
| `qwen3:4b-instruct` | 2 min | Gave up after the cookie banner: never opened the Monthly tab (did not invent data) |
| `qwen2.5:7b-instruct` | 20 min | Navigated correctly, but its eval also picked up the 10 rows of the yearly table, and it then retyped about 2,700 tokens of JSON into the answer with 7 values wrong across 6 of the 24 monthly rows |

Conclusion: a CPU-only 4–8B model can drive the browser, but it is not reliable enough to build RPAs unattended. Use a hosted model, or a GPU with a 14B+ model, for designing and drift repair. The dry run, its sample and the second-person approval exist to catch exactly these mistakes before anything is scheduled.

`submit_result` now accepts `{ "use_last_eval": true }`, which submits what the last `browser_eval` returned without the model retyping it: no copying mistakes, far fewer output tokens, and the run can be recorded for replay. It does not fix a script that selects the wrong rows; checks and the dry-run review are there for that.

## Tips for free models

- Free models are rate limited. The client retries 429/5xx responses with backoff, but busy periods can still fail, so try again or pin a specific free model (e.g. one ending in `:free`) in **Advanced**.
- Keep schemas focused. Extracting 5 fields works far better than 50.
- Concrete instructions ("click the Travel category, then read every book card") shorten runs a lot.

## Project layout

```
server/src/
  agent.ts    agent loop, prompts, credential placeholders, history compaction, token accounting
  replay.ts   record-and-replay cache (no-LLM reruns)
  backends/   playwrightMcp.ts (full/curated/minimal), agentBrowser.ts, stagehand.ts
server/bench/
  tokens.ts   offline token benchmark (npm run bench -w server)
  site/       local test page
  results/    latest benchmark output
  llm.ts      OpenRouter chat-completions client with retries
  schema.ts   schema-or-example → JSON Schema, Ajv validation
  index.ts    Express API (POST /api/run streams NDJSON events)
  cli.ts      terminal runner
web/src/
  App.tsx     React UI
```
