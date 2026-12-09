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
| One newsletter passage (`newsletter_items.extract`), thinking off | 2.8 s | 1.7 s, but see below: it was skipping passages |
| Same, Qwen4 thinking `low` | | ~10-15 s on passages with items; ~3 s on passages without |
| Tool-call smoke test (`test_ollama_toolcall.py`) | passed (2026-08-30) | passed, 2.4 s |
| Full agent loop, writes caught (`scripts/agent_model_check.py`, 30 random houses, seed 11) | not measured (the only runs, 2026-08-31, wrote to Pocketbase) | 30/30 reached `done` with the same county facts as the no-model path; 25 also wrote a note |
| Parallel requests (`ollama_probe`, `OLLAMA_NUM_PARALLEL=4`) | `qwen3.6:35b-a3b` refused them; `qwen3:8b` 1.14-1.19x at 2 | accepted: 1.19-1.28x at 2, 1.48-1.56x at 4 (two runs each) |
| Monthly crime-judge audit (150 samples, rules v1) | same decision 150/150; close confidence 123-124/150 (82-83%), two runs 2026-12-02 | same decision 150/150; close confidence 132/150 (88%), run `audit-20261209-0906-bb1b6f` |

The audit counts "close confidence" when the model's score is within 0.15
of the rules' score. Qwen4 was closest in the 100-250 m band (34 of 35);
16 of its 18 disagreements are 250-500 m items, and in all 16 it scored
higher than the rules, without changing the write/skip decision.

Both models gave the same verdict on the single test judgement. Qwen4's reasoning
was more precise: it named the hundred-block and quoted the confidence band
from the prompt instead of paraphrasing it.

## What the first full newsletter run showed

The first full re-read of the archive used the same settings as Qwen3
(thinking off). Qwen4 returned 638 items where Qwen3 had returned 2,297,
and the import kept 214 where it had kept 441. A passage-by-passage
comparison of the 1,307 passages showed two things:

- Much of what Qwen3 returned should not have been there: committee meeting
  schedules, the same item repeated four ways, a work party's snacks and
  gloves, holiday office closures. The prompt says to leave these out.
- But Qwen4 also returned nothing for 282 passages where Qwen3 had found
  items, answering in 0.3-0.5 s. Those included real news a buyer would
  want: a nightclub zoning fight off Kenilworth Avenue, junkyards on
  Marblewood Road, a concrete plant on Sheriff Road. Asked again with
  thinking on, Qwen4 found every one of them, with the exact place.

So the newsletter speed-up above was the model skipping the reading, not
reading faster. Thinking level `low` gave the same items as `medium` and
`high` at ~10-15 s a passage, so the extractor now runs at `low`
(`NEWSLETTER_THINK`). The judge keeps thinking off: its audit was already
150/150 on decisions.

Final run (2026-12-09, 4 slots, thinking "low", 133 minutes for 1,308
passages, 3 model errors retried on the import):

| | Qwen3 8B | Qwen4, thinking low |
|---|---|---|
| Items found | 2,079 | 972 |
| Placed and storable | 441 | 357 |
| Model dates dropped as unsupported | 538 | 45 |
| Routine services filtered out afterwards | 114 | 11 |
| Stored as `public_safety` | 71 | 3 |
| Stored as `traffic_safety` | 13 | 57 |

Fewer items is the intended result. Passage by passage, Qwen3 alone found
something in 162 passages and Qwen4 alone in 103. Qwen3's extras were mostly
what the prompt says to skip: standing rules (clear your sidewalk within 12
hours), parking-permit reminders, officer training, repeated tree-planting
notices. Qwen4 left those out without the post-filters having to catch them,
and invented far fewer dates. Its categories also fit better: Qwen3 filed
snow rules and mayor's hours under `public_safety`, while Qwen4 put speed
cameras and the Landover Road safety study under `traffic_safety`.

## Decision

- `qwen4:latest` becomes the default for all three jobs:
  - `NEWS_JUDGE_MODEL` (`src/news_agent/judge.py`), which the crime-judge
    audit and the newsletter extractor (`NEWSLETTER_MODEL`) follow.
  - `INVENTORY_MODEL` (`src/agent.py`, `scripts/test_ollama_toolcall.py`),
    which was a hard-coded constant until now.
- Per-request settings from ADR 0014 stay as they are (`num_ctx=8192`,
  `temperature=0`, `keep_alive=30m`), and so does `think=false` for the
  judge and the agent. The newsletter extractor now thinks at level `low`
  (`NEWSLETTER_THINK`; `0` restores the Qwen3 behaviour). The level is part
  of its cache key.
- One LLM slot stays. Unlike `qwen3.6:35b-a3b`, Qwen4 accepts parallel
  requests, but the measured gain (about 1.5x for 4 slots, each holding
  its own KV cache) is too small to be worth the memory and the harder-to-read
  timings. The GPU, not Ollama's slot count, is the limit.
- The old models stay installed. Going back is one environment variable:
  `NEWS_JUDGE_MODEL=qwen3:8b` or `INVENTORY_MODEL=qwen3.8:27b-mxfp8`.

## Consequences

- The newsletter cache key includes the model name (ADR 0014), so the next
  town-news import asks the model about every passage again: 1,307
  passages, about 3 hours with thinking at `low` and 4 requests at once. The old answers stay in the cache, so
  switching back costs nothing.
- Qwen4 is larger in memory than `qwen3:8b` (about 24 GB loaded at an 8k
  context, against about 6 GB). The 64 GB Mac has room, but not for Qwen4
  and the 27B Qwen3 at the same time.
- The audit summary on the dashboard now names the model that produced it,
  so a reader can see when the model changed and whether agreement moved.
- The tool-calling agent ran end to end on Qwen4 with its Pocketbase
  writes caught (`scripts/agent_model_check.py`), not stored: the
  deterministic path already keeps those records current (ADR 0003), so a
  real run would only rewrite the same values. The agent's loop does not
  pin temperature; one house in an early 2-house trial ended in `error`
  and did not repeat in the 30-house run.
- Changing a model is now: with the candidate set in the environment, run
  `test_ollama_toolcall.py`, `agent_model_check.py`, `ollama_probe`, the
  monthly audit (`audit_crime_judge.py`) and a newsletter import without
  `--apply`; compare; then change the default and add a row to the table
  above.
