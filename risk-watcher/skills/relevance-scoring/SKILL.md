---
name: relevance-scoring
description: Rules for scoring how relevant a food, animal or plant risk event is to the UAE and Abu Dhabi (High / Medium / Low), and the UAE import-partner list behind them. Use when scoring events or reviewing why an event got its level.
---

# UAE relevance scoring (FR-08)

Scoring is deterministic and lives in `watcher/relevance.py`, so every level can be
explained and audited. The LLM extracts the facts (origin, affected countries,
product) and the rules turn them into a level.

| Level | Rule |
| --- | --- |
| **High** | The UAE or another GCC state is affected or is the origin, **or** the origin is a known UAE import partner for that product category, **or** (animal/plant) an import partner for that species is affected |
| **Medium** | A MENA country is involved, or a major UAE trade partner (`major_partners`) |
| **Low** | Anything else. Low events are kept in the log only and do not appear in the Teams digest |

Import partners per product category are listed in `config/trade_partners.yaml`.
**That list is a placeholder** until ADAFSA answers PRD open question 3. Replace it with
import statistics by product.

Each event stores `relevance_reason`, a one-line explanation such as
"Brazil is a UAE import partner for poultry". It is shown in the digest and the
dashboard so analysts can challenge a score.

## Analyst feedback (FR-15)

* `False positive` events are excluded from future digests, and new items that
  group into them stay suppressed.
* `Follow-up` events are pinned with a badge whenever they receive new items.
* Review false "High" items weekly. Usually the fix is a trade-partner or taxonomy
  entry, not a code change.
