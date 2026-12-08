# ADR 0005: Licensed property-data API (RentCast) for beds/baths enrichment

Date: 2026-09-01
Status: Accepted, **validated 2026-09-02 — free tier only, do not
subscribe.** The gate below was run: bedroom coverage in this county is
~40%, which is not enough to justify $74/month, but the free tier is
clearly worth spending because bathrooms, property taxes and structural
features come back at near-full coverage. See "Validation results".

Review note (2026-11-14): still Accepted. As of `docs/handoff-2026-10-07.md`
zip 20784 had never been enriched and the listing sync had never run
successfully; the October run's outcome is not recorded in this folder
(the Oct 1-2 files in `data/rentcast/raw/` show a census call and listing
requests were made). Not verified against Pocketbase in this review.

## Context

The Field Catalog promises beds and baths. County Records cannot
deliver them, and this is structural, not a bug to fix:

- Maryland's statewide Real Property Assessments dataset (`ed4q-f8tm`),
  this system's backbone, has no bedroom or bathroom field anywhere in
  its schema — confirmed against a live sample 2026-08-29.
- The state's companion CAMA Detailed Building Characteristics dataset
  (`qjbk-5mtj`) was checked during the Phase 2 research: building
  type/style/grade/year/sqft only. Still nothing.
- SDAT's own per-parcel page explicitly prohibits automated collection
  (ADR 0001, 2026-08-31 addendum).
- PG County's permit systems key on permit activity, not standing
  structure attributes.

So the dashboard's beds/baths filter — the single most obvious thing
anyone wants to filter a house inventory by — is empty for every house
that is not currently listed, which is nearly all of them.

Zillow and Redfin have this data for off-market homes from two places:
county CAMA data where the county publishes room counts (Maryland does
not), and accumulated historical MLS listings (licensed, not public).
Zillow's public API was retired in 2021, ZTRAX discontinued in 2023, and
Bridge Interactive is for MLS-affiliated licensed partners. Bright MLS
(which covers PG County) has a modern RESO Web API gated behind
broker/agent sponsorship.

That leaves four honest options, of which the field's most common
answer is the one this project already ruled out.

## Decision

**Buy the data from an aggregator that licenses it, rather than scrape
it — and validate before paying.** RentCast is the chosen vendor:
`/v1/properties` returns structural attributes including bedrooms and
bathrooms, its free tier is 50 requests/month, its first paid tier is
$74/month, it requires no attribution, and — decisively for cost — it
supports bulk search by zip with up to 500 records per response, where
one response is one billed request. Zip 20785's ~11,700 parcels is
therefore ~24 requests, not ~11,700.

Explicitly rejected, and worth writing down so it stays rejected:

- **Grey-market scraping.** HomeHarvest (which hits Realtor.com's
  internal search API), the "Zillow API" wrappers on RapidAPI / Apify /
  Zillapi, and proxy services like ScrapingBee. This is the most common
  hobbyist answer by a wide margin and it is exactly what ADR 0001 ruled
  out. Routing a ToS violation through a vendor does not change whose
  terms are being broken. The fact that it would work is not the
  question.
- **ATTOM / Estated / CoreLogic.** Legitimate, but priced for
  businesses ($95/mo and up; Estated now $499+) for the same fields
  RentCast sells at hobby scale.

## The gate (the part that matters)

**RentCast's data quality for this specific county is unproven, and
this ADR does not assume it.** Their own docs warn that "data
availability of specific property record fields may vary by county and
state." Since Maryland's assessor data has no room counts, RentCast's
beds/baths for a Cheverly house that last sold in 1974 would have to
come from their historical-MLS side — which nobody outside RentCast can
confirm from documentation.

So `scripts/rentcast_spike.py` spends 10 of the 50 free requests on
real addresses and reports what came back, weighted deliberately toward
the longest-off-market houses in the inventory (a house that sold last
year is the easy case; any aggregator has it). Three outcomes:

