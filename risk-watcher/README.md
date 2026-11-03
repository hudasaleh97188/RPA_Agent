# Food & Animal Risk Watcher

An AI agent that scans official alert systems, animal and plant health sources, and Arabic
and English news every morning. It builds a de-duplicated, bilingual digest of food safety,
animal disease and plant pest risks relevant to the UAE, and posts it to a Teams channel
before 07:30 GST. This implements the PRD *Food & Animal Risk Watcher Agent*.

![Dashboard (sample data)](docs/dashboard.png)

<sub>Screenshots use sample items run through the real pipeline in rules mode (no LLM). They are not real alerts.</sub>

| Arabic, dark mode | Event detail and analyst marks |
| --- | --- |
| ![Arabic dashboard](docs/dashboard-ar-dark.png) | ![Event drawer](docs/event-detail.png) |

## What it does

```
06:00 GST ──▶ ingest ──▶ normalise ──▶ classify ──▶ group ──▶ summarise ──▶ publish
              24 source    common       keyword      same      Arabic +      Teams card
              adapters     schema +     filter, then hazard +  English       Google Sheets
              (API, RSS,   watermark    Claude (or   product + summaries     SQLite log
              Crawl4AI,    de-dup       rules) +     origin,   (Claude)      dashboard
              GDELT, IMAP)              UAE score    14 days
```

Plain code does the fetching. **Crawl4AI** handles every page that needs a browser.
**Claude** is called only for classification, hazard naming and the bilingual summaries.
Relevance scoring is deterministic, so every level can be explained.

| PRD requirement | Where |
| --- | --- |
| FR-01 daily 06:00 GST + manual re-run | `.github/workflows/risk-watcher.yml`, `RW_SCHEDULE`, **Run now** button |
| FR-02 one adapter per source from `sources.yaml` | `config/sources.yaml`, `watcher/adapters/` |
| FR-03 watermark per source | `source_state` table + item-id de-duplication |
| FR-04 robots.txt, rate limits, retry once, then fallback | `adapters/base.py`, Crawl4AI `check_robots_txt`, `min_interval`, `fallback:` |
| FR-05 common schema, original language kept | `watcher/models.py` (`RawItem`) |
| FR-06 rule-based AR/EN keyword filter before any LLM call | `config/taxonomy.yaml`, `watcher/taxonomy.py` |
| FR-07 domain, hazard, product, species, countries | `watcher/llm.py` (Claude structured outputs, rules fallback) |
| FR-08 UAE relevance High / Medium / Low | `watcher/relevance.py`, `config/trade_partners.yaml` |
| FR-09 group by hazard + product + origin within 14 days, stable event IDs | `watcher/grouping.py` (`EVT-YYYY-MM-DD-NNN`) |
| FR-10 Arabic + English summary, at most one short quote | `skills/digest-writer/SKILL.md`, `ClaudeLLM.summarise` |
| FR-11 running log | SQLite (`data/watcher.db`) + optional Google Sheets sync, CSV export |
| FR-12–14 Teams digest, "no new risks" line, run-health footer | `watcher/publish/teams.py` (Adaptive Card) |
| FR-15 analyst marks read in the next run | dashboard drawer and the Sheets `analyst_status` column |

### Where Crawl4AI helps

* **JS-rendered regulator and news portals** (SFDA, MOCCAE, WAM, ADAFSA, Dubai
  Municipality, ADPHC, IPPC, EPPO, UAE outlets, trade press). Crawl4AI renders the page
  in Chromium, applies robots.txt, and returns every link with its anchor text. A
  per-source `link_pattern` picks out the articles. If a site needs more precision, add
  a `schema:` for `JsonCssExtractionStrategy` (CSS selectors, no LLM).
* **Article enrichment.** Feeds and GDELT often carry only a headline. For items that
  pass the keyword filter, Crawl4AI fetches the article with `arun_many` (concurrency +
  rate limiting) and keeps the main text as *fit markdown*: `PruningContentFilter`
  removes navigation, footers and cookie banners. Claude then classifies and summarises
  the article, not just the headline. Publication dates come from `article:published_time`
  metadata when a listing has none.
* **Fallbacks.** RASFF and CIDRAP fall back to a Crawl4AI scrape when their API or feed fails.

### Where Claude is used

* Model `claude-opus-5-5` by default (`RW_MODEL`), through the official `anthropic` SDK.
* `messages.parse` with Pydantic schemas (structured outputs), so every response is validated.
* Classification runs at `effort: low` in batches of 12. Summaries run at `effort: medium`,
  for High and Medium events only. Low events get a template line.
* The system prompts (taxonomy, canonical vocabulary, digest style) are cached with `cache_control`.
* Server-side `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`) is enabled, so
  a request declined by a safety classifier is retried on a recommended fallback model.
  Turn it off with `RW_CLAUDE_FALLBACKS=false`.
* Source text is passed as data inside `<item>` tags, and the prompt says it is untrusted.
* If Claude is unavailable (no key, rate limit, refusal), that batch falls back to the
  rules classifier and the run still completes. The run report records how often this happened.
* The LLM sits behind one interface (`classify` / `summarise`), so the provider can be swapped (NFR).

## Quick start

Requires Python 3.11+ and Node 22+ (only to build the UI).

