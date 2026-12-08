"""
Show the local RentCast request ledger, or set one billing period's count
to what RentCast's own dashboard says (2026-12-01).

The ledger (data/rentcast/request-ledger.json) is what stops a run before
request 51 is billed. It keys each request by billing period; RentCast's
dashboard is the authority. When they disagree -- e.g. the ledger rolled to
a new period at midnight UTC while RentCast's period still had hours to
run -- set it from the dashboard rather than editing the file by hand:

    uv run --with-requirements requirements.txt scripts/rentcast_ledger.py
    uv run --with-requirements requirements.txt scripts/rentcast_ledger.py set --period 2026-11-02 --billable 19
    uv run --with-requirements requirements.txt scripts/rentcast_ledger.py set --period 2026-12-02 --billable 0

Every change is recorded in the ledger's "adjustments" list (when, from,
to), so the history stays visible.
"""
from __future__ import annotations

import argparse
import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
from sources import rentcast  # noqa: E402


def show() -> None:
    led = rentcast.load_ledger()
    print(f"Ledger: {rentcast.ledger_path()}")
    print(f"Current period (by this machine's clock): {rentcast.billing_period_start()}  "
          f"anchor day {rentcast.billing_anchor_day()}, reset hour {rentcast.billing_reset_hour_utc()}:00 UTC")
    for period, e in sorted((led.get("by_period") or {}).items()):
        print(f"  {period}: {e.get('billable', 0)} billable, {e.get('attempts', 0)} attempts")
    print(f"Free requests left this period: {rentcast.remaining_free_quota()}")
    for a in (led.get("adjustments") or [])[-5:]:
        print(f"  adjusted {a['period']} at {a['at']}: billable {a['from']} -> {a['to']}")


def set_period(period: str, billable: int) -> None:
    date.fromisoformat(period)                                   # must be a real date
    if not 0 <= billable <= 1000:
        raise SystemExit("--billable must be between 0 and 1000")

    def mutate(ledger, _entry):
        periods = ledger.setdefault("by_period", {})
        e = periods.setdefault(period, {"attempts": 0, "billable": 0})
        before = int(e.get("billable", 0))
        e["billable"] = billable
        e["attempts"] = max(int(e.get("attempts", 0)), billable)
        ledger["total_billable"] = int(ledger.get("total_billable", 0)) + (billable - before)
        ledger.setdefault("adjustments", []).append(
            {"at": rentcast._now_iso(), "period": period, "from": before, "to": billable,
             "why": "set from RentCast dashboard"})
    rentcast._write_ledger(mutate)
    print(f"Set {period} to {billable} billable.")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd")
    s = sub.add_parser("set", help="Set one period's billable count from RentCast's dashboard.")
    s.add_argument("--period", required=True, help="Period start date, YYYY-MM-DD (the anchor day).")
    s.add_argument("--billable", required=True, type=int)
    a = p.parse_args()
    if a.cmd == "set":
        set_period(a.period, a.billable)
    show()


if __name__ == "__main__":
    main()
