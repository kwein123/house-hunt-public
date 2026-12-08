# 0009. Store county incidents once; compute proximity in the browser

Date: 2026-09-23
Status: Accepted

## Context

After ADR 0008, a crime "finding" is a pure function of (incident, address):
distance, same block, same street. The pipeline still stored that function's
output as one `address_news` row per (address, incident) pair: ~300 rows per
house near busy roads, roughly three million rows on a Raspberry Pi for zip
20785 alone. With judging free, those writes became almost the entire cost
of a News run.

It was also a latent problem for the web pages. They loaded findings per
address in batches; fast only because ~1% of addresses had been processed.
At full coverage a 3-mile load would have pulled hundreds of thousands of
rows.

`FIRST_RUN_MAX_FINDINGS = 5` (documented in two places as capping a first
run to "the five most interesting findings") was never enforced. This ADR
makes that question moot rather than answering it.

The owner's condition (2026-09-23): acceptable if user-page loads get no more
than a few seconds or ~15% slower.

## Decision

- New collection `area_incidents`: each county incident stored once, with
  only its structured fields and coordinates. UNIQUE `dedup_key`; indexes on
  (lat, lon) and date. Source policy enforced at the write boundary as in
  store.py.
- `scripts/sync_incidents.py` fills it: a full sync (~79,000 county rows)
  the first time, then incremental syncs re-reading 30 days before the
  newest stored incident (the county publishes late). Idempotent.
- The pages (`bargain-engine.js`) load only the incidents inside the loaded
  houses' bounding box plus 1 km, only four-to-six columns, with page
  requests in parallel, and answer "how many incidents within R metres of
  this house" with a grid index in the browser.
- Tolerance is now "at most N incidents within R metres in the last Y
  years". The "not yet checked" state disappears for crime: any house with
  coordinates is checked against whatever the last sync covered, and the
  page states the newest incident date it has.
- The per-address News pipeline stays for future unstructured sources. It
  should no longer be run for crime.

## Consequences

- Crime "runs" become a sync of minutes the first time and seconds after.
- Page loads: comparable to today's sparse data (one more parallel fetch of
  a few thousand small rows), and far faster than the per-address design
  would have been at full coverage. Proximity math is milliseconds.
- `address_news` crime rows already written remain but are no longer read
  by the pages. They can be deleted later by `agent_run_id` if space
  matters.
- Incident categories other than crime (permits, zoning...) will need the
  same treatment when a structured source for them is added.
