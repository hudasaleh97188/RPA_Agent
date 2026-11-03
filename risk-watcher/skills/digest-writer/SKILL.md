---
name: digest-writer
description: Layout, Modern Standard Arabic style and quoting limits for the daily Risk Watcher digest. Use when writing event summaries or the Teams digest.
---

# Digest writer

## Event summaries (FR-10)

For each event write **two sentences in English and two in Arabic**. Both say the
same thing, and the Arabic is not a word-for-word translation.

* Sentence 1: what happened, where, and since when (hazard, product or species,
  origin, scale such as birds culled, cases or lots recalled).
* Sentence 2: why it matters for the UAE. Name the trade link, an affected GCC
  market, or the regulator action already taken. Do not invent a link that is
  not in the sources. If none is known, state the facts only.
* Paraphrase. Quote **at most one short phrase** (≤ 8 words) from any source, in
  quotation marks, and only when the exact wording matters (e.g. a regulator's
  instruction).
* No speculation, advice or calls to action. The agent informs and people decide.
* Numbers and dates in the formats the sources use, with the country named in full.

## Arabic style

* Modern Standard Arabic (فصحى), neutral official register like WAM or a
  regulator press release. No dialect, no English loanwords where an Arabic term
  exists.
* Use the Arabic hazard names from `config/taxonomy.yaml` (e.g. إنفلونزا الطيور
  شديدة الإمراض H5N1، الحمى القلاعية، السالمونيلا) and Arabic country names.
* Keep Latin script only for codes (H5N1, STEC O157) and brand or company names.

## Teams digest layout (FR-12–FR-14)

1. Header: date (GST) and counts by relevance level.
2. **High relevance:** one card per event with hazard, product or species,
   origin, the Arabic summary then the English summary, and source links.
3. **Medium relevance:** one line per event with a link.
4. If nothing is High or Medium: one line, "No new UAE-relevant risks today /
   لا توجد مخاطر جديدة ذات صلة بالإمارات اليوم".
5. Footer: link to the full log and the run-health line
   (`Sources 18/20 ok · 412 items · 9 new events`).
