---
name: risk-taxonomy
description: Arabic/English hazard, product and species vocabulary for the Food & Animal Risk Watcher. Use when classifying a news item or alert into domain, hazard, product, species and countries, or when tuning the keyword filter.
---

# Risk taxonomy

The vocabulary itself lives in `config/taxonomy.yaml` (hazards, generic triggers,
products and species) and `config/countries.yaml`. This file explains how to use it.

## Classifying an item

1. **Is it a risk signal in scope?** Food recalls and border rejections,
   foodborne outbreaks, notifiable animal diseases (HPAI, FMD, ASF, LSD, PPR, …),
   plant pest first reports, and UAE/GCC regulator announcements are in scope.
   Human-only diseases with no food or animal link are out of scope, and so are
   commodity prices, food security indicators, opinion pieces and
   awareness campaigns. Mark those `is_risk: false`.
2. **Domain:** `Food` (contamination of food or feed), `Animal` (disease in
   live animals, zoonoses in animals), `Plant` (pests and diseases of plants).
   For an HPAI outbreak on a farm the domain is `Animal`. For a recall of
   chicken contaminated with Salmonella the domain is `Food`.
3. **Hazard:** use the canonical `name` from the taxonomy when one fits
   (e.g. `HPAI H5N1`, not "bird flu H5N1 strain"). If none fits, give a short
   specific name in English title case (e.g. `Sulphite (undeclared)`). Consistent
   names drive event grouping.
4. **Product / species:** use the canonical product names (`Poultry`, `Dairy`,
   `Fresh produce`, …). For animal disease events put the animal in `species`
   and leave `product` empty.
5. **Countries:** `origin_country` is where the hazard comes from (the
   producing or exporting country, or where the outbreak is). `affected_countries`
   is every country where the product was distributed or the disease reported.
   Use English short names exactly as in `countries.yaml`
   (`United Arab Emirates`, `Saudi Arabia`, `United States`).

## Tuning

* Add missed terms to `en` / `ar_kw` of the right hazard. Arabic keywords match as
  substrings after normalisation (hamza forms, taa marbuta and diacritics are
  unified), so give the shortest unambiguous stem.
* Put new hazards above more generic ones: the first match wins in rule mode.
* Review misses and false positives weekly from the event log (`False positive`
  status) and adjust here.
