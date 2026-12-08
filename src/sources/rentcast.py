"""
RentCast property-data client (see docs/data-sourcing-strategy.md and
ADR 0005).

WHY THIS EXISTS: Maryland's open dataset -- this system's backbone
(md_open_data.py) -- has no bedroom or bathroom counts anywhere in its
schema, and neither does the state's companion CAMA building-
characteristics dataset. SDAT's own website forbids automated
collection (ADR 0001 addendum), and every "free Zillow API" is either
retired, licensee-only, or a ToS violation laundered through a vendor.
RentCast is the one aggregator that licenses this data legitimately and
sells it at hobby scale (free tier: 50 requests/month).

WHAT IS NOT YET PROVEN: RentCast's own docs warn that "data
availability of specific property record fields may vary by county and
state." Since Maryland's assessor data has no room counts, RentCast's
beds/baths for a long-off-market Prince George's County house would
have to come from their historical-MLS side, and that is exactly the
thing nobody can confirm from the outside. So this module is built
first as a MEASURING instrument (scripts/rentcast_spike.py spends 10 of
the 50 free calls and reports what actually comes back), and only
second as an enrichment pipeline. Do not bulk-enrich, and do not pay,
before reading that report.

THREE DESIGN RULES, each one a scar from this repo's own history:

1. PAGINATE FROM DAY ONE. A silently-capped single request has now
   bitten this project three separate times in three different layers
   (Socrata's 1,000-row cap, Pocketbase's 500-row perPage cap, the
   dashboard's own fetch) -- see CONTEXT.md's "Confirmed data quirks".
   RentCast caps at 500 records per response and expects offset paging,
   so `_paged_get` is the only way anything here fetches a collection.

2. THE QUOTA, NOT COMPUTE, IS THE SCARCE RESOURCE. Every response is
   archived verbatim to JSONL before anything is parsed out of it, and
   every request is counted against a persisted ledger with a hard
   ceiling. A re-run reads the archive instead of re-spending a call.
   Fifty requests a month means a careless loop is not a slow script,
   it is a month of quota gone in ten seconds.

3. RETAIN EVERYTHING, MAP CONSERVATIVELY. RentCast returns far more per
   property than this project currently has Pocketbase fields for
   (features, tax history, owner info, HOA). All of it is kept -- in
   the raw JSONL archive on disk AND in a `rentcast_raw` JSON field on
   the Address Record -- so a field nobody thought to map today is
   still there tomorrow without spending the call again. Only a small,
   explicitly-listed subset is promoted into dedicated Pocketbase
   fields (see FIELD_MAP), and every promoted value carries a source
   tag so a future county-vs-RentCast conflict is visible instead of
   silent.

Environment:

    export RENTCAST_API_KEY=...          # required for any live call
    export RENTCAST_DATA_DIR=/some/path  # optional; defaults to ./data/rentcast
"""
from __future__ import annotations

import json
import os
import re
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable, Optional

import requests

BASE_URL = "https://api.rentcast.io/v1"
API_KEY_ENV = "RENTCAST_API_KEY"

# RentCast's documented per-response ceiling. One response = one billed
# request regardless of how many records it carries, which is the entire
# reason zip-wide enrichment is affordable at all: ~11,700 parcels in
# 20785 is ~24 requests, not ~11,700.
MAX_PAGE_SIZE = 500

# Free tier ("Developer" plan), as advertised 2026-09-01. Not
# authoritative -- RentCast's dashboard is -- but a ceiling this code
# refuses to cross on its own is worth having even if it is conservative.
#
# READ THIS BEFORE RAISING IT: the free plan does NOT hard-stop at 50.
# Request 51 is billed as an overage at **$0.20 each** (confirmed
# 2026-09-01 against rentcast.io/api's pricing table). There is no "you
# ran out" error to catch -- you find out on a card statement. A bug
# that looped one request per address over zip 20785's ~11,700 parcels
# instead of paginating by zip would be roughly $2,330. That specific
# arithmetic is why the ceiling below, the Budget object, and the
# persisted ledger all exist, and why every command that could loop
# defaults to spending zero.
MONTHLY_FREE_QUOTA = 50
FREE_TIER_OVERAGE_USD = 0.20

# RentCast bills on a SUBSCRIPTION ANNIVERSARY, not a calendar month:
# "each month, on the same day of the month that you first activated
# your current API plan." A ledger keyed on calendar months would
# therefore drift out of agreement with their dashboard by up to 30
# days -- worst case, showing 0 spent on the 1st while their period
# still has 40 on the clock. Set this to the day of the month you
# activated the plan. Clamped to 1-28 so a plan activated on the 31st
# does not produce a period that some months cannot contain.
BILLING_ANCHOR_DAY_ENV = "RENTCAST_BILLING_ANCHOR_DAY"

