/*
 * pb-static.js (the public site's stand-in for Pocketbase, 2026-12-01):
 * the filters, sorts and paging the dashboard pages actually send must give
 * the same answers Pocketbase would.
 *
 *     node tests/test_public_snapshot.mjs
 */
import { readFileSync } from "node:fs";
import assert from "node:assert";
import vm from "node:vm";

const rows = {
  fields: ["parcel_id", "full_address", "distance_mi", "street", "lat"],
  dicts: { street: ["CHEVERLY", "VALLEY"] },
  rows: [["1", "3401 CHEVERLY AVE", 0.5, 0, 38.9], ["2", "2410 VALLEY WAY", 2.5, 1, 38.95],
         ["3", "3510 CHEVERLY AVE", null, 0, 0], ["4", "O'HARA \"X\" CT", 1.0, 1, 38.92]],
};
const requested = [];
const ctx = {
  URLSearchParams, Response, JSON, console,
  fetch: async (url) => {
    requested.push(String(url));
    if (String(url) === "snapshot.json") return new Response(JSON.stringify({ rows: { realestate_addresses: 4 } }));
    return String(url).startsWith("data/realestate_addresses.json")
      ? new Response(JSON.stringify(rows)) : new Response("{}", { status: 404 });
  },
};
ctx.globalThis = ctx;
vm.runInNewContext(readFileSync("dashboard/pb-static.js", "utf8"), ctx);
const get = async (q) => (await ctx.fetch(`/api/collections/realestate_addresses/records?${q}`)).json();
const ids = (d) => d.items.map((r) => r.parcel_id);
const enc = encodeURIComponent;

let d = await get(`perPage=500&filter=${enc("distance_mi<=1")}&sort=full_address`);
// Pocketbase stores an unset number as 0, so "<= 1" includes the null one.
assert.deepStrictEqual(ids(d), ["1", "3", "4"]);
d = await get(`perPage=15&filter=${enc('full_address~"cheverly"')}&fields=parcel_id,full_address`);
assert.deepStrictEqual(ids(d), ["1", "3"]);
assert.deepStrictEqual(Object.keys(d.items[0]), ["parcel_id", "full_address"]);
d = await get(`perPage=500&filter=${enc('parcel_id="1"||parcel_id="2"')}`);
assert.deepStrictEqual(ids(d).sort(), ["1", "2"]);
d = await get(`perPage=500&filter=${enc('distance_mi<=3 && street="VALLEY"')}&sort=-distance_mi`);
assert.deepStrictEqual(ids(d), ["2", "4"], "dictionary-encoded street decodes; descending sort");
d = await get(`perPage=500&filter=${enc('full_address="O\'HARA \\"X\\" CT"')}`);
assert.deepStrictEqual(ids(d), ["4"], "escaped quotes");
d = await get(`perPage=500&filter=${enc("lat>=38.91 && (lat<=38.93 || lat>=38.95)")}`);
assert.deepStrictEqual(ids(d).sort(), ["2", "4"], "parentheses");
d = await get("perPage=2&page=2&sort=parcel_id");
assert.deepStrictEqual([d.totalItems, d.totalPages, ids(d)], [4, 2, ["3", "4"]], "paging");
const missing = await ctx.fetch("/api/collections/realestate_owners/records?perPage=1");
assert.strictEqual(missing.status, 404, "a collection not in the snapshot is not found");
assert.ok(!requested.some((u) => u.includes("realestate_owners")), "...and is never even requested");
console.log("pb-static: all checks passed");
