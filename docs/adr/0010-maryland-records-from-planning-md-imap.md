# 0010. Maryland property records from Department of Planning (MD iMAP)

Date: 2026-09-23
Status: Accepted. Supersedes the data-access part of ADR 0001 (the
"public government records, not scraping" principle is unchanged).

## Context

opendata.maryland.gov (Socrata dataset ed4q-f8tm), the source of every
Address Record, began answering scripts with a Cloudflare managed
challenge (HTTP 403, "Just a moment..."). Browsers pass it. Getting
around a bot check would break ADR 0001's rule, so it was not attempted.

The same SDAT data is published by the Maryland Department of Planning
as ArcGIS REST services on mdgeodata.md.gov. Checked live, from the owner's
Mac with curl (i.e. scripted access works):

- Licence: freely distributable if the metadata is unmodified; derived
  data must acknowledge the State of Maryland. The listing itself
  recommends the REST endpoint for bulk use.
- Parcel layer (MD_PropertyData/0): every parcel (zip 20785: 11,635 vs
  the portal's 11,672). Sale fields are per-record stale: each record is
  refreshed on its own schedule (MDPVDATE); 2410 Valley Way showed 2009.
  Its assessment field is the appraised full value (NFMTTLVL).
- Sales layer (MD_PropertySales/0): rolling ~12 months of transfers
  (20785: 502, 2025-06-02 to 2026-05-13), current, with the current
  phased-in total assessment (CURTTLVL) the portal used.
- Neither has bedrooms or bathrooms; no Maryland public layer does.
- New and useful: SDAT construction-quality grade (STRUGRAD, 1-9).

## Decision

- `sources/md_planning.py` reads both layers, merges per account (the
  most recent transfer date wins), and translates rows into the old
  portal's field names, so `md_open_data`'s existing parsing, the
  structure filter, seeding and distance code are unchanged.
  `MD_PARCEL_SOURCE=planning` is the default; `portal` remains.
- `scripts/refresh_from_planning.py` (monthly) updates existing records
  conservatively: never replaces a newer sale with an older one; takes
  assessments only from the like-for-like current figure; fills other
  details only where missing; sets construction grade.
- Construction quality becomes a Match Score factor ("Better construction
  quality") and a Compare row, with a glossary entry making clear it is
  build quality, not current condition.
- Attribution footer on every page using the shared engine.
- Owner and seller names are not taken from Planning's layers.

## Consequences

- Seeding and refreshes work by script again, on sanctioned terms.
- Residual gap, new areas only: a house whose parcel record is stale and
  whose latest sale predates the sales layer's window shows an older
  sale. Existing records are protected by the never-go-backwards rule.
- New seeds without a recent sale get the appraised full value rather
  than the phased-in current assessment -- slightly higher for houses
  mid phase-in. The estimator's empirical assessed-to-market ratio
  absorbs a consistent difference; a mixed area is the remaining risk.