- **Beds come back, including for long-off-market houses** → proceed to
  bulk enrichment; the paid tier becomes a reasonable question.
- **Beds come back only for recent sales** → RentCast has MLS-era data
  and nothing older, which means enrichment would fill in exactly the
  houses this project needs least. No-go for paying; keep the free tier
  for Tier 2 listings, where recency is the whole point.
- **No beds at all** → RentCast inherits Maryland's gap. Do not pay.
  Fall back to manual entry for shortlisted houses.

Nothing bulk-enriches and nothing gets paid for before that report is
read. `agent.py enrich-rentcast` defaults to a request budget of **0**
for the same reason.

## Validation results (2026-09-02)

The 10-address spike returned **MARGINAL — 4 of 10 with bedrooms, 3 of
them long-off-market**. Ten addresses cannot distinguish a real 40% from
an unlucky 70%, and querying forty more would have spent the entire
remaining free quota to sharpen one number.

`includeTotalCount=true` settled it for four requests instead, by
returning a match count in a response header rather than records
(`scripts/rentcast_census.py`). Zip 20785:

| Query | Count |
|---|---|
| All property records | 20,210 |
| ...with a bedroom count | 5,721 (28%) |
| Single Family + Townhouse | 9,979 |
| ...with a bedroom count | **3,965 (40%)** |

**The spike was not unlucky. Bedroom coverage on houses really is ~40%,
confirmed against 9,979 records rather than 10.** So the MARGINAL
verdict stands on its own terms: bulk enrichment leaves six houses in
ten with an empty beds field, and the dashboard's beds filter stays
mostly empty. Do not pay for this.

Three further findings, none of them visible from the spike's verdict
line, and together they change what this data source is *for*:

1. **Bathrooms are not bedrooms.** All 10 spike addresses came back with
   a bathroom count while only 4 had bedrooms — the two fields do not
   travel together, and the verdict keyed on the scarcer one.
   `tests/fixtures/rentcast_property_no_rooms.json` is now the real
   5813 Main payload: bathrooms 1.5, bedrooms absent. Note *absent*,
   not null — RentCast omits the key rather than sending an explicit
   null.
2. **RentCast counts units; SDAT counts parcels.** 20,210 records
   against Maryland's 11,672 parcels for the same zip, because an
   apartment building is one tax account and many RentCast records.
   More than half of an unfiltered zip pull would be records that can
   never match an Address Record — hence `--houses` / `--property-type`
   on `enrich-rentcast`, and hence the honest denominator being 9,979,
   not 20,210.
3. **A filtered search excludes records missing that field.** Their docs
   say nothing about null handling; the 20,210-vs-5,721 pair proves it
   empirically. That makes `bedrooms=1:*` a genuine quota lever
   (`--only-with-bedrooms`), not merely a filter.

The real payloads also carry, at apparently full coverage, fields this
project had **no source for at all**: `propertyTaxes` (feeding
`estimated_property_tax_monthly`, previously manual-only and flagged in
the schema doc as computable-someday), `features.garageSpaces` /
`garageType` (the only structured proxy for the woodworking-shop
question), plus `floorCount`, `architectureType`, `exteriorType`,
`roofType`, heating/cooling, `fireplace`, `history`, `owner`,
`ownerOccupied`, `subdivision`, `zoning` and `legalDescription`. There
is no `hoa` key at all in this county, so that mapping is dead code
here.

**Revised recommendation:** pull all 9,979 houses on the free tier
(~20 requests) rather than only the 3,965 with bedrooms (~8). The
bedroom-filtered pull is cheaper, but the no-bedroom houses still carry
taxes, garage and structure data worth having, unused requests do not
roll over, and the whole point of the retention design is that a field
nobody mapped today survives to be mapped later. One caveat on the tax
figures: `propertyTaxes` runs two years behind `taxAssessments` in the
live data (2023 vs 2025), so treat the monthly estimate as a budgeting
aid, not this year's bill.

## Consequences

