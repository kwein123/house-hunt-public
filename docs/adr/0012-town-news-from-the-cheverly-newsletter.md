# 0012. Town news from the Cheverly newsletter, stored once and placed on the map

Date: 2026-09-26
Status: Accepted, built; backfill of 159 issues run locally.

## Context

ADR 0011 takes the police log out of the Town of Cheverly newsletter. The
rest of each issue is prose that matters to a buyer and is not published
anywhere else in structured form: development (the Cheverly Hill site on
the former hospital campus), zoning and site plans, road and bridge work,
traffic-safety changes, parks and flooding, code enforcement at a property.

The per-address news agent (ADR 0006) was the obvious home, but its
`address_news` collection is no longer read by any page. Incidents moved to
"store once, find nearby in the browser" (ADR 0009) for good reasons that
apply here too: one newsletter item concerns every house near it.

## Decision

1. **Store once, in a new `area_news` collection**, one row per place-tied
   item; the Incidents page lists items within its radius and look-back.
2. **The local model reads prose and nothing else** (ADR 0004/0008 split):
   - Code picks the passages: each issue is split into passages in reading
     order (pdfminer layout boxes), police-log rows removed, and only
     passages naming a real street (the parcel-data vocabulary) are sent.
     About 1,600 passages across 159 issues; ~10 a month after that.
   - The model (qwen3:8b, JSON-schema output, temperature 0) lists items:
     what, category, where, when, status.
   - Code decides the rest. A date is kept only if the passage states it
     (the model stamped the issue date on undated items). Places are
     resolved from parcel data: block, intersection, segment ("X between A
     and B"), a short street, or a named site. A "where" longer than 80
     characters is copied page text and is not placed (it had put a 2017
     hotel story at Town Hall). Repeats within a passage are merged.
     Summaries go through privacy.scrub.
3. **Named sites need evidence.** `src/sources/cheverly_places.json` maps a
   site's names to an address; the geocoder turns that into coordinates,
   so no coordinate is ever typed by hand. Each entry cites the issue that
   establishes it (Cheverly Hill = the Hospital Dr campus, per Feb 2026 p1).
   The import report lists the most frequent unplaced places, which is the
   to-do list for this file (Cheverly Row, the parks, the Columbia Park Road
   bridge).
4. **What is stored:** our one-sentence summary, category, status, stated
   date, place, coordinates, the issue and a link to its page. Not the
   town's text. Registered as `cheverly_newsletter` (storable), separate
   from `cheverly_pd_newsletter`, because what is kept differs.
5. **Cached and resumable:** every model answer is saved by passage +
   prompt version + model, so a stopped backfill resumes and a changed rule
   re-applies to cached answers at no cost.

## Consequences

- Long roads with no block given (Columbia Park Rd, Landover Rd) cannot be
  placed, and some of the most-discussed items are about them. A later
  step could place a named segment of a long road once its end points are
  in the gazetteer.
- Items repeat across issues (Cheverly Hill appears most months). That is
  kept on purpose: it is the timeline of a project, sorted newest first.
- The model occasionally includes an event the prompt says to skip (a block
  party). The audit sample in `data/cheverly/news-report.md` is where to
  judge whether the prompt needs tightening; a prompt change bumps
  `PROMPT_VERSION`, which re-asks every passage.
- `area_news` is created once with admin credentials
  (`import_cheverly_news.py --create-collection`); the monthly script then
  keeps it current when Ollama is running.

## After the full backfill (2026-09-27)

1,279 passages read, 2,035 items, 411 placed. Two corrections, both in code
(no re-asking the model):

- **Venues are not subjects.** The audit sample was dominated by committee
  meetings, markets and classes "at Town Hall", and "SHA will hold a meeting
  at Town Hall about Landover Road" was placed at Town Hall. A gazetteer
  entry can be `"venue": true`; naming it places nothing.
- **Segments inside longer phrases** ("one block of Inwood Street between
  Cheverly Avenue & Belleview Avenue") are now found.

Sites added with evidence from the newsletters: Town Park, Legion Park,
Boyd Park, Cheverly-East Park. One pairing was rejected on purpose: a
hike "starting at [a resident's] house" beside Euclid Woods is neither
evidence of the park's location nor an address we should use.
