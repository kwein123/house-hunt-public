# 0017. A hand-started monthly shell script is the only scheduler

Date: 2026-11-14 (retroactive: script dated 2026-09-26)
Status: Accepted (documented after the fact)

## Context

The system has a dozen idempotent sync/backfill scripts with dependencies
between them (incidents before coverage, listings before bedroom
estimates). No cron, launchd or systemd configuration exists anywhere in
this folder.

## Decision

`scripts/monthly_update.sh` runs steps 1-9 in dependency order, logs to
`data/logs/monthly-<date>.log`, carries on past a failed step and exits
non-zero if any failed. It re-execs itself under `caffeinate -dims`, reads
only the `POCKETBASE_URL` / `RENTCAST_API_KEY` export lines from
`~/.zshrc`, skips the Ollama step if Ollama is down and the RentCast step
if the key is missing or the free quota is nearly spent. The owner starts it
by hand on the Mac.

## Consequences

- Nothing runs if nobody remembers to run it. Evidence: two runs in the
  folder (2026-09-26, 2026-10-08); none since, as far as `data/logs/`
  shows. The 2026-10-08 run failed step 4 (MD Planning read timeout).
- RentCast spend is guarded by the ledger (`data/rentcast/request-ledger.json`)
  and the billing-anchor setting, which the 2026-10-07 handoff says was
  not set.
- Inferred (not stated anywhere in the folder): the RentCast spend risk
  and the need for Ollama to be running may be why it was never put on a
  timer. A launchd job is the obvious next step if that changes.

## Addendum 2026-12-02: one timer, for RentCast only

- The monthly script is still started by hand (last runs 2026-11-30; it now
  has steps 2b foreclosures, 7c crime-judge audit and 10 public snapshot).
- A launchd job now runs `scripts/weekly_listings.sh` every Monday 07:30
  (`ops/mac/com.sweetbriar.realestate.weekly-listings.plist`, installed in
  `~/Library/LaunchAgents`): listings for every inventory zip plus 3 value
  estimates. It is safe to automate because the ledger caps it inside the
  free 50 and it needs no Ollama -- the two reasons inferred above for not
  timing the monthly run. Monthly step 8 skips itself if a weekly log is
  under 8 days old. Budget maths: `docs/rentcast-setup.md`.
