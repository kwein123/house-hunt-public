"""Billing-period override, reset hour, and setting a period from the dashboard (2026-12-01)."""
import importlib.util
from datetime import date
from pathlib import Path

from sources import rentcast

spec = importlib.util.spec_from_file_location(
    "rentcast_ledger", Path(__file__).resolve().parent.parent / "scripts" / "rentcast_ledger.py")
rl = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rl)


def test_explicit_period_wins(monkeypatch):
    monkeypatch.setenv("RENTCAST_LEDGER_PERIOD", "2026-11-02")
    assert rentcast.billing_period_start() == "2026-11-02"
    assert rentcast.billing_period_start(date(2026, 12, 5)) != "2026-11-02"   # explicit dates are unaffected


def test_reset_hour_keeps_the_old_period_until_then(monkeypatch):
    monkeypatch.delenv("RENTCAST_LEDGER_PERIOD", raising=False)
    monkeypatch.setenv("RENTCAST_BILLING_ANCHOR_DAY", "2")
    monkeypatch.setenv("RENTCAST_BILLING_RESET_HOUR_UTC", "14")
    import datetime as dt

    class Clock(dt.datetime):
        @classmethod
        def now(cls, tz=None):
            return dt.datetime(2026, 12, 2, 2, 0, tzinfo=dt.timezone.utc)   # 02:00 UTC on the anchor day
    monkeypatch.setattr(rentcast, "datetime", Clock)
    assert rentcast.billing_period_start() == "2026-11-02"
    monkeypatch.setenv("RENTCAST_BILLING_RESET_HOUR_UTC", "0")
    assert rentcast.billing_period_start() == "2026-12-02"


def test_set_period_from_dashboard(tmp_path, monkeypatch):
    monkeypatch.setattr(rentcast, "ledger_path", lambda: tmp_path / "ledger.json")
    monkeypatch.setenv("RENTCAST_LEDGER_PERIOD", "2026-11-02")
    rl.set_period("2026-12-02", 14)
    rl.set_period("2026-12-02", 0)
    rl.set_period("2026-11-02", 19)
    led = rentcast.load_ledger()
    assert led["by_period"]["2026-11-02"]["billable"] == 19
    assert led["by_period"]["2026-12-02"]["billable"] == 0
    assert [a["to"] for a in led["adjustments"]] == [14, 0, 19]
    assert rentcast.remaining_free_quota() == 31


def test_weekly_runs_left_in_period(monkeypatch):
    monkeypatch.delenv("RENTCAST_LEDGER_PERIOD", raising=False)
    monkeypatch.setenv("RENTCAST_BILLING_ANCHOR_DAY", "2")
    # Period 2026-12-02 .. 2027-01-01; Mondays after Dec 7: 14, 21, 28
    assert rentcast.weekly_runs_left(0, date(2026, 12, 7)) == 3
    assert rentcast.next_period_start(date(2026, 12, 7)) == date(2027, 1, 2)
    assert rentcast.weekly_runs_left(0, date(2026, 12, 31)) == 0


def test_keep_free_default_and_override(monkeypatch):
    monkeypatch.delenv("RENTCAST_KEEP_FREE", raising=False)
    assert rentcast.keep_free() == 10
    monkeypatch.setenv("RENTCAST_KEEP_FREE", "4")
    assert rentcast.keep_free() == 4
    monkeypatch.setenv("RENTCAST_KEEP_FREE", "-3")
    assert rentcast.keep_free() == 0
    monkeypatch.setenv("RENTCAST_KEEP_FREE", "lots")
    assert rentcast.keep_free() == 10
