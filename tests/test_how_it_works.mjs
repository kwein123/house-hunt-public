/*
 * The "How it works" renderer's pure functions (how_it_works/renderer.js,
 * 2026-12-02): which boxes stand for an edge's ends, where a connection to
 * something out of view ends up, layout, and the URL state.
 *
 *     node tests/test_how_it_works.mjs
 */
import { createRequire } from "node:module";
import assert from "node:assert";

const require = createRequire(import.meta.url);
const H = require("../how_it_works/renderer.js");

// system
// ├── a (grid 2x1)
// │   ├── a1 (grid 1x1) ── a1x
// │   └── a2
// └── b
//     └── b1
const tree = {
  id: "system", grid: [2, 1], children: [
    { id: "a", at: [1, 1, 1, 1], grid: [2, 1], children: [
      { id: "a1", at: [1, 1, 1, 1], grid: [1, 1], children: [{ id: "a1x", at: [1, 1, 1, 1] }] },
      { id: "a2", at: [2, 1, 1, 1] }] },
    { id: "b", at: [2, 1, 1, 1], grid: [1, 1], children: [{ id: "b1", at: [1, 1, 1, 1] }] },
  ],
};
const idx = H.indexModel(tree);

assert.deepStrictEqual(H.ancestors(idx, "a1x"), ["a1x", "a1", "a", "system"]);
assert.strictEqual(H.lowestCommonAncestor(idx, "a1x", "a2"), "a");
assert.strictEqual(H.lowestCommonAncestor(idx, "a1x", "b1"), "system");

// Deepest visible box stands in for a hidden node.
assert.strictEqual(H.representative(idx, "a1x", new Set(["a", "b"])), "a");
assert.strictEqual(H.representative(idx, "a1x", new Set(["a1", "a2"])), "a1");
assert.strictEqual(H.representative(idx, "b1", new Set(["a1", "a2"])), null);

// Top level: an edge between deep nodes is drawn between their top boxes.
const edges = [
  { from: "a1x", to: "b1", type: "write", label: "rows" },
  { from: "a2", to: "b1", type: "read" },
  { from: "a1x", to: "a2", type: "run" },
];
let R = H.routeEdges(idx, edges, new Set(["a", "b"]), ["system"]);
assert.deepStrictEqual(R.lines.map((l) => `${l.from}>${l.to}:${l.type}`).sort(), ["a>b:read", "a>b:write"]);
assert.strictEqual(R.stubs.length, 0);
assert.deepStrictEqual(R.lines.find((l) => l.type === "write").labels, ["rows"]);
// Each line keeps the model edges it stands for (for its hover/click notes).
assert.deepStrictEqual(R.lines.find((l) => l.type === "write").edges, [edges[0]]);

// Zoomed into "a": the edges to b become one stub on the right listing both kinds.
R = H.routeEdges(idx, edges, new Set(["a1", "a2"]), ["a"]);
assert.deepStrictEqual(R.lines.map((l) => `${l.from}>${l.to}`), ["a1>a2"]);
assert.strictEqual(R.stubs.length, 1);
const s = R.stubs[0];
assert.strictEqual(s.side, "right");
assert.strictEqual(s.anchor, "b");
assert.strictEqual(s.target, "b1");
assert.deepStrictEqual(s.types.sort(), ["read", "write"]);
assert.deepStrictEqual(s.links.map((l) => l.inside).sort(), ["a1", "a2"]);
assert.deepStrictEqual(s.links.find((l) => l.inside === "a2").edges, [edges[1]]);

// Zoomed into "b": incoming, so on the left, named after the outside top box.
R = H.routeEdges(idx, edges, new Set(["b1"]), ["b"]);
assert.strictEqual(R.stubs.length, 1);
assert.strictEqual(R.stubs[0].side, "left");
assert.strictEqual(R.stubs[0].anchor, "a");
assert.strictEqual(R.stubs[0].target, "a");          // two different sources inside a: jump to a itself

