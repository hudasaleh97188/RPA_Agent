# RPA Agent

An LLM-driven browser automation agent. You give it:

- a **URL** to start from,
- the **output schema** you want back (a JSON Schema, or just an example JSON object),
- optional **instructions** (e.g. "search for laptops and take the first 10 results"),
- optional **sign-in details**,

and it drives a real Chromium browser through the [Playwright MCP](https://github.com/microsoft/playwright-mcp) server until it can return JSON that validates against your schema.

The LLM is any model on [OpenRouter](https://openrouter.ai). The default is `openrouter/free`, which routes each request to a free model that supports tool calling.

![UI screenshot](docs/screenshot.png)

> **Also in this repo:** [`risk-watcher/`](risk-watcher/README.md), the Food & Animal Risk Watcher. It is a daily bilingual (Arabic/English) digest of food safety, animal disease and plant pest risks for the UAE, built with Crawl4AI and Claude, with a dashboard and a Teams digest.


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

1. Each run spawns its own isolated Playwright MCP server (`--isolated`, so no cookies or profile carry over between runs).
2. The model gets a curated subset of the browser tools (`browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_fill_form`, …) plus two of ours:
   - `submit_result`, whose parameters are **your schema**. Results are validated with Ajv, and validation errors are sent back so the model can fix them.
   - `give_up`, for when the task is impossible (bad login, missing page).
3. The page is described to the model through Playwright's accessibility snapshots, which are text, so free models without vision can work with it. Older snapshots are trimmed from the history to fit small context windows.

### Credentials stay out of the LLM

The model is only told about `{{USERNAME}}` and `{{PASSWORD}}` placeholders. It types those, and the server swaps in the real values just before the call reaches the browser. The real values are also redacted from every page snapshot before it goes back to the model or the UI.

### Why Playwright MCP?

- **Playwright MCP** (used here): free, maintained by Microsoft, and built for LLMs. It works from accessibility snapshots with element refs rather than screenshots, so text-only free models can use it reliably.
- **Playwright CLI / scripts**: best when the steps are known in advance, but they need hand-written selectors, so there is no LLM reasoning.
- **[Browser Use](https://github.com/browser-use/browser-use)** (Python, MIT) and **[Stagehand](https://github.com/browserbase/stagehand)** (TS, MIT): also free and good. They work at a higher level and bring their own agent loop and prompts. Playwright MCP keeps the loop in this repo, where it is easy to change, and works with any OpenAI-compatible model.

## Configuration (`.env`)

| Variable | Default | Description |
| --- | --- | --- |
| `OPENROUTER_API_KEY` | — | Required. Get a free key at https://openrouter.ai/keys |
| `OPENROUTER_MODEL` | `openrouter/free` | Any OpenRouter model id. Can also be overridden per run in the UI. |
| `PORT` | `8787` | API server port |
| `HEADLESS` | `true` | `false` shows the browser window |
| `MAX_STEPS` | `40` | Maximum LLM turns per run |
| `BROWSER_EXECUTABLE_PATH` | — | Use a specific Chrome/Chromium binary |
| `IGNORE_HTTPS_ERRORS` | `false` | Accept self-signed certificates |
| `BROWSER_NO_SANDBOX` | `false` | Needed when running as root, e.g. in Docker |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api/v1` | Point at any OpenAI-compatible endpoint |

## Tips for free models

- Free models are rate limited. The client retries 429/5xx responses with backoff, but busy periods can still fail, so try again or pin a specific free model (e.g. one ending in `:free`) in **Advanced**.
- Keep schemas focused. Extracting 5 fields works far better than 50.
- Concrete instructions ("click the Travel category, then read every book card") shorten runs a lot.

## Project layout

```
server/src/
  agent.ts    agent loop, prompts, credential placeholders, history compaction
  browser.ts  Playwright MCP client (stdio)
  llm.ts      OpenRouter chat-completions client with retries
  schema.ts   schema-or-example → JSON Schema, Ajv validation
  index.ts    Express API (POST /api/run streams NDJSON events)
  cli.ts      terminal runner
web/src/
  App.tsx     React UI
```
