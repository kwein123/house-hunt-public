# 0002. Pocketbase (new collection) for storage, not a new SQLite file or MariaDB database

Date: 2026-08-29
Status: Accepted

Review note (2026-11-14): still Accepted and in use. Two consequences this
ADR did not foresee: (1) the collection's List/View/Create/Update/Delete
rules are still blank (public) per `docs/pocketbase-schema.md` "API rules
(MVP)", so anyone on the LAN/tailnet can write or delete records; (2)
`rentcast_raw` (full RentCast record, including owner names and mailing
addresses) is stored on every enriched Address Record, and
`dashboard/index.html` / `bargain-engine.js fetchAddresses()` request
records without a `fields=` list, so that blob is sent to every browser.
Both must be resolved before the planned public release (ADR 0013).
See also ADR 0016.

## Context

the Pi already runs three DB-shaped systems: SQLite for the Ecobee
logger/dashboard (a proven, low-ops pattern), MariaDB for Nextcloud, and
Pocketbase (currently backing part of the public site's `/api/*` route).
The owner wants this project's data kept separate from Ecobee's, and wants an
HTML interface with real filtering (by beds, price, sqft, etc.).

Mirroring the Ecobee pattern exactly (a bespoke SQLite file plus a
hand-built read API) is the most consistent choice with existing
precedent, but means hand-writing a filter/query API from scratch.
Pocketbase is already running on the Pi, is unrelated to Ecobee's SQLite
file (so "separate from Ecobee" is satisfied trivially), and gives a REST
API with built-in filter/sort syntax plus an admin UI out of the box —
which does most of the work the HTML filter interface needs.

## Decision

Store Address Records in a new Pocketbase collection (e.g.
`realestate_addresses`) on the Pi's existing Pocketbase instance, rather
than a new SQLite file or a new database inside MariaDB. The static HTML
dashboard queries this collection's REST endpoint directly with relative
URLs (same pattern as the Ecobee dashboard's `api/data` calls), using
Pocketbase's native filter query params for the UI's filter controls.

## Consequences

- Less code to write for the filter UI (Pocketbase does the filtering),
  at the cost of a dependency on Pocketbase's query syntax and its
  collection API-rule model for read/write access control.
- This project's data lives in the same underlying Pocketbase instance
  (and thus SQLite storage) as whatever the public site already stores
  there — if that ever needs to be a hard operational separation (e.g.
  independent backup/restore cadence), a dedicated second Pocketbase
  instance is the fallback, not a rewrite of the data model.
- Backups of this data ride along with however the existing Pocketbase
  instance's data volume is backed up (needs to be confirmed/added if it
  isn't already, alongside the Nextcloud/Ecobee backup jobs).