# The validation spike's budget, straight from the strategy doc: spend
# ~10 of the 50, look at what came back, then decide.
DEFAULT_SPIKE_BUDGET = 10

REQUEST_TIMEOUT_SECONDS = 30
USER_AGENT = "sweetbriar-realestate-agent/0.1 (personal research tool; not for redistribution)"


class RentCastError(RuntimeError):
    """Any failure that should stop the caller rather than be papered over."""


class QuotaExceeded(RentCastError):
    """
    Raised BEFORE a request goes out, never after. A budget that only
    reports overspending after the fact is not a budget.
    """


# --------------------------------------------------------------------
# Paths: raw archive + request ledger
# --------------------------------------------------------------------

def data_dir() -> Path:
    override = os.environ.get("RENTCAST_DATA_DIR")
    if override:
        return Path(override)
    return Path(__file__).resolve().parent.parent.parent / "data" / "rentcast"


def raw_dir() -> Path:
    return data_dir() / "raw"


def ledger_path() -> Path:
    return data_dir() / "request-ledger.json"


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def billing_anchor_day() -> int:
    try:
        raw = int(os.environ.get(BILLING_ANCHOR_DAY_ENV, "1"))
    except ValueError:
        raw = 1
    return min(max(raw, 1), 28)


LEDGER_PERIOD_ENV = "RENTCAST_LEDGER_PERIOD"
RESET_HOUR_ENV = "RENTCAST_BILLING_RESET_HOUR_UTC"


def billing_reset_hour_utc() -> int:
    """Hour (UTC, 0-23) at which RentCast starts a new period on the anchor
    day. 0 = midnight UTC, the old behaviour. Read it off their dashboard
    the morning a period resets and put it in ~/.zshrc."""
    try:
        return min(max(int(os.environ.get(RESET_HOUR_ENV, "0")), 0), 23)
    except ValueError:
        return 0


KEEP_FREE_ENV = "RENTCAST_KEEP_FREE"
KEEP_FREE_DEFAULT = 10


def keep_free() -> int:
    """Free requests the owner keeps in hand each period for houses he picks
    himself (2026-12-04, his choice: 10). Value estimates never spend into
    them, the weekly ones and hand-run ones alike; the listings sync and an
    explicit --reserve are not affected. Override with RENTCAST_KEEP_FREE."""
    try:
        return max(int(os.environ.get(KEEP_FREE_ENV, KEEP_FREE_DEFAULT)), 0)
    except ValueError:
        return KEEP_FREE_DEFAULT


def billing_period_start(today: Optional[date] = None) -> str:
    """
    ISO date the current RentCast billing period began, used as the
    ledger key. Defaults to the 1st (plain calendar months) so this
    behaves sensibly before anyone sets the anchor -- but set
    RENTCAST_BILLING_ANCHOR_DAY to your plan's activation day and the
    local count agrees with RentCast's dashboard instead of drifting
    from it.
    """
    # An explicit period wins (2026-12-01): RentCast's period does not roll
    # at midnight UTC, so on the last night of a period a run can be told
    # which period it belongs to, e.g. RENTCAST_LEDGER_PERIOD=2026-11-02.
    forced = os.environ.get(LEDGER_PERIOD_ENV, "").strip()
    if forced and today is None:
        return date.fromisoformat(forced).isoformat()
    anchor = billing_anchor_day()
    if today is None:
        # RentCast resets at a time of day, not at midnight UTC: shift the
        # clock back by that hour so the ledger rolls when they do.
        today = (datetime.now(timezone.utc) - timedelta(hours=billing_reset_hour_utc())).date()
    if today.day >= anchor:
        return today.replace(day=anchor).isoformat()
    year, month = (today.year, today.month - 1) if today.month > 1 else (today.year - 1, 12)
    return date(year, month, anchor).isoformat()


def next_period_start(today: Optional[date] = None) -> date:
    """The day the next billing period begins (the anchor day of next month)."""
    start = date.fromisoformat(billing_period_start(today))
    year, month = (start.year, start.month + 1) if start.month < 12 else (start.year + 1, 1)
    return date(year, month, start.day)


def weekly_runs_left(weekday: int = 0, today: Optional[date] = None) -> int:
    """How many more weekly runs (default Mondays) fall in this period after
    today -- what the value estimates must leave room for (2026-12-01)."""
    # The period's end comes from the same call the ledger uses, so a forced
    # RENTCAST_LEDGER_PERIOD applies here too (only when today is not given).
    end = next_period_start(today)
    today = today or (datetime.now(timezone.utc) - timedelta(hours=billing_reset_hour_utc())).date()
    d, n = today + timedelta(days=1), 0
    while d < end:
        n += d.weekday() == weekday
        d += timedelta(days=1)
    return n