// An open box and its own child are never joined by a line.
R = H.routeEdges(idx, [{ from: "a", to: "a1x", type: "run" }], new Set(["a", "a1", "a2", "b"]), ["system"]);
assert.strictEqual(R.lines.length, 0);

// Layout: designed coordinates on a wide stage, a 2-column flow on a narrow one.
let L = H.layout(tree.children[0], new Set(), false);
assert.deepStrictEqual([L.cols, L.rows], [2, 1]);
assert.deepStrictEqual(L.cells.map((c) => [c.id, c.col, c.row]), [["a1", 1, 1], ["a2", 2, 1]]);
const wide = { id: "w", grid: [4, 2], children: ["p", "q", "r", "s", "t"].map((id, i) => ({ id, at: [(i % 4) + 1, Math.floor(i / 4) + 1, 1, 1] })) };
L = H.layout(wide, new Set(), true);
assert.strictEqual(L.cols, 2);
assert.strictEqual(L.rows, 3);
// An open child gets bigger tracks than its closed neighbours.
L = H.layout(tree.children[0], new Set(["a1"]), false);
assert.ok(L.colW[0] > L.colW[1]);
assert.strictEqual(H.openDepth(tree.children[0], new Set(["a", "a1"])), 2);

// URL state round-trips.
const st = { view: "zoom", focus: "a", sel: "a1", open: [], compare: ["a", "b"] };
assert.deepStrictEqual(H.parseState(H.stateHash(st)), st);
const ex = { view: "expand", focus: null, sel: "b1", open: ["a", "b"], compare: [] };
assert.deepStrictEqual(H.parseState(H.stateHash(ex)), ex);
assert.strictEqual(H.parseState("#garbage").view, "zoom");

// Detail text is escaped before the two bits of markup are applied.
assert.strictEqual(H.richText("<b>x</b> `y` **z**"), "&lt;b&gt;x&lt;/b&gt; <code>y</code> <strong>z</strong>");

// Search ranks name matches above text matches.
const named = { id: "r", label: "Root", children: [
  { id: "f1", label: "beds_est", summary: "estimate" },
  { id: "f2", label: "Other", summary: "mentions beds_est in passing" }] };
assert.deepStrictEqual(H.searchModel(H.indexModel(named), "beds_est"), ["f1", "f2"]);
assert.deepStrictEqual(H.searchModel(H.indexModel(named), "b"), []);   // too short

// Line routing: with nothing in the way, the direct curve wins.
const p1 = { x: 100, y: 100 }, p2 = { x: 500, y: 100 };
let route = H.routePath(p1, "right", p2, "left", [], []);
assert.strictEqual(route.segs.length, 1);
assert.strictEqual(route.hits, 0);
assert.ok(route.d.startsWith("M100.0,100.0 C"));
// A block of text across the direct path: the chosen route goes around it,
// through the gutter beside the box the text sits in.
const textBlock = { x: 260, y: 60, w: 80, h: 80 };
const boxAround = { x: 250, y: 40, w: 100, h: 200 };
assert.ok(H.textHits(H.samplePath([[p1, { x: 250, y: 100 }, { x: 350, y: 100 }, p2]]), [textBlock], [p1, p2]) > 0);
route = H.routePath(p1, "right", p2, "left", [textBlock], [boxAround]);
assert.strictEqual(route.hits, 0);
assert.strictEqual(H.textHits(route.pts, [textBlock], [p1, p2]), 0);
assert.strictEqual(route.segs.length, 2);

// Exit order along a side follows direction, so neighbouring lines don't cross:
// on a top side, a line heading up-and-right leaves right of one heading straight up.
const top = { x: 100, y: 500 };
assert.ok(H.exitKey("top", top, { x: 400, y: 450 }) > H.exitKey("top", top, { x: 150, y: 100 }));
// on a right side, a line turning down leaves below one going straight across.
const right = { x: 300, y: 200 };
assert.ok(H.exitKey("right", right, { x: 360, y: 500 }) > H.exitKey("right", right, { x: 700, y: 205 }));

