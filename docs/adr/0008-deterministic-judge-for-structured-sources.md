# 0008. Deterministic judge for structured sources; LLM for prose only

Date: 2026-09-23
Status: Accepted; storage consequence superseded by ADR 0009

Review note (2026-11-14): Accepted for *judging*. Its storage consequence
(per-address `address_news` rows) was superseded the same day by ADR 0009.

## Context

The Address News Agent's judge (`judge.py`) sent every county crime
incident to a local LLM. judge.py's own docstring argued this was needed
because block-level data ("5800 BLOCK MAIN ST" vs "5809 Main St")
has no deterministic answer.

That stopped being true on 2026-09-18, when a live defect forced the
confidence scale to be rewritten around distance. From then on the model's
whole job for this source was: read three values Python had already
computed (`distance_meters`, `same_block`, `same_street` -- ADR 0004), look
them up in a fixed band table, and restate four structured fields as a
headline and summary. Dedup was already a URL set-lookup before the call.

Measured cost: ~4 s per item (qwen3:8b), ~11-12 s with the earlier
qwen3.6:35b-a3b; addresses near busy corridors have 300+ items; zip 20785
alone has 10,365 addresses. An 8-hour run completed 38 addresses.

Parallelism was investigated first and ruled out on this hardware: Ollama
refuses parallel requests for the qwen35moe architecture, delivered
~1.14-1.19x at 2 slots with dense qwen3:8b, and vLLM-Metal delivered
1.06-1.34x (see CONTEXT.md, "LLM parallelism on Apple Silicon").

## Decision

- `news_agent/rules.py` judges structured sources (currently `pgc_crime`)
  deterministically: the same distance bands as `judge.CONFIDENCE_GUIDE`
  as data, linear within each band; same-block floor 0.70; the same 0.05
  recording floor; templated text built only from the county's structured
  fields.
- Sources rules.py does not recognise fall back to the LLM unchanged.
- The owner's choice: the LLM also re-judges a random audit sample (default
  2%, capped at 150 per run, one per distinct incident-relationship), with
  both verdicts written to `data/judge_audit/<run_id>.jsonl` and an
  agreement rate reported. "Agree" = same write/reject decision and
  confidences within 0.15.
- `privacy.scrub_finding` is not run on templated text: there is no free
  text in which a private name could appear, and the scrubber's heuristics
  produced false positives on exactly this source ("Martin [name
  withheld]. Hwy").
- Run ids carry the mode (`news-rules-…` / `news-llm-…`), so every stored
  finding says how it was judged without a schema change.
- Defaults corrected to what was measured: `NEWS_LLM_CONCURRENCY=1`,
  `NEWS_JUDGE_MODEL=qwen3:8b`.

## Consequences

- Judging cost per structured item drops from seconds to microseconds.
- The LLM's role narrows to where it earns its place: unstructured prose.
- The audit log is the check that the rules and the model agree; if the
  agreement rate is poor, the disagreeing rows say exactly where.
- Superseded for crime *storage* by ADR 0009 the same day: with judging
  deterministic, per-address crime findings became recomputable and were
  replaced by incidents stored once.

## Addendum 2026-12-02: the audit actually runs, and the rules are visible

- The audit sample had never run: it lived only inside `scripts/news_agent.py`,
  which nothing schedules, so `data/judge_audit/` did not exist. Now
  `scripts/audit_crime_judge.py` runs the same pieces (`runner.discover`,
  `rules.judge`, `runner.JudgeAuditor`, `qwen3:8b`) over 120 random houses
  in every zip, writes no findings, and is monthly step 7c (skipped when
  Ollama is down). Output: `data/judge_audit/<run>.jsonl` and `.md`,
  `summary.json`, and `dashboard/judge_audit_summary.json` (counts only).
- First run (`audit-20261202-1007-7e2e3f`): 150 of 12,923 verdicts sampled;
  **same write/skip decision on 150 of 150**; 123 (82%) also within 0.15 on
  confidence. The 27 gaps come from the model answering in a few fixed
  values (0.35 for half of all items) while the rules slope with distance;
  under 100 m the rules are higher (median 0.69 vs 0.50). No rule change
  made.
- The Incidents page now labels every incident with these bands
  (`BargainEngine.relevance`, kept equal to `rules.py` by
  `tests/test_relevance.mjs`) and shows the latest audit result.