# --------------------------------------------------------------------
# Request ledger -- the hard stop that makes a 50/month quota survivable
# --------------------------------------------------------------------

def load_ledger() -> dict:
    path = ledger_path()
    if not path.exists():
        return {"by_period": {}, "total_attempts": 0, "total_billable": 0}
    try:
        with open(path) as fh:
            return json.load(fh)
    except (json.JSONDecodeError, OSError):
        # A corrupt ledger must never be silently treated as "zero calls
        # spent" -- that is the one failure mode that costs real money,
        # because past 50 the free plan bills overages rather than
        # stopping.
        raise RentCastError(
            f"Request ledger at {path} exists but could not be read. Refusing to "
            f"treat that as 'no requests spent yet' -- fix or delete the file "
            f"deliberately (and check RentCast's own dashboard for your real "
            f"period-to-date usage first)."
        )


def _period_counts(ledger: Optional[dict] = None, period: Optional[str] = None) -> dict:
    ledger = ledger if ledger is not None else load_ledger()
    period = period or billing_period_start()
    entry = (ledger.get("by_period") or {}).get(period) or {}
    return {"attempts": int(entry.get("attempts", 0)), "billable": int(entry.get("billable", 0))}


def billable_this_period(ledger: Optional[dict] = None) -> int:
    """
    Requests RentCast will actually charge for this billing period.

    Only a 200 with a response body is billable -- confirmed against
    their billing docs 2026-09-01: "You will also not be billed for
    requests that return an error (a status code other than 200)." So a
    404 for an address they have never heard of is free, and this
    counter is the one that should agree with their dashboard.
    """
    return _period_counts(ledger)["billable"]


def attempts_this_period(ledger: Optional[dict] = None) -> int:
    """
    Every request that left this machine, billable or not. Distinct from
    billable_this_period on purpose: a loop that 404s forever costs
    nothing but is still a bug hammering someone's API, and the Budget
    counts THIS number so such a loop still terminates.
    """
    return _period_counts(ledger)["attempts"]


def remaining_free_quota() -> int:
    """
    Billable requests left before overages start. Note "before overages
    start", not "before requests stop" -- the free plan has no hard
    stop; request 51 is billed at $0.20 (FREE_TIER_OVERAGE_USD).
    """
    return max(0, MONTHLY_FREE_QUOTA - billable_this_period())


def _write_ledger(mutate) -> None:
    path = ledger_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    ledger = load_ledger()
    ledger.setdefault("by_period", {})
    period = billing_period_start()
    entry = ledger["by_period"].setdefault(period, {"attempts": 0, "billable": 0})
    mutate(ledger, entry)
    tmp = path.with_suffix(".json.tmp")
    with open(tmp, "w") as fh:
        json.dump(ledger, fh, indent=2, sort_keys=True)
    tmp.replace(path)


def _record_attempt(endpoint: str, params: dict) -> None:
    """
    Written BEFORE the request goes out, so a crash or Ctrl-C mid-flight
    still leaves evidence the call happened. An optimistic ledger is
    worse than no ledger.
    """
    def mutate(ledger, entry):
        entry["attempts"] = int(entry.get("attempts", 0)) + 1
        ledger["total_attempts"] = int(ledger.get("total_attempts", 0)) + 1
        ledger["last_call"] = {"at": _now_iso(), "endpoint": endpoint, "params": params}
    _write_ledger(mutate)


def _record_outcome(status: int) -> None:
    """Second write, once the status is known: only a 200 is billable."""
    if status != 200:
        return
    def mutate(ledger, entry):
        entry["billable"] = int(entry.get("billable", 0)) + 1
        ledger["total_billable"] = int(ledger.get("total_billable", 0)) + 1
    _write_ledger(mutate)