// Crossing count: an X crosses once; parallel lines don't.
const seg = (x1, y1, x2, y2) => [{ x: x1, y: y1 }, { x: x2, y: y2 }];
assert.strictEqual(H.crossings(seg(0, 0, 10, 10), seg(0, 10, 10, 0)), 1);
assert.strictEqual(H.crossings(seg(0, 0, 10, 0), seg(0, 5, 10, 5)), 0);

// 2026-12-04: a waypoint behind the side a line leaves from is never tried,
// and a path that doubles back over its own end box is counted.
assert.ok(H.inFront({ x: 140, y: 0 }, { x: 100, y: 0 }, "right"));
assert.ok(!H.inFront({ x: 60, y: 0 }, { x: 100, y: 0 }, "right"));
const srcBox = { x: 0, y: 0, w: 100, h: 200 };
const loopBack = H.samplePath([[{ x: 100, y: 50 }, { x: 160, y: 50 }, { x: -40, y: 180 }, { x: 300, y: 150 }]]);
assert.ok(H.backtracks(loopBack, [srcBox], [{ x: 100, y: 50 }, { x: 300, y: 150 }]) > 0);
const outward = H.samplePath(H.directSegs({ x: 100, y: 50 }, "right", { x: 300, y: 150 }, "left", 0.42));
assert.strictEqual(H.backtracks(outward, [srcBox], [{ x: 100, y: 50 }, { x: 300, y: 150 }]), 0);

// Lanes: two nearly vertical lines in one narrow gap get separate tracks,
// each running at its own distance across the gap.
const jogA = { pa: { x: 400, y: 600 }, sa: "right", pb: { x: 440, y: 80 }, sb: "left" };
const jogB = { pa: { x: 400, y: 622 }, sa: "right", pb: { x: 440, y: 102 }, sb: "left" };
const flat = { pa: { x: 400, y: 300 }, sa: "right", pb: { x: 600, y: 320 }, sb: "left" };
assert.ok(H.jogInfo(jogA));
assert.strictEqual(H.jogInfo(flat), null);
const lanes = H.assignLanes([jogA, jogB, flat]);
assert.strictEqual(lanes.size, 2);
assert.ok(!lanes.has(2));
const [LA, LB] = [lanes.get(0).L, lanes.get(1).L];
assert.ok(Math.abs(LA - LB) >= 12, `lanes ${LA} and ${LB} are too close`);
for (const L of [LA, LB]) assert.ok(L > 400 && L < 440);
const laneA = H.samplePath(H.laneSegs(jogA.pa, jogA.pb, "x", LA)), laneB = H.samplePath(H.laneSegs(jogB.pa, jogB.pb, "x", LB));
assert.strictEqual(H.crossings(laneA, laneB), 0);
const midA = laneA[Math.floor(laneA.length / 2)];
assert.ok(Math.abs(midA.x - LA) < 1);

// Labels (2026-12-04): short, beside their own line near the chosen end, never overlapping.
assert.strictEqual(H.labelText(["a", "b"]), "a · b");
assert.strictEqual(H.labelText(["a", "b", "c", "d", "a"]), "a · b +2 more");
const vline = H.samplePath([[{ x: 100, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 200 }, { x: 100, y: 300 }]]);
const sz = { w: 80, h: 20 };
const r1 = H.labelSpot(vline, sz, [], null);
assert.ok(r1.x > 100 && r1.y < 60, "beside the line, near its start");
const r2 = H.labelSpot(vline, sz, [r1], null);
assert.ok(!H.rectsOverlap(r1, r2), "a second label slides along until clear");
const vline2 = vline.map((p) => ({ x: p.x + 15, y: p.y }));
const r3 = H.labelSpot(vline2, sz, [r1, r2], null);
assert.ok(r3 && !H.rectsOverlap(r3, r1) && !H.rectsOverlap(r3, r2));
const hline = H.samplePath([[{ x: 0, y: 50 }, { x: 100, y: 50 }, { x: 200, y: 50 }, { x: 300, y: 50 }]]);
const r4 = H.labelSpot(hline, sz, [], null);
assert.ok(r4.y + r4.h <= 50, "above a flat line");

console.log("how-it-works renderer: all checks passed");
