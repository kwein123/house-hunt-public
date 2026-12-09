# 0018. Move the local models from Qwen3 to Qwen4

Date: 2026-12-09
Status: Accepted. Changes the model choice in ADR 0014; nothing else in 0014,
0008 or 0015 changes.

## Context

Every model call in this project goes to Ollama on the Mac (ADR 0014), and
until today that meant the Qwen3 family:

| Period | Job | Model | Why it was chosen / dropped |
|---|---|---|---|
| 2026-08-30 .. 2026-12-09 | Tool-calling inventory agent (`agent.py run`) | `qwen3.8:27b-mxfp8` (dense 27B) | First model shown to emit well-formed `tool_calls` (`scripts/test_ollama_toolcall.py`, ADR 0003). |
| 2026-09-18 .. 2026-09-23 | News judge | `qwen3.6:35b-a3b` (MoE) | Picked for parallel slots; dropped because Ollama refused parallel requests for its architecture and it took ~11-12 s per item. |
| 2026-09-23 .. 2026-12-09 | News judge, crime-judge audit, newsletter town news | `qwen3:8b` (dense 8B) | ~4 s per item; the monthly audit agreed with the rules judge on the write/skip decision in 150 of 150 samples (2026-12-02). |

Qwen4 (`qwen4:latest`, a 57B MoE in NVFP4 on Ollama's MLX runner, with tool
calling, structured output and a switchable thinking mode) is now
installed. Open-weights models are improving quickly. This project was
built so that a model is a replaceable part: every answer is checked by
code against a fixed schema, and the audit gives a number to compare
models by. Moving to a newer model is meant to be routine.

## Measurements (2026-12-09, same Mac, same prompts, model warm)

| Test | `qwen3:8b` / `qwen3.8:27b` | `qwen4:latest` |
|---|---|---|
| One crime judgement (`judge.judge`) | 4.6 s | 4.7 s |
| One newsletter passage (`newsletter_items.extract`) | 2.8 s | 1.7 s |
| Tool-call smoke test (`test_ollama_toolcall.py`) | passed (2026-08-30) | passed, 2.4 s |
| Monthly crime-judge audit (150 samples, rules v1) | same decision 150/150; close confidence 123-124/150 (82-83%), two runs 2026-12-02 | same decision 150/150; close confidence 132/150 (88%), run `audit-20261209-0906-bb1b6f` |

The audit counts "close confidence" when the model's score is within 0.15
of the rules' score. Qwen4 was closest in the 100-250 m band (34 of 35);
16 of its 18 disagreements are 250-500 m items, and in all 16 it scored
higher than the rules, without changing the write/skip decision.

Both models gave the same verdict on the single test judgement. Qwen4's reasoning
was more precise: it named the hundred-block and quoted the confidence band
from the prompt instead of paraphrasing it.

## Decision

- `qwen4:latest` becomes the default for all three jobs:
  - `NEWS_JUDGE_MODEL` (`src/news_agent/judge.py`), which the crime-judge
    audit and the newsletter extractor (`NEWSLETTER_MODEL`) follow.
  - `INVENTORY_MODEL` (`src/agent.py`, `scripts/test_ollama_toolcall.py`),
    which was a hard-coded constant until now.
- Per-request settings from ADR 0014 stay as they are: `num_ctx=8192`,
  `think=false`, `temperature=0`, `keep_alive=30m`.
- One LLM slot stays. Qwen4 is an MoE like `qwen3.6:35b-a3b`, so its real
  parallelism has to be measured (`ollama_probe`) before
  `NEWS_LLM_CONCURRENCY` is raised.
- The old models stay installed. Going back is one environment variable:
  `NEWS_JUDGE_MODEL=qwen3:8b` or `INVENTORY_MODEL=qwen3.8:27b-mxfp8`.

## Consequences

- The newsletter cache key includes the model name (ADR 0014), so the next
  town-news import asks the model about every passage again, about 1,600
  of them at ~1.7 s each, once. The old answers stay in the cache, so
  switching back costs nothing.
- Qwen4 is larger in memory than `qwen3:8b` (about 24 GB loaded at an 8k
  context, against about 6 GB). The 64 GB Mac has room, but not for Qwen4
  and the 27B Qwen3 at the same time.
- The audit summary on the dashboard now names the model that produced it,
  so a reader can see when the model changed and whether agreement moved.
- A full `agent.py run` on Qwen4 has not been done; only the tool-call
  smoke test. The agent has not been used since 2026-08-31 (ADR 0003).
- Changing a model is now: run the smoke tests and the monthly audit with
  the candidate set in the environment, compare, then change the default
  and add a row to the table above.
