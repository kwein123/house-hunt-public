"""
Listing Check (see CONTEXT.md and ADR 0001): find out whether a specific,
already-known address is currently for sale.

MVP REALITY CHECK: Zillow (and to a lesser extent Redfin/Realtor.com) run
active bot-detection (PerimeterX-style fingerprinting, CAPTCHAs) that a
plain `requests.get()` will very likely be blocked by even for a single,
infrequent, honestly-identified request -- this isn't a volume problem,
it's that these sites specifically try to distinguish "a real browser"
from "a script" on every request. Pretending an automated scrape
reliably works here would be worse than not building it: a silently
wrong "not for sale" is more dangerous than an honest "go check
yourself" when you're deciding whether to make an offer.

So for the MVP, this tool does NOT attempt to scrape a listing page. It
constructs a search URL for a human to click, and returns
listing_status="unknown" until a human (or a future, more capable
implementation -- see the docstring at the bottom) confirms otherwise.
This keeps the Field Catalog honest instead of confidently wrong.
"""
from __future__ import annotations

from dataclasses import dataclass
from urllib.parse import quote_plus


@dataclass
class ListingCheckResult:
    listing_status: str  # always "unknown" in this MVP implementation
    listing_url: str
    note: str


def check_listing_status(full_address: str) -> ListingCheckResult:
    """
    Agent Tool. Returns a human-clickable search link, not a confirmed
    status -- see module docstring for why. The Agent should write
    listing_status="unknown" (or whatever a human later corrects it to)
    rather than guessing.
    """
    query = quote_plus(full_address)
    url = f"https://www.zillow.com/homes/{query}_rb/"
    return ListingCheckResult(
        listing_status="unknown",
        listing_url=url,
        note=(
            "Automated listing-status checking isn't implemented (Zillow/Redfin "
            "bot-detection makes it unreliable for an MVP) -- this is a search "
            "link for a human to click, not a confirmed result."
        ),
    )


# Future upgrade path, if this is ever worth the added complexity: a
# real browser automation tool (e.g. Playwright) driven carefully enough
# to look like an actual human visit, rate-limited to one address at a
# time with real delays -- still not a guarantee against blocking, and
# still scoped to single known addresses, never search-result crawling
# (see ADR 0001). Worth revisiting only if manual link-clicking turns
# out to be the real bottleneck once the rest of the pipeline works.