class Budget:
    """
    A per-invocation spending cap, on top of the monthly ledger.

    Deliberately an object passed down through every call rather than a
    module-level counter: a paginated fetch decides how many requests it
    needs at runtime, and the caller ("spend at most 10 on this spike")
    has to be able to stop it mid-loop. `spend()` is called before the
    HTTP request, so a budget of 0 means zero requests leave the machine,
    not "one, then complain".
    """

    def __init__(self, limit: int, label: str = "this run"):
        self.limit = int(limit)
        self.label = label
        self.spent = 0

    @property
    def remaining(self) -> int:
        return max(0, self.limit - self.spent)

    def spend(self, endpoint: str, params: dict) -> None:
        if self.spent >= self.limit:
            raise QuotaExceeded(
                f"Request budget for {self.label} is exhausted ({self.spent}/{self.limit} "
                f"used) -- stopping before calling {endpoint}. Nothing was spent on this "
                f"attempt. Raise the budget deliberately if you really want more."
            )
        billed = billable_this_period()
        if billed >= MONTHLY_FREE_QUOTA:
            raise QuotaExceeded(
                f"The local ledger says {billed} billable request(s) have already been made "
                f"this billing period (started {billing_period_start()}), at or past the "
                f"{MONTHLY_FREE_QUOTA} included in the free plan. Refusing to call "
                f"{endpoint}. This is NOT a limit RentCast enforces -- past 50 they bill "
                f"${FREE_TIER_OVERAGE_USD:.2f} per request rather than stopping you -- so "
                f"this refusal is the only thing between a runaway loop and a surprise "
                f"invoice. Check their dashboard for your real usage; if you are on a paid "
                f"tier, raise MONTHLY_FREE_QUOTA deliberately."
            )
        self.spent += 1
        _record_attempt(endpoint, params)

    def __repr__(self) -> str:
        return f"<Budget {self.label}: {self.spent}/{self.limit} spent>"


# --------------------------------------------------------------------
# Raw archive -- rule 3: keep everything, verbatim, before parsing
# --------------------------------------------------------------------

def archive_path(endpoint: str) -> Path:
    slug = endpoint.strip("/").replace("/", "-")
    return raw_dir() / f"{slug}-{billing_period_start()}.jsonl"


def _archive(endpoint: str, params: dict, status: int, payload: Any, headers: Optional[dict] = None) -> None:
    """
    One JSONL line per HTTP response, written BEFORE anything is parsed
    out of it. The envelope keeps the request that produced it, so a
    year from now it is still obvious what was asked and when -- and so
    load_archived_records() can rebuild a cache without re-spending a
    call. Errors are archived too: knowing a request was made and came
    back 404 is worth exactly as much quota as a successful one cost.
    """
    path = archive_path(endpoint)
    path.parent.mkdir(parents=True, exist_ok=True)
    line = {
        "fetched_at": _now_iso(),
        "endpoint": endpoint,
        "params": params,
        "http_status": status,
        "record_count": len(payload) if isinstance(payload, list) else (1 if payload else 0),
        # A census request (includeTotalCount) puts its entire answer in a
        # HEADER, not the body -- archiving only the payload would throw
        # away the thing the request was made for. Kept to the few headers
        # that carry information rather than the whole set.
        "headers": {k: v for k, v in (headers or {}).items()
                    if k.lower() in ("x-total-count", "x-request-id", "date")},
        "payload": payload,
    }
    with open(path, "a") as fh:
        fh.write(json.dumps(line, sort_keys=True) + "\n")


def iter_archived_responses(endpoint: Optional[str] = None) -> Iterable[dict]:
    """Every archived response envelope, oldest file first. Optionally
    filtered to one endpoint (e.g. "properties")."""
    directory = raw_dir()
    if not directory.exists():
        return
    for path in sorted(directory.glob("*.jsonl")):
        with open(path) as fh:
            for raw_line in fh:
                raw_line = raw_line.strip()
                if not raw_line:
                    continue
                try:
                    envelope = json.loads(raw_line)
                except json.JSONDecodeError:
                    continue
                if endpoint and envelope.get("endpoint") != endpoint:
                    continue
                yield envelope


def load_archived_records(endpoint: str = "properties") -> list[dict]:
    """
    Every property record ever pulled, flattened out of the archive
    envelopes. Later responses win over earlier ones for the same
    RentCast id, so a re-fetch supersedes rather than duplicates.
    """
    by_id: dict[str, dict] = {}
    positional: list[dict] = []
    for envelope in iter_archived_responses(endpoint):
        payload = envelope.get("payload")
        records = payload if isinstance(payload, list) else ([payload] if isinstance(payload, dict) else [])
        for record in records:
            if not isinstance(record, dict):
                continue
            rid = record.get("id")
            if rid:
                by_id[rid] = record
            else:
                positional.append(record)
    return list(by_id.values()) + positional


def _param_key(params: dict) -> str:
    """Stable identity for one request's parameters, for archive lookup."""
    return json.dumps({k: str(v) for k, v in params.items()}, sort_keys=True)


