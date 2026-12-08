"""
Estimated bedroom counts from similar houses (2026-09-27, ADR 0013).

About 60% of houses have no bedroom count from any source we may use:
Maryland's assessment records have none, and RentCast has one for ~40%.
For those, estimate from the houses that DO have a confirmed count: the
most common bedroom count among the K most similar houses -- same property
type and bathroom count where known, then closest in size, stories,
basement, age and location.

Deliberately simple (nearest neighbours, no trained model): every estimate
can be explained in one line ("12 similar houses: 3 bd x8, 4 bd x3, 2 bd x1"),
and that line is stored with it. Estimates live in their own fields
(beds_est, beds_est_basis, beds_est_agreement) and never overwrite `beds`,
so no page can mistake one for a confirmed count.
"""
from __future__ import annotations

import math
import random
from collections import Counter
from dataclasses import dataclass
from typing import Optional

K = 12
MAX_NEIGHBOUR_M = 3000        # beyond this a "similar" house is a different market


@dataclass
class House:
    id: str
    beds: Optional[int]       # confirmed count, or None
    baths: Optional[float]
    sqft: Optional[float]
    floors: Optional[float]
    basement: Optional[bool]
    year: Optional[int]
    ptype: str
    lat: float
    lon: float


def _num(v) -> Optional[float]:
    return float(v) if isinstance(v, (int, float)) and v > 0 else None


def from_record(r: dict) -> Optional[House]:
    """None if the house has nothing to compare on (no location or no size)."""
    lat, lon, sqft = _num(r.get("lat")), r.get("lon"), _num(r.get("sqft"))
    if lat is None or not isinstance(lon, (int, float)) or sqft is None:
        return None
    year = r.get("year_built")
    try:
        year = int(str(year)[:4]) if year else None
    except ValueError:
        year = None
    beds = r.get("beds")
    return House(r["id"], int(beds) if _num(beds) else None, _num(r.get("baths")), sqft, _num(r.get("floors")),
                 r.get("has_basement") if r.get("building_style") else None, year,
                 (r.get("property_type") or "").strip().lower(), lat, float(lon))


def _meters(a: House, b: House) -> float:
    dy = (a.lat - b.lat) * 111_320
    dx = (a.lon - b.lon) * 111_320 * math.cos(math.radians(a.lat))
    return math.hypot(dx, dy)


def distance(a: House, b: House) -> float:
    """Dissimilarity. Size dominates; the rest break ties among similar sizes."""
    d = abs(math.log(a.sqft / b.sqft)) * 4.0                       # 25% bigger ~ 0.9
    if a.baths and b.baths:
        d += abs(a.baths - b.baths) * 1.5
    if a.floors and b.floors:
        d += abs(a.floors - b.floors) * 0.8
    if a.basement is not None and b.basement is not None and a.basement != b.basement:
        d += 0.5
    if a.year and b.year:
        d += min(abs(a.year - b.year), 60) / 30
    d += _meters(a, b) / 600                                       # tuned 2026-09-27: 67% exact vs 66%
    return d


class Estimator:
    def __init__(self, known: list[House]):
        self.known = [h for h in known if h.beds]
        self.by_type: dict[str, list[House]] = {}
        for h in self.known:
            self.by_type.setdefault(h.ptype, []).append(h)

    def estimate(self, h: House) -> Optional[tuple[int, float, str]]:
        """(beds, agreement 0-1, basis) or None if too few comparable houses."""
        pool = self.by_type.get(h.ptype) or self.known
        if h.baths:
            same_baths = [c for c in pool if c.baths == h.baths]
            if len(same_baths) >= K:
                pool = same_baths
        cands = [c for c in pool if c.id != h.id and abs(c.lat - h.lat) < 0.03 and abs(c.lon - h.lon) < 0.04
                 and _meters(c, h) <= MAX_NEIGHBOUR_M]
        if len(cands) < K // 2:
            return None
        nearest = sorted(cands, key=lambda c: distance(h, c))[:K]
        votes = Counter(c.beds for c in nearest)
        beds, n = max(votes.items(), key=lambda kv: (kv[1], -abs(kv[0] - 3)))   # ties -> nearer 3
        basis = f"{len(nearest)} similar houses: " + ", ".join(f"{b} bd x{c}" for b, c in votes.most_common())
        return beds, round(n / len(nearest), 2), basis


def evaluate(known: list[House], holdout: float = 0.2, seed: int = 13) -> dict:
    """Hide a share of the confirmed counts, estimate them from the rest."""
    rnd = random.Random(seed)
    known = [h for h in known if h.beds]
    test = set(id(h) for h in rnd.sample(known, int(len(known) * holdout)))
    est = Estimator([h for h in known if id(h) not in test])
    rows = []
    for h in known:
        if id(h) in test:
            got = est.estimate(h)
            if got:
                rows.append((h.beds, got[0], got[1]))
    n = len(rows)
    exact = sum(1 for t, p, _ in rows if t == p)
    within1 = sum(1 for t, p, _ in rows if abs(t - p) <= 1)
    by_agreement = {}
    for lo, hi, label in ((0.75, 1.01, "high (>=75% agree)"), (0.5, 0.75, "medium (50-74%)"), (0, 0.5, "low (<50%)")):
        sub = [(t, p) for t, p, a in rows if lo <= a < hi]
        if sub:
            by_agreement[label] = (len(sub), round(sum(1 for t, p in sub if t == p) / len(sub), 3))
    return {"tested": n, "exact": round(exact / n, 3) if n else None,
            "within_one": round(within1 / n, 3) if n else None, "by_agreement": by_agreement}
