"""
Shared pytest setup. Puts src/ on the import path so every test file can
just `from sources import md_open_data` etc., and gives a shared way to
load the captured API-response fixtures in tests/fixtures/.
"""
import json
import os
import sys
from pathlib import Path

# The older judge tests mock judge.judge and call runner.judge_item
# expecting the LLM path. Since 2026-09-23 the default is the deterministic
# rules judge (ADR 0008), which would bypass their mock. Pin those tests to
# the path they were written for; tests/test_news_rules.py exercises rules
# mode explicitly. Must run before runner is imported (it reads this once).
os.environ.setdefault("NEWS_JUDGE_MODE", "llm")
# Same reason for parcels: the md_open_data tests stub the old portal's
# HTTP calls; since 2026-09-23 the default source is Planning (md_planning).
os.environ.setdefault("MD_PARCEL_SOURCE", "portal")
# Never log in to the real PocketBase from a test: a developer shell has the
# admin pair from ~/.zshrc. Tests that need auth set fake values themselves.
os.environ.pop("POCKETBASE_ADMIN_EMAIL", None)
os.environ.pop("POCKETBASE_ADMIN_PASSWORD", None)

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"


def load_fixture(name: str) -> dict:
    with open(FIXTURES_DIR / name) as f:
        return json.load(f)