def archived_pages(endpoint: str = "properties") -> dict[str, Any]:
    """
    Every SUCCESSFUL response already on disk, keyed by the exact
    parameters that produced it.

    This is what makes a re-run free instead of merely idempotent.
    Learned the expensive way on 2026-09-02: a run that had already
    paginated all 9,979 houses in zip 20785 was re-invoked and started
    re-fetching page 0 from scratch, spending 16 more requests on data
    already sitting in this directory before the ledger ceiling stopped
    it. The archive was there the whole time; nothing consulted it.

    Only 200s are indexed. A 404 is a real answer about one address, but
    it is not a page of results to reuse, and re-asking it is free.
    """
    index: dict[str, Any] = {}
    for envelope in iter_archived_responses(endpoint):
        if envelope.get("http_status") != 200:
            continue
        params = envelope.get("params")
        if isinstance(params, dict):
            index[_param_key(params)] = envelope.get("payload")
    return index


# --------------------------------------------------------------------
# HTTP
# --------------------------------------------------------------------

def api_key() -> str:
    key = os.environ.get(API_KEY_ENV)
    if not key:
        raise RentCastError(
            f"{API_KEY_ENV} is not set. Create a free RentCast account "
            f"(https://app.rentcast.io/app/api), copy the API key, and "
            f"`export {API_KEY_ENV}=...` before running anything that makes a "
            f"live call. Offline commands (--dry-run, backfills that read the "
            f"archive) do not need it."
        )
    return key


def _get(endpoint: str, params: dict, budget: Budget) -> tuple[int, Any, dict]:
    """
    One billed request. Archives whatever comes back -- including
    non-200s -- then hands it to the caller.
    """
    budget.spend(endpoint, params)
    url = f"{BASE_URL}/{endpoint.lstrip('/')}"
    resp = requests.get(
        url,
        params=params,
        headers={"X-Api-Key": api_key(), "Accept": "application/json", "User-Agent": USER_AGENT},
        timeout=REQUEST_TIMEOUT_SECONDS,
    )
    try:
        payload = resp.json()
    except ValueError:
        payload = {"_unparseable_body": resp.text[:2000]}
    headers = dict(resp.headers)
    _archive(endpoint, params, resp.status_code, payload, headers)
    _record_outcome(resp.status_code)

    if resp.status_code == 404:
        # RentCast answers "no such property" with a 404, which is a
        # legitimate, informative answer -- not an error to raise on.
        # It is also FREE (only a 200 is billable, per their billing
        # docs), so an address they have never heard of costs nothing
        # but still tells the spike something real. Archived either way.
        return resp.status_code, [], headers
    if resp.status_code == 401:
        raise RentCastError(
            f"RentCast rejected the API key (401). Check {API_KEY_ENV} -- and check "
            f"that the key has not been restricted to a different IP or endpoint set "
            f"in their dashboard. Counted as an attempt but not as billable: a non-200 "
            f"is not billed."
        )
    if resp.status_code == 429:
        raise RentCastError(
            "RentCast returned 429 (rate/quota limit). Stop here and check your "
            "usage on their dashboard before running anything else -- the local "
            "ledger evidently disagrees with their count."
        )
    if resp.status_code >= 400:
        raise RentCastError(f"RentCast {endpoint} returned HTTP {resp.status_code}: {str(payload)[:500]}")
    return resp.status_code, payload, headers


def _paged_get(endpoint: str, params: dict, budget: Budget, page_size: int = MAX_PAGE_SIZE,
               use_archive: bool = True) -> list[dict]:
    """
    Rule 1: paginated from day one. Pages on `offset` until a short page
    proves there is nothing left -- the same termination signal
    md_open_data._soql_get_all and pocketbase_store.list_all_records
    use, because this is the third layer of this system to need it.

    Stops cleanly (returning what it has) if the budget runs out
    mid-collection rather than raising: a partial zip is a useful,
    resumable result, and the caller can see it is partial from the
    record count against the budget.
    """
    page_size = min(int(page_size), MAX_PAGE_SIZE)
    index = archived_pages(endpoint) if use_archive else {}
    records: list[dict] = []
    offset = 0
    reused = 0
    while True:
        page_params = {**params, "limit": page_size, "offset": offset}
        cached = index.get(_param_key(page_params)) if use_archive else None
        if cached is not None:
            payload = cached
            reused += 1
        else:
            if budget.remaining <= 0:
                # Out of budget with pages still to go. Returning what we
                # have (rather than raising) keeps this resumable: the
                # pages already fetched are archived, so the next run
                # picks up here for free and only pays for the rest.
                print(f"  budget exhausted at offset {offset}; {len(records)} record(s) so far. "
                      f"Re-run with more budget to continue -- pages already fetched will be "
                      f"reused from the archive at no cost.")
                break
            _, payload, _headers = _get(endpoint, page_params, budget)
        page = payload if isinstance(payload, list) else ([payload] if isinstance(payload, dict) else [])
        records.extend(r for r in page if isinstance(r, dict))
        if len(page) < page_size:
            break
        offset += page_size
    if reused:
        print(f"  reused {reused} page(s) from the local archive (cost: 0 requests).")
    return records


