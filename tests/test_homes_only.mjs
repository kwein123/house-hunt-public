/*
 * BargainEngine.isHome / passesFilters (2026-12-01): non-residential
 * parcels are left out by default, judged by building style, not tax class.
 *
 *     node tests/test_homes_only.mjs
 */
import { readFileSync } from "node:fs";
import assert from "node:assert";
import vm from "node:vm";

const ctx = { window: {}, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, console };
vm.runInNewContext(readFileSync("dashboard/bargain-engine.js", "utf8"), ctx);
const BE = ctx.window.BargainEngine;
const home = (property_type, building_style) => BE.isHome({ property_type, building_style });

assert.ok(home("Residential (R)", "STRY 2 Story With Basement (0006)"));
assert.ok(home("Town House (TH)", "STRY TH End 2 Story With Basement (0021)"));
assert.ok(home("Residential Condominium (U)", "HOUSING Condominium (H010)"));
assert.ok(home("Exempt (E)", "STRY 1 Story With Basement (0002)"), "a house taxed as exempt is still a house");
assert.ok(home("Commercial/Residential (CR)", "1.5 Story With Basement (STRY 0004)"));
assert.ok(home("Residential (R)", "STRY Split Foyer (0013)"));
assert.ok(home("Residential (R)", ""), "no style: fall back to the residential types");
assert.ok(!home("Commercial (C)", ""));
assert.ok(!home("Industrial (I)", "WAREHOUSE Storage Warehouse (C406)"));
assert.ok(!home("Residential (R)", "COMMUNITY Church (C165)"), "a church filed as residential is not a home");
assert.ok(!home("Apartments (M)", "HOUSING Apartment (H100)"));

const f = {};
assert.ok(!BE.passesFilters({ property_type: "Industrial (I)", building_style: "WAREHOUSE Distribution Warehouse" }, f, null));
assert.ok(BE.passesFilters({ property_type: "Industrial (I)", building_style: "WAREHOUSE Distribution Warehouse" },
  { includeNonResidential: true }, null), "the checkbox brings them back");
// Private foreclosure view (2026-12-01)
const house = { property_type: "Residential (R)", building_style: "STRY 2 Story With Basement" };
const recent = { ...house, _foreclosures: [{ date: new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10) }] };
const old = { ...house, _foreclosures: [{ date: "2015-03-01" }] };
assert.ok(!BE.passesFilters({ ...house, _foreclosures: [] }, { foreclosureMonths: 0 }, null), "no filing: filtered out");
assert.ok(BE.passesFilters(old, { foreclosureMonths: 0 }, null), "any time");
assert.ok(BE.passesFilters(recent, { foreclosureMonths: 6 }, null));
assert.ok(!BE.passesFilters(old, { foreclosureMonths: 6 }, null));
assert.ok(BE.passesFilters(house, {}, null), "no foreclosure filter: unaffected");
assert.ok(!BE.passesFilters({ ...house, _foreclosures: null }, { foreclosureMonths: 0 }, null), "public site: no data");
assert.strictEqual(BE.foreclosureHtml({ _foreclosures: null }), "");
assert.ok(BE.foreclosureHtml(old).includes("Foreclosure filed 2015-03-01"));
// Cases: reports within 30 days are one case; newest first (2603 Valley Way, as published)
const vw = ["2026-03-31", "2026-03-24", "2024-03-07", "2018-03-14", "2020-03-17"].map((date) => ({ date }));
assert.strictEqual(BE.foreclosureSummary(vw), "2026-03-24 (re-reported 03-31); earlier cases 2024-03-07, 2020-03-17, 2018-03-14");
assert.strictEqual(BE.foreclosureCases(vw).length, 4);
assert.ok(BE.foreclosureHtml({ _foreclosures: vw }).includes("Foreclosure filed 2026-03-24 (3 earlier cases)"));
assert.strictEqual(BE.foreclosureSummary([{ date: "2026-07-16" }, { date: "2026-07-22" }]), "2026-07-16 (re-reported 07-22)");
assert.strictEqual(BE.rentcastValueText({}, 400000), "", "no estimate (public site): nothing shown");
assert.strictEqual(BE.rentcastValueText({ rentcast_value: 450000, rentcast_value_low: 400000, rentcast_value_high: 500000, rentcast_value_at: "2026-12-07" }, 482357),
  "RentCast estimates $450,000 (range $400,000–$500,000), as of 2026-12-07; ours is 7% higher.");
assert.ok(BE.rentcastValueText({ rentcast_value: 480000, rentcast_value_at: "2026-12-07" }, 482357).endsWith("ours agrees within 5%."));
console.log("homes-only + foreclosure filter + cases + RentCast value: all checks passed");
