# 0001. County records as the data backbone, not Zillow/Redfin scraping

Date: 2026-08-29
Status: Accepted; data-access part superseded by ADR 0010 (see review note)

Review note (2026-11-14): **Partially superseded.** The *data-access* part
(opendata.maryland.gov Socrata dataset) is superseded by ADR 0010 -- that
portal began blocking scripts on 2026-09-23, and `md_open_data.py` now
dispatches to `md_planning.py` by default (`MD_PARCEL_SOURCE=planning`).
Listing status is no longer only a search link: RentCast's listings
endpoint (ADR 0005, `scripts/sync_listings.py`) is the intended source.
The principle -- public/licensed data, no scraping, no bot-check
workarounds -- is unchanged and still enforced (ADR 0006, 0010).

## Context

The obvious way to build a real-estate inventory tool is to scrape Zillow
(or Redfin/Realtor.com) search results for a street. But those sites'
Terms of Service explicitly prohibit automated scraping, and they
actively fingerprint and block bot traffic — repeated automated hits risk
an IP ban (which could affect other household internet use) on top of
straightforward ToS/legal exposure. This isn't a hypothetical: Zillow in
particular is known for aggressive anti-scraping enforcement.

The target street (Main St, Cheverly, MD) sits in Prince George's
County, MD, which — like most US counties — publishes parcel-level
property data (beds/baths/sqft/lot size/year built/assessed value/sale
history) as open government data via GIS/assessment portals. This is
public record, meant to be queried programmatically, with no ToS
scraping conflict.

## Decision

Prince George's County / Maryland SDAT parcel and assessment data is the
system's primary, always-legal data source ("County Records" in
CONTEXT.md) for every Address Record's core Field Catalog. Zillow/Redfin
etc. are used only for a narrow "Listing Check": an infrequent lookup of
one already-known address's public listing page, to learn current
for-sale status and list price — never search-result crawling, never
concurrent/bulk requests.

## Consequences

- The system will not surface off-MLS marketing copy, photos, or agent
  remarks that only listing sites carry — those require a human glance at
  the listing site once a house is confirmed for-sale.
- Coverage of "which houses on the street are currently for sale" is a
  degree less real-time than a search-page scraper would give, since it's
  driven by periodic Listing Checks of already-known addresses rather
  than continuous crawling.
- This choice needs to be revisited (not silently abandoned) if the
  system is ever pointed at counties with weaker open-data portals —
  Prince George's/Maryland SDAT publish good data; not every county does.

## Addendum (2026-08-30): Listing Check is a human-clickable link, not automation, for now

Building `check_listing_status` for real surfaced that Zillow/Redfin's
bot-detection isn't primarily a *volume* problem this design already
solves (infrequent, single-address, honestly-identified requests) — it's
that these sites actively try to fingerprint "a real browser" vs. "a
script" on every single request, including the first one. A plain HTTP
request is likely to be blocked or served a CAPTCHA regardless of rate.

For the MVP, `check_listing_status` returns `listing_status="unknown"`
plus a constructed search URL for a human to click — it does not attempt
to scrape or parse a real listing page. A confidently-wrong automated
"not for sale" would be worse than an honest "go check yourself" for a
decision this size. Real automation (careful browser-driven fetching,
still address-by-address, still never search-crawling) is a possible
future upgrade, not an MVP gap to silently paper over.

## Addendum (2026-08-31): SDAT's own website is also off-limits for automation, on legal grounds this time

While looking into legitimate ways to fill in beds/baths (a gap this ADR's
"Known data gaps" already flags — the bulk county open dataset has no
room-count fields at all), the obvious next idea was: `sdat_link`
already points at Maryland SDAT's own per-parcel detail page, a single
known URL per record, not a search/crawl — exactly the shape of request
this ADR already treats as fine.

It isn't. Loading that page (via a real browser, not just a raw HTTP
GET) shows this directly on the search page every detail page sits
behind: *"THE TERMS OF USE for the SDAT website prohibit any form of
automatic or robotic data collection, extraction or copying, such as
data mining or web scraping."* This is a different, and clearer, reason
to avoid automating it than Zillow's bot-detection (which is a
reliability problem) — it's an explicit ToS prohibition on a government
site, and it applies regardless of request volume or single-address
targeting. Separately, the page is also an ASP.NET application that
doesn't deep-link from a URL's query string alone (it needs an actual
form submission/session), so a bare `requests.get()` against a
`sdat_link` wouldn't even reach the real detail page in the first place.

**Practical effect:** `sdat_link` stays exactly what it already is — a
link for a human to click — and no Tool should ever be built to fetch or
parse that page's contents. This does not affect `md_open_data.py`,
which queries the separate Socrata bulk API at opendata.maryland.gov
(sanctioned for exactly this kind of programmatic access, per this
ADR's original Decision) — only SDAT's own interactive website is
off-limits.

See CONTEXT.md's "Known data gaps" for where the beds/baths question
stands after this finding.