**Provenance becomes a first-class concern.** For the first time this
project has two sources that can both answer the same question. Maryland
stays the source of record for everything it covers (sqft, year built,
assessed value, sale history, lat/lon) and enrichment never overwrites
those, even though RentCast returns them too — its copies stay in
`rentcast_raw` where a future conflict check can find them. Values that
RentCast *does* fill carry a `*_source` tag, so "where did this number
come from" is answerable from the record itself.

**Everything returned is retained, not just what is mapped.** Raw
responses are archived verbatim to `data/rentcast/raw/*.jsonl` before
being parsed, and the complete record is stored on the Address Record in
`rentcast_raw`. Two reasons: the quota, not compute, is the scarce
resource, so a call must never be spent twice for data already returned;
and RentCast sends more per property than this project currently has
columns for (features, tax history, owner, HOA), which would otherwise
be discarded at parse time and cost real money to get back. Only nine
fields were promoted to real Pocketbase columns — promoting a tenth
later is a five-minute change, while un-promoting one that 17,000
records now hold a misleading `0` in is not.

**A missing value is never written.** Pocketbase stores an omitted field
as `0`/`false`/blank rather than null, a gotcha that has now bitten this
project three separate times (`building_style`, `has_basement`,
`lat`/`lon` — the 33 pins in the Atlantic). `beds: 0` for a house
RentCast has no room count for would be a fourth and worse version:
a confident lie the dashboard would happily filter on. So
`to_enrichment_fields` omits rather than defaults, and
`scripts/backfill_rentcast_fields.py` ships in the same change as
`scripts/add_rentcast_fields.py` rather than after someone notices the
symptom.

**This is deterministic work, not Agent work.** Match by normalized
address, map a fixed field list, write — no judgment, so per ADR 0004 it
is a command, not a Tool. The judgment-requiring case (an ambiguous
listing-to-parcel match) belongs to Tier 2, and is precisely the
candidate ADR 0003's 2026-09-01 addendum is keeping the tool-calling
`run` path warm for.

**Two new external dependencies of a kind this project did not have
before:** a vendor account whose terms and pricing can change, and a
quota a careless loop can exhaust in seconds.

Worse than "exhaust", as it turns out. Checked against RentCast's own
billing page on 2026-09-01, after the implementation was written: **the
free plan does not stop at 50 requests, it bills overages at $0.20
each.** There is no error to catch; you find out on a card statement.
The intended bulk operation is ~24 requests for a whole zip, but a bug
that queried one address at a time across 20785's ~11,700 parcels would
be about $2,330. That arithmetic is the justification for the Budget
object refusing before an HTTP call leaves the machine, for the hard
ceiling in the ledger, and for `enrich-rentcast` defaulting to a budget
of zero.

Two further details from the same page, both now reflected in the code:
only a 200 with a body is billable (a 404 is free, so the ledger counts
`attempts` and `billable` separately -- the first stops a runaway loop,
the second is what should match their dashboard), and billing runs on
the subscription anniversary rather than the calendar month, hence
`RENTCAST_BILLING_ANCHOR_DAY`. A calendar-month ledger would have
drifted from their count by up to 30 days -- worst case reporting zero
spent while their period still had 40 on the clock.

Account setup, key restrictions and the current pricing table are in
`docs/rentcast-setup.md`.

## Sources

- RentCast: [API overview](https://www.rentcast.io/api),
  [pricing/help](https://help.rentcast.io/en/articles/7992900-rentcast-property-data-api),
  [property records](https://developers.rentcast.io/reference/property-records),
  [sale listings](https://developers.rentcast.io/reference/sale-listings)
- Maryland CAMA building characteristics:
  [qjbk-5mtj](https://opendata.maryland.gov/dataset/CAMA-Detailed-Building-Characteristics/qjbk-5mtj)
- Bright MLS developer access: [developer portal](https://developer.brightmls.com/)
- Full research writeup: `docs/data-sourcing-strategy.md`
