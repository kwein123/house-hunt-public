# 0015. Model judgment as single-shot structured output, validated and cached by code

Date: 2026-11-14 (retroactive: pattern established 2026-09-18 .. 2026-09-26)
Status: Accepted (documented after the fact; this is how every live LLM use works today)

## Context

ADR 0003 chose an open-ended tool-calling loop. The work that later
actually needed a model -- judging whether a public item concerns an
address (ADR 0006), and reading newsletter prose into place-tied items
(ADR 0012) -- was a fixed question with a fixed answer shape. `judge.py`'s
module docstring ("TOOL CALLING IS THE WRONG TOOL HERE") records that
reasoning.

## Decision

1. One request per item, no tool loop: system prompt + one user message,
   Ollama `format` set to a JSON Schema (`judge.RESPONSE_SCHEMA`,
   `newsletter_items.SCHEMA`), `temperature=0`.
2. Code decides what the model sees (pre-computed distance/same-block for
   the judge; only passages naming a real street for the newsletter) and
   what happens to its answer.
3. Every answer is validated after the schema: enums coerced to `other` /
   `unclear`, confidence clamped, dates parsed, self-contradictions
   repaired (`judge._validate`, `newsletter_items._validate`), names
   scrubbed by `privacy.scrub*` regardless of what the model claims, and
   the model's `where` re-geocoded by code (`resolve_place`).
4. Answers are cached (newsletter: on disk keyed by prompt version + model
   + passage; judge: `JudgeCache` per incident relationship), so reruns
   cost nothing.
5. Where rules can answer, rules answer (ADR 0008); the model re-judges a
   small random audit sample (`NEWS_AUDIT_RATE=0.02`, max 150) written to
   `data/judge_audit/<run_id>.jsonl` for a human to read.

## Consequences

- "Model returned prose, not JSON" is no longer a failure mode; failures
  are timeouts/unreachable, which raise `JudgeError`/`ExtractError`, are
  counted, and are retried on the next run.
- No retry within a run: a timed-out passage is simply re-asked next time
  (seen in `data/logs/monthly-2026-10-08.log`, December 2013 p3).
- Untrusted text (newsletter PDFs) reaches the model, but the model has no
  tools, no write access, and its output is constrained, validated,
  scrubbed and geocoded by code. Worst case is a wrong or odd sentence in
  `area_news`, rendered HTML-escaped on the Incidents page.
