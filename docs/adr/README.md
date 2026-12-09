# Architecture Decision Records

Format: `NNNN-kebab-title.md`, a `Date:` and `Status:` line, then Context /
Decision / Consequences, with later changes added as dated addenda rather
than edits. Index created 2026-11-14 during a review; 0014-0017 were
written then, after the fact, from evidence in code, CONTEXT.md and the
handoffs (each says so in its Date line).

| ADR | Title | Status (2026-11-14, updated 2026-12-02) |
|---|---|---|
| [0001](0001-county-records-over-listing-scraping.md) | County records as the data backbone, not Zillow/Redfin scraping | Accepted; data-access part superseded by 0010 |
| [0002](0002-pocketbase-for-storage.md) | Pocketbase (new collection) for storage | Accepted; review note on public API rules and `rentcast_raw` |
| [0003](0003-llm-orchestrated-tool-calling-loop.md) | LLM-orchestrated tool-calling loop | Accepted; **Outdated** (path kept, not used since 2026-08-31) |
| [0004](0004-deterministic-normalization-before-llm-judgment.md) | Deterministic normalization before any LLM judgment | Accepted; the governing principle |
| [0005](0005-licensed-property-data-api-for-enrichment.md) | RentCast for beds/baths enrichment (free tier only) | Accepted |
| [0006](0006-source-policy-and-privacy-for-the-news-agent.md) | Source policy and privacy rule for the Address News Agent | Accepted; only the county-crime part was built; exact foreclosures private-only (addendum 2026-12-01); block-level placement best-effort, single-house blocks accepted (addendum 2026-12-03) |
| [0007](0007-bargain-score-explainable-and-extensible.md) | Bargain Score: deductive, explainable | Accepted |
| [0008](0008-deterministic-judge-for-structured-sources.md) | Deterministic judge for structured sources; LLM for prose only | Accepted; storage part superseded by 0009; audit running monthly since 2026-12-02 |
| [0009](0009-store-incidents-once.md) | Store county incidents once; proximity in the browser | Accepted |
| [0010](0010-maryland-records-from-planning-md-imap.md) | Maryland property records from MD iMAP (Planning) | Accepted; supersedes 0001's data access |
| [0011](0011-cheverly-police-log-from-the-town-newsletter.md) | Cheverly incidents from the town newsletter's police log | Accepted, loaded |
| [0012](0012-town-news-from-the-cheverly-newsletter.md) | Town news from the Cheverly newsletter (`area_news`) | Accepted, built |
| [0013](0013-public-record-fields-estimated-bedrooms-and-melissa-trial.md) | Public-record fields, estimated bedrooms, Melissa trial | Accepted; Melissa trial not started (per 2026-10-07 handoff) |
| [0014](0014-local-models-via-ollama-on-the-mac.md) | Local models served by Ollama on the Mac | Accepted (retroactive); model choice updated by 0018 |
| [0015](0015-single-shot-structured-output-for-model-judgment.md) | Model judgment as single-shot structured output, validated by code | Accepted (retroactive) |
| [0016](0016-static-dashboard-reading-pocketbase-directly.md) | Static dashboard reading Pocketbase from the browser | Accepted for private use; public site is a static snapshot instead (addendum 2026-12-01) |
| [0017](0017-manual-monthly-batch-as-the-schedule.md) | Hand-started monthly script is the only scheduler | Accepted (retroactive); weekly RentCast launchd job added 2026-12-01 |
| [0018](0018-move-local-models-to-qwen4.md) | Move the local models from Qwen3 to Qwen4 | Accepted 2026-12-09; updates 0014's model choice |

Reading order for a newcomer: 0004 (the principle), 0001/0010 (data),
0002/0016 (storage and UI), 0014/0015/0018 (how models are used and
replaced), then the rest.