```bash
cd risk-watcher
python -m venv .venv && . .venv/bin/activate
pip install -e ".[sheets,dev]"
python -m playwright install chromium        # browser for Crawl4AI
cp .env.example .env                         # add ANTHROPIC_API_KEY, TEAMS_WEBHOOK_URL, …

npm install && npm run watcher:build         # from the repo root: builds risk-watcher/ui/dist
watcher serve                                # dashboard + API on http://localhost:8800
```

UI development with hot reload: run `watcher serve`, then `npm run watcher:ui` from the
repo root. That opens http://localhost:5174, with `/api` proxied to `:8800`.

### CLI

```bash
watcher sources                    # list the catalogue
watcher test-source sfda           # dry-run one adapter: health + sample items + filter result
watcher run --no-publish           # full pipeline, no Teams/Sheets
watcher run --sources gdelt,who_don
watcher digest                     # latest digest as Teams Adaptive Card JSON
```

### Dashboard

* **Today's digest:** KPIs, High-relevance cards with the Arabic and English summaries
  side by side, Medium list, 14-day trend, run health, top origins, and the Teams preview
  with a **Post to Teams** button.
* **Event log:** search and filters (relevance, domain, analyst status, period), CSV
  export (UTF-8 with BOM, so Excel shows Arabic correctly). Click a row to open the
  drawer, which shows facts, both summaries, every source item, and the analyst status
  and note (FR-15).
* **Sources:** each source's health, method (API / RSS / GDELT / Crawl4AI / Inbox), last
  success, error, and a **Test** button that dry-runs the adapter.
* **Runs:** history with per-source health.
* **Run now:** streams live progress over Server-Sent Events, with a stage stepper,
  per-source ticks and a log. A dry-run option is in the dropdown.
* English/Arabic interface with full RTL layout, light/dark/auto theme, and a phone layout.

## Configuration

Everything is in `.env` (see `.env.example`) and `config/`:

| File | What to tune |
| --- | --- |
| `config/sources.yaml` | add/disable sources, URLs, `link_pattern`, field mappings, fallbacks |
| `config/taxonomy.yaml` | Arabic/English hazard, trigger and product keywords (risk-taxonomy skill) |
| `config/trade_partners.yaml` | UAE import partners by product (relevance-scoring skill). **Placeholder**, see below |
| `config/countries.yaml` | country names, Arabic names, GCC/MENA/EU tags |
| `skills/*/SKILL.md` | the three custom skills from the PRD. Their text is also loaded into the Claude prompts |

### Outputs

* **Teams:** create an incoming webhook (Teams *Workflows* → "Post to a channel when a
  webhook request is received", or a legacy connector) and set `TEAMS_WEBHOOK_URL`.
  Posting into the ADAFSA tenant needs IT approval (PRD).
* **Google Sheets:** create a service account, share the spreadsheet with it, and set
  `GOOGLE_SHEETS_ID` and `GOOGLE_SERVICE_ACCOUNT_FILE`. The *Events* and *Items* sheets
  are created on first sync. Analysts edit `analyst_status` / `analyst_note` there or in
  the dashboard.
* **WOAH WAHIS:** subscribe a dedicated mailbox to WOAH alerts, then set `IMAP_HOST`,
  `IMAP_USER` and `IMAP_PASSWORD`.

### Hosting (MVP)

`.github/workflows/risk-watcher.yml` runs at 02:00 UTC (06:00 GST), Monday–Friday, and can
be re-run manually with *Run workflow*. The SQLite log is carried between runs with the
Actions cache and uploaded as an artifact with the Teams card JSON. Add these repository
secrets: `ANTHROPIC_API_KEY`, `TEAMS_WEBHOOK_URL`, `GOOGLE_SHEETS_ID`,
`GOOGLE_SERVICE_ACCOUNT_JSON`, `IMAP_HOST`, `IMAP_USER`, `IMAP_PASSWORD`.
For a long-running dashboard, run `watcher serve` with `RW_SCHEDULE=true` on a small VM
instead. Production moves to ADAFSA infrastructure, as the PRD requires.

## Status and known gaps

* **Live endpoints are not verified yet.** The build environment had no outbound
  internet access, so every adapter is tested against recorded response shapes and a
  local JS-rendered site. Run `watcher test-source <id>` for each source before the
  pilot and adjust URLs or `link_pattern` where a site differs. The RASFF and WHO JSON
  endpoints are the least certain (the PRD itself calls WHO's endpoint undocumented).
* `config/trade_partners.yaml` is a **starter list**, not ADAFSA data (PRD open question 3).
* FAO EMPRES-i+ is disabled until its access method is confirmed (PRD).
* Arabic summary quality needs review by an Arabic-speaking analyst during the pilot (NFR).

## Tests

```bash
cd risk-watcher && pytest -q
```

The 21 tests cover: the keyword filter (including Arabic normalisation), the rules
classifier, relevance levels, templates and dates, the JSON/RSS/GDELT adapters (mocked
HTTP), a real Crawl4AI crawl and enrichment of a local JS-rendered page (skipped when no
Chromium is installed), Claude response mapping and refusal fallback (stubbed client),
the end-to-end pipeline across two runs (grouping, watermark de-duplication, false-positive
suppression, digest), a run failing when every source fails, and the HTTP API.