# --------------------------------------------------------------------
# Endpoints
# --------------------------------------------------------------------

def property_records_by_address(address: str, budget: Budget, use_archive: bool = True) -> list[dict]:
    """
    Property records for ONE specific address -- the spike's unit of
    work. One request, one address, so a 10-call budget means exactly
    10 addresses examined.

    Re-asking for an address already on disk costs nothing unless
    use_archive=False is passed deliberately.
    """
    params = {"address": address}
    if use_archive:
        cached = archived_pages("properties").get(_param_key(params))
        if cached is not None:
            return [r for r in (cached if isinstance(cached, list) else [cached]) if isinstance(r, dict)]
    _, payload, _headers = _get("properties", params, budget)
    if isinstance(payload, list):
        return [r for r in payload if isinstance(r, dict)]
    return [payload] if isinstance(payload, dict) else []


# RentCast's own property-type vocabulary (their docs, confirmed against
# live 20785 records 2026-09-02). Not the same vocabulary as the county's
# land-use codes, which is why rentcast_property_type is a separate
# Pocketbase column rather than an overwrite of property_type.
PROPERTY_TYPES = (
    "Single Family", "Condo", "Townhouse", "Manufactured",
    "Multi-Family", "Apartment", "Land",
)

# What this project is actually shopping for. Confirmed worth filtering
# on 2026-09-02: a census of zip 20785 returned 20,210 total records but
# only 9,979 Single Family/Townhouse ones -- RentCast counts individual
# APARTMENT UNITS where SDAT has one parcel for the whole building, so
# more than half of an unfiltered zip pull would be records that can
# never match an Address Record, paid for by the page.
HOUSE_TYPES = ("Single Family", "Townhouse")


def _search_params(
    zip_code: str,
    property_types: Optional[Iterable[str]] = None,
    only_with_bedrooms: bool = False,
    extra: Optional[dict] = None,
) -> dict:
    """
    Builds a /v1/properties search query.

    Syntax per RentCast's search-queries docs: multiple values are
    pipe-separated (`propertyType=Condo|Townhouse`), numeric ranges are
    colon-separated with `*` for an open end (`bedrooms=1:*`).

    `only_with_bedrooms` is the quota lever, and it works because a
    filtered search excludes records missing that field -- confirmed
    empirically 2026-09-02, not from the docs, which say nothing about
    null handling: an unfiltered count of zip 20785 returned 20,210 and
    the same query with `bedrooms=1:*` returned 5,721. Since bedroom
    coverage in this county runs about 40%, filtering means every record
    you pay to paginate past actually carries the field, instead of six
    in ten pages being blanks bought at full price.
    """
    params: dict = {"zipCode": zip_code}
    if property_types:
        params["propertyType"] = "|".join(property_types)
    if only_with_bedrooms:
        params["bedrooms"] = "1:*"
    if extra:
        params.update(extra)
    return params


def count_matching(
    zip_code: str,
    budget: Budget,
    property_types: Optional[Iterable[str]] = None,
    only_with_bedrooms: bool = False,
) -> Optional[int]:
    """
    How many records match, WITHOUT paying for the records themselves.

    `includeTotalCount=true` returns the match count in the
    `X-Total-Count` response header, so `limit=1` buys the number for
    one request. Two of these bracket a coverage question exactly --
    total, then total-with-the-field -- which is how a 10-address sample
    that said "maybe 40%" became a 9,979-record certainty for two
    requests instead of forty.

    Their docs warn includeTotalCount "may significantly increase API
    response times", so this is for deliberate census calls, never for
    the pagination loop.

    Returns None if the header is missing rather than guessing a number
    -- the request is spent either way, and a silently wrong denominator
    is worse than an obvious gap.
    """
    params = _search_params(zip_code, property_types, only_with_bedrooms,
                            extra={"limit": 1, "includeTotalCount": "true"})
    _, _payload, headers = _get("properties", params, budget)
    lowered = {k.lower(): v for k, v in (headers or {}).items()}
    raw = lowered.get("x-total-count")
    try:
        return int(raw)
    except (TypeError, ValueError):
        return None


