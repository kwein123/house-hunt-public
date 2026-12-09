# 0014. Local models served by Ollama on the owner's Mac, pinned per request

Date: 2026-11-14 (retroactive: records decisions made 2026-08-29 .. 2026-09-23)
Status: Accepted (documented after the fact from code, ADRs and CONTEXT.md).
Model choice updated 2026-12-09 by ADR 0018: both jobs now default to
`qwen4:latest`; the Qwen3 models below are the history.

## Context

No ADR recorded the model/serving choice on its own; it is spread across
ADR 0003, ADR 0008, `src/agent.py:100-147`, `src/news_agent/judge.py:58-100`
and CONTEXT.md "LLM parallelism on Apple Silicon" (2026-09-21).

Evidence of why local:
- ADR 0003: the owner's stated goal was "to learn how to build agentic systems
  with a local model", not the shortest path to an inventory tool.
- Inferred: no per-token cost and no listing/address text leaving the Mac
  are side benefits. Nothing in the folder states these as reasons.

## Decision

- All model calls go to Ollama's `/api/chat` on `localhost:11434` on the
  Mac (the Pi only hosts Pocketbase and the dashboard). URL overridable
  for the news code via `OLLAMA_URL`; hard-coded in `agent.py:100`.
- Two models, by job:
  - `qwen3.8:27b-mxfp8` (dense 27B) for the tool-calling Inventory Agent
    (`agent.py:101`). Chosen 2026-08-30 after
    `scripts/test_ollama_toolcall.py` showed well-formed `tool_calls`.
  - `qwen3:8b` for structured-output work: the news judge/audit and the
    newsletter extractor (`judge.py:68`, `NEWS_JUDGE_MODEL`;
    `newsletter_items.py:39`, `NEWSLETTER_MODEL`). It replaced
    `qwen3.6:35b-a3b` on 2026-09-23: the MoE was ~11-12 s/item and Ollama
    refused parallel requests for its architecture; the 8B was ~4 s/item.
- Every request pins its own runtime settings rather than trusting server
  defaults: `num_ctx=8192` (a freshly rebooted Mac picked a 262,144-token
  context and hung), `think=false`, `temperature=0` for structured calls,
  and `keep_alive=30m` for the news code (cold reloads once exceeded the
  request timeout).
- One LLM slot (`NEWS_LLM_CONCURRENCY=1`, `pipeline.py:66`): 2 slots gave
  only ~1.14-1.19x; vLLM-Metal (`scripts/vllm_mlx_probe.py`) 1.06-1.34x.

## Consequences

- Anything that needs a model only runs when the Mac is awake and Ollama
  is up; `monthly_update.sh` skips step 7b with a note otherwise, and the
  CLIs have circuit breakers for repeated Ollama failures.
- Throughput is bounded at roughly one structured call per ~4 s, which is
  why ADR 0008 pushed everything structured out of the model.
- Model names were scattered (agent.py, test_ollama_toolcall.py, judge.py
  env default), so changing a model meant editing more than one place.
  Fixed 2026-12-09 (ADR 0018): both are now environment defaults,
  `INVENTORY_MODEL` and `NEWS_JUDGE_MODEL`. And
  the newsletter cache key includes the model name, so a model change
  re-asks every passage (by design).
