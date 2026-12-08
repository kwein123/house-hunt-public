# 0016. Static dashboard pages that read Pocketbase directly from the browser

Date: 2026-11-14 (retroactive: first draft 2026-08-30, re-architected 2026-09-01)
Status: Accepted for the private (LAN/Tailscale) deployment; **must be revisited before any public release**

## Context

ADR 0002 picked Pocketbase partly because its REST API and filter syntax
"do most of the work the HTML filter interface needs". The dashboard was
then built with no backend of its own: `dashboard/*.html` plus a shared
`bargain-engine.js`, served by a standalone nginx container on the Pi
(`docs/dashboard-deploy.md`), deployed by `scp`.

## Decision

- Pages fetch `realestate_addresses`, `area_incidents` and `area_news`
  straight from Pocketbase (`POCKETBASE_URL` hard-coded to the Pi's
  Tailscale IP in `bargain-engine.js:21` and `index.html:333`).
- Only the distance scope is filtered server-side; everything else
  (filters, Match Score, Bargain Score, incident proximity, ADR 0007/0009)
  is computed in the browser.
- Security boundary is network reachability only: "No auth of any kind.
  Tailscale/LAN reachability is the entire security" (dashboard-deploy.md).

## Consequences

- Zero server code, trivially deployable, testable with node
  (`tests/test_dashboard_filters.mjs`, `test_incident_comparability.mjs`).
- Every visitor downloads every in-scope record. `index.html` and
  `bargain-engine.js fetchAddresses()` do not pass `fields=`, so each
  record's `rentcast_raw` blob (owner names, mailing addresses) goes to the
  browser. `incidents.html` and `fetchAllPages` already restrict fields.
- Public release (ADR 0013) is incompatible with this as built: it would
  need read-only API rules, an explicit field allow-list (or a published
  export without owner data), and an end to public Create/Update/Delete.

## Addendum 2026-12-01: public copy is a static snapshot, not this

The public release did not change this design; it sidestepped it.
`scripts/export_public_snapshot.py` writes an allow-listed, redacted copy of
the pages and data to `public-site/` (no `rentcast_raw`, owner fields,
foreclosure collection, or house-numbered incidents), and `dashboard/pb-static.js`
answers the pages' Pocketbase REST calls from those JSON files. It is served
by Caddy at https://sweetbriarcomputing.com/house-hunt/ (`scripts/deploy_public_site.sh`).
The private dashboard keeps reading Pocketbase directly on the tailnet, with
the consequences above. Details: `docs/public-release-review.md`.