def property_records_by_zip(
    zip_code: str,
    budget: Budget,
    page_size: int = MAX_PAGE_SIZE,
    property_types: Optional[Iterable[str]] = None,
    only_with_bedrooms: bool = False,
    use_archive: bool = True,
) -> list[dict]:
    """
    Every property record RentCast has in a zip code, optionally
    narrowed. This is the cheap path for bulk enrichment -- one billed
    request per 500 records rather than per address -- but narrow it
    before running it: see _search_params for why an unfiltered zip pull
    spends more than half its requests on apartment units and
    blank-bedroom records that cannot help this inventory.
    """
    params = _search_params(zip_code, property_types, only_with_bedrooms)
    return _paged_get("properties", params, budget, page_size, use_archive=use_archive)


def sale_listings_by_zip(
    zip_code: str, budget: Budget, status: str = "Active", page_size: int = MAX_PAGE_SIZE,
    use_archive: bool = False,
) -> list[dict]:
    """
    Tier 2 (see docs/data-sourcing-strategy.md): every active sale
    listing in a zip, in one request rather than one request per address.

    use_archive defaults to FALSE here, unlike property records (2026-09-23):
    reusing an archived page is right for facts that barely change, and
    wrong for "what is for sale this week" -- a second sync in the same
    billing period would silently replay the first one's listings.
    """
    return _paged_get("listings/sale", {"zipCode": zip_code, "status": status}, budget, page_size,
                      use_archive=use_archive)


# --------------------------------------------------------------------
# Address matching
# --------------------------------------------------------------------

_ADDRESS_SUFFIXES = {
    "STREET": "ST", "AVENUE": "AVE", "ROAD": "RD", "DRIVE": "DR",
    "LANE": "LN", "COURT": "CT", "BOULEVARD": "BLVD", "PLACE": "PL",
    "CIRCLE": "CIR", "TERRACE": "TER", "PARKWAY": "PKWY", "SQUARE": "SQ",
    "TRAIL": "TRL", "HIGHWAY": "HWY", "HEIGHTS": "HTS",
    "NORTH": "N", "SOUTH": "S", "EAST": "E", "WEST": "W",
}
_PUNCT_RE = re.compile(r"[^A-Z0-9 ]+")
_WS_RE = re.compile(r"\s+")


def normalize_address(address: Optional[str]) -> str:
    """
    '123 Main Street, Cheverly, MD 20785' -> '123 MAIN ST'.

    Match key for joining RentCast records to Address Records. Drops
    everything after the first comma on purpose: this project has
    already confirmed that ONE street shows up under three different
    place names across three different fields of the county data alone
    (Cheverly / Landover / Hyattsville -- see CONTEXT.md's place-name
    mismatches), so any matcher that trusts a city name is a matcher
    that will silently miss. The house number plus normalized street is
    the part every source agrees on.
    """
    if not address:
        return ""
    head = address.split(",")[0]
    head = _PUNCT_RE.sub(" ", head.upper())
    tokens = [_ADDRESS_SUFFIXES.get(t, t) for t in _WS_RE.sub(" ", head).strip().split()]
    return " ".join(tokens)


def index_by_address(records: Iterable[dict]) -> dict[str, dict]:
    """RentCast records keyed by normalized address, preferring
    `formattedAddress` and falling back to `addressLine1`."""
    index: dict[str, dict] = {}
    for record in records:
        for key_field in ("formattedAddress", "addressLine1"):
            key = normalize_address(record.get(key_field))
            if key:
                index.setdefault(key, record)
    return index


# --------------------------------------------------------------------
# Mapping into the Field Catalog
# --------------------------------------------------------------------

def _nested(record: dict, *path, default=None):
    node: Any = record
    for key in path:
        if not isinstance(node, dict):
            return default
        node = node.get(key)
    return node if node is not None else default


def _latest_year_value(section: Any, *value_keys) -> Optional[float]:
    """
    RentCast returns taxAssessments/propertyTaxes as a dict keyed by
    year ({"2024": {...}}), newest not guaranteed last. Picks the
    highest year present and pulls the first of `value_keys` that has a
    number. Tolerates a list instead of a dict, because an API shape
    confirmed today is not an API shape guaranteed forever -- and the
    raw archive is the real safety net if this ever guesses wrong.
    """
    entries: list[dict] = []
    if isinstance(section, dict):
        entries = [v for v in section.values() if isinstance(v, dict)]
    elif isinstance(section, list):
        entries = [v for v in section if isinstance(v, dict)]
    if not entries:
        return None
    def _year(entry: dict) -> int:
        try:
            return int(entry.get("year") or 0)
        except (TypeError, ValueError):
            return 0
    newest = max(entries, key=_year)
    for key in value_keys:
        value = newest.get(key)
        if isinstance(value, (int, float)):
            return float(value)
    return None


