/*
 * The comparability rule in dashboard/bargain-engine.js (2026-09-26, ADR
 * 0011 addendum): Cheverly's log is stored in full, but only types the
 * county published at that date count toward anything compared across
 * areas. Loads the real engine file into a sandbox -- no browser needed.
 *
 *     node tests/test_incident_comparability.mjs
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import assert from "node:assert";

const ctx = { window: {}, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
              document: { readyState: "loading", addEventListener() {} }, console };
vm.createContext(ctx);
vm.runInContext(readFileSync("dashboard/bargain-engine.js", "utf8"), ctx);
const BE = ctx.window.BargainEngine;
assert.ok(BE && BE.IncidentIndex, "could not load BargainEngine");

const T = (iso) => Date.parse(iso);
assert.equal(BE.isComparable("THEFT FROM AUTO", T("2026-01-01")), true);
assert.equal(BE.isComparable("FRAUD", T("2026-01-01")), false, "town-log-only type never counts");
assert.equal(BE.isComparable("VANDALISM", T("2022-05-01")), true, "county archive had vandalism");
assert.equal(BE.isComparable("VANDALISM", T("2024-05-01")), false, "current county feed has none");
assert.equal(BE.isComparable("ACCIDENT", T("2026-01-01")), false, "county-only type: shown, never counted");
assert.equal(BE.isComparable("ACCIDENT WITH IMPOUND", T("2020-01-01")), false);

const at = { lat: 38.92, lon: -76.92 };
const row = (type, date, source) => ({ ...at, incident_type: type, occurred_on: date, source_id: source });
const idx = new BE.IncidentIndex([
  row("THEFT", "2025-03-01", "cheverly_pd_newsletter"),
  row("FRAUD", "2025-03-01", "cheverly_pd_newsletter"),
  row("SUSPICIOUS PERSON / VEHICLE", "2025-03-02", "cheverly_pd_newsletter"),
  row("VANDALISM", "2025-03-03", "cheverly_pd_newsletter"),
  row("VANDALISM", "2021-03-03", "pgc_crime_archive"),
  row("THEFT", "2025-03-01", "pgc_crime"),
]);
assert.equal(idx.near(at.lat, at.lon, 100, null).length, 3, "counts: THEFT x2 + 2021 VANDALISM");
assert.equal(idx.near(at.lat, at.lon, 100, null, { all: true }).length, 6, "the list shows everything");

// Town-only labels get their own seriousness, not the generic ones they resemble.
assert.equal(BE.incidentSeverity("WEAPON CALL").score, 0.5);
assert.equal(BE.incidentSeverity("SUSPICIOUS PERSON / VEHICLE").tier, "Suspicious activity");
assert.equal(BE.incidentSeverity("ASSAULT, WEAPON").score, 0.9, "county weapon assault unchanged");
console.log("all comparability assertions passed");