# Only these are promoted into dedicated Pocketbase fields. Everything
# else RentCast returns still survives verbatim in `rentcast_raw` and in
# the JSONL archive -- see rule 3 in the module docstring, and
# docs/pocketbase-schema.md for the field definitions.
FIELD_MAP = {
    "beds": ("bedrooms",),
    "baths": ("bathrooms",),
}


def to_enrichment_fields(record: dict, *, include_raw: bool = True) -> dict:
    """
    RentCast record -> the subset of Address Record fields this project
    is willing to write, plus provenance.

    Conservative on purpose, in two directions:

    * A field that comes back missing or null is OMITTED from the
      returned dict, never written as 0/False/"". Pocketbase's habit of
      storing an omitted field as 0/false/blank rather than null has
      burned this project three separate times (building_style,
      has_basement, lat/lon -- see CONTEXT.md's Confirmed data quirks),
      and "RentCast says this house has 0 bedrooms" would be a fourth,
      worse version of the same lie: indistinguishable from a real
      answer. If RentCast does not know, this record does not claim it.
    * County-sourced values (sqft, year built, assessed value, sale
      history, lat/lon) are NOT overwritten here even though RentCast
      also returns them. Maryland's assessment data is the source of
      record for those (Tier 0, ADR 0005); RentCast's copy of them stays
      in `rentcast_raw` where a future conflict check can find it.
    """
    fields: dict[str, Any] = {}

    for target, source_path in FIELD_MAP.items():
        value = _nested(record, *source_path)
        if isinstance(value, (int, float)):
            fields[target] = value

    if "beds" in fields:
        fields["beds_source"] = "rentcast"
    if "baths" in fields:
        fields["baths_source"] = "rentcast"

    property_type = record.get("propertyType")
    if isinstance(property_type, str) and property_type.strip():
        fields["rentcast_property_type"] = property_type.strip()

    garage_spaces = _nested(record, "features", "garageSpaces")
    if isinstance(garage_spaces, (int, float)):
        # Not idle trivia for this project: "somewhere to put a table
        # saw" is one of the Field Catalog's manual-only questions
        # (workshop_shed_notes), and garage count is the only structured
        # proxy any source offers for it.
        fields["garage_spaces"] = garage_spaces

    hoa_fee = _nested(record, "hoa", "fee")
    if isinstance(hoa_fee, (int, float)) and hoa_fee > 0:
        fields["hoa_fee_monthly"] = hoa_fee
        fields["hoa_fee_source"] = "rentcast"

    annual_tax = _latest_year_value(record.get("propertyTaxes"), "total", "amount")
    if annual_tax:
        fields["estimated_property_tax_monthly"] = round(annual_tax / 12, 2)
        fields["property_tax_source"] = "rentcast"

    rentcast_id = record.get("id")
    if isinstance(rentcast_id, str) and rentcast_id:
        fields["rentcast_id"] = rentcast_id

    if include_raw:
        # The whole point of rule 3: whatever RentCast sent, the Address
        # Record keeps -- features, owner, tax history, sale history,
        # fields that do not exist yet the next time they change the API.
        fields["rentcast_raw"] = record

    fields["enriched_at"] = _now_iso()
    return fields


def field_coverage(records: Iterable[dict]) -> dict[str, dict]:
    """
    Census of which keys actually came back populated across a sample --
    the spike's real output. Reports every key RentCast sent, not just
    the ones this code knows how to map, because "what else is in here
    that is worth having" is half the question the spike is asking.

    Nested dicts are flattened one level (features.garageSpaces), which
    is where RentCast puts most of the interesting structure.
    """
    counts: dict[str, int] = {}
    populated: dict[str, int] = {}
    examples: dict[str, Any] = {}
    total = 0

    def _visit(prefix: str, node: dict) -> None:
        for key, value in node.items():
            name = f"{prefix}{key}"
            counts[name] = counts.get(name, 0) + 1
            has_value = value not in (None, "", [], {})
            if has_value:
                populated[name] = populated.get(name, 0) + 1
                examples.setdefault(name, value if not isinstance(value, (dict, list)) else f"<{type(value).__name__}>")
            if isinstance(value, dict) and prefix == "":
                _visit(f"{key}.", value)

    for record in records:
        if not isinstance(record, dict):
            continue
        total += 1
        _visit("", record)

    return {
        name: {
            "present_in": counts[name],
            "populated_in": populated.get(name, 0),
            "of": total,
            "example": examples.get(name),
        }
        for name in sorted(counts)
    }
