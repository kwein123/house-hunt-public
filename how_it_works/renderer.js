/*
 * "How House Hunt works" explorer: the shared renderer (2026-12-02).
 *
 * how_it_works/build.py inlines this file, the page template and one filtered
 * content model into a single self-contained HTML page. The same code draws
 * the public and the internal page, and both navigation styles:
 *
 *   zoom   -- the stage shows one node's parts; click a part to zoom into it;
 *             a breadcrumb leads back up; shift-click puts up to three side by side.
 *   expand -- the stage shows the top level; click a part to open it in place
 *             (its neighbours shrink); any number can be open, at any depth.
 *
 * Connections are drawn between whichever boxes are visible: an edge between
 * two deep nodes is drawn between their nearest visible ancestors, and one
 * whose other end is out of view ends at a labelled stub on the stage edge.
 *
 * The pure functions at the top are exported for tests/test_how_it_works.mjs.
 */
"use strict";

/* ------------------------------------------------------------------ pure */

function indexModel(root) {
  const byId = new Map(), parent = new Map();
  (function walk(n, p) {
    byId.set(n.id, n);
    if (p) parent.set(n.id, p.id);
    for (const c of n.children || []) walk(c, n);
  })(root, null);
  return { byId, parent };
}

function ancestors(idx, id) {            // [id, parent, grandparent, ..., root]
  const out = [];
  for (let x = id; x !== undefined; x = idx.parent.get(x)) out.push(x);
  return out;
}

function lowestCommonAncestor(idx, a, b) {
  const up = new Set(ancestors(idx, a));
  for (const x of ancestors(idx, b)) if (up.has(x)) return x;
  return undefined;
}

/* The deepest visible box that stands for `id`: itself, or its nearest
   visible ancestor. */
function representative(idx, id, visible) {
  for (const x of ancestors(idx, id)) if (visible.has(x)) return x;
  return null;
}

/* The node to name, and jump to, for an edge end that is out of view: the
   child of the lowest common ancestor on the path to it. */
function outsideAnchor(idx, id, focus) {
  const lca = lowestCommonAncestor(idx, id, focus);
  const path = ancestors(idx, id);
  const i = path.indexOf(lca);
  return i > 0 ? path[i - 1] : id;
}

/* Edges to draw for the current set of visible boxes.
   -> { lines: [{from, to, type, labels}],
        stubs: [{side, anchor, target, types: [..], links: [{inside, type}], labels}] }
   One stub per outside place and side; it lists every kind of connection. */
function routeEdges(idx, edges, visible, focuses) {
  const lines = new Map(), stubs = new Map();
  for (const e of edges) {
    const a = representative(idx, e.from, visible), b = representative(idx, e.to, visible);
    if (a && b) {
      if (a === b) continue;
      if (ancestors(idx, a).includes(b) || ancestors(idx, b).includes(a)) continue;   // box inside an open box
      const k = `${a}>${b}>${e.type}`;
      const l = lines.get(k) || { from: a, to: b, type: e.type, labels: [], edges: [] };
      if (e.label && !l.labels.includes(e.label)) l.labels.push(e.label);
      l.edges.push(e);
      lines.set(k, l);
    } else if (a || b) {
      const insideId = a || b, outsideId = a ? e.to : e.from;
      const side = a ? "right" : "left";          // outgoing on the right, incoming on the left
      const focus = focuses.find((f) => ancestors(idx, insideId).includes(f)) || focuses[0];
      const anchor = outsideAnchor(idx, outsideId, focus);
      const k = `${side}>${anchor}`;
      const s = stubs.get(k) || { side, anchor, target: outsideId, types: [], links: [], labels: [] };
      if (!s.types.includes(e.type)) s.types.push(e.type);
      let link = s.links.find((l) => l.inside === insideId && l.type === e.type);
      if (!link) s.links.push(link = { inside: insideId, type: e.type, edges: [] });
      link.edges.push(e);
      if (s.target !== outsideId) s.target = anchor;      // several targets: jump to the anchor itself
      if (e.label && !s.labels.includes(e.label)) s.labels.push(e.label);
      stubs.set(k, s);
    }
  }
  return { lines: [...lines.values()], stubs: [...stubs.values()] };
}

/* Grid placement for a node's children: [{id, col, row, w, h}] plus track
   weights. Open children (expand mode) get wider/taller tracks. On a narrow
   stage the designed coordinates are dropped for a simple 2-column flow. */
function layout(node, open, narrow) {
  const kids = node.children || [];
  let cols, rows, cells;
  if (narrow) {
    cols = kids.length > 3 ? 2 : 1;
    cells = [];
    let r = 1, c = 1;
    for (const k of kids) {
      const wide = cols === 2 && open.has(k.id);
      if (wide && c === 2) { r++; c = 1; }
      cells.push({ id: k.id, col: c, row: r, w: wide ? 2 : 1, h: 1 });
      if (wide || c === cols) { r++; c = 1; } else c++;
    }
    rows = Math.max(1, c === 1 ? r - 1 : r);
  } else {
    [cols, rows] = node.grid || [Math.ceil(Math.sqrt(kids.length)), Math.ceil(kids.length / Math.ceil(Math.sqrt(kids.length)))];
    cells = kids.map((k, i) => {
      const [col, row, w, h] = k.at || [(i % cols) + 1, Math.floor(i / cols) + 1, 1, 1];
      return { id: k.id, col, row, w, h };
    });
  }
  const colW = Array(cols).fill(1), rowW = Array(rows).fill(1);
  for (const c of cells) {
    if (!open.has(c.id)) continue;
    const depth = openDepth(kids.find((k) => k.id === c.id), open);
    const f = 1.6 + 1.2 * depth;
    for (let i = c.col - 1; i < c.col - 1 + c.w; i++) colW[i] = Math.max(colW[i], narrow ? 1 : f / c.w * Math.max(1, c.w * 0.75));
    for (let i = c.row - 1; i < c.row - 1 + c.h; i++) rowW[i] = Math.max(rowW[i], f / c.h * Math.max(1, c.h * 0.75) + (narrow ? 1.5 : 0));
  }
  return { cols, rows, cells, colW, rowW };
}

function openDepth(node, open) {        // how many levels are open inside `node`
  if (!node || !open.has(node.id)) return 0;
  let d = 0;
  for (const c of node.children || []) d = Math.max(d, openDepth(c, open));
  return 1 + d;
}

/* Kinds of everything below a node, for the little composition strip. */
function descendantKinds(node) {
  const counts = {};
  (function walk(n) {
    for (const c of n.children || []) { counts[c.kind] = (counts[c.kind] || 0) + 1; walk(c); }
  })(node);
  return counts;
}

function parseState(hash) {
  const p = new URLSearchParams((hash || "").replace(/^#/, ""));
  const list = (k) => (p.get(k) || "").split(",").filter(Boolean);
  return {
    view: p.get("v") === "expand" ? "expand" : "zoom",
    focus: p.get("f") || null,
    sel: p.get("s") || null,
    open: list("o"),
    compare: list("c"),
  };
}

function stateHash(s) {
  const p = new URLSearchParams();
  p.set("v", s.view);
  if (s.view === "zoom" && s.focus) p.set("f", s.focus);
  if (s.sel) p.set("s", s.sel);
  if (s.view === "expand" && s.open.length) p.set("o", s.open.join(","));
  if (s.view === "zoom" && s.compare.length) p.set("c", s.compare.join(","));
  return "#" + p.toString().replace(/%2C/g, ",");
}

/* Very small markup for detail text: **bold**, `code`; everything escaped. */
function richText(s) {
  return String(s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

function searchModel(idx, query, limit = 8) {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const hits = [];
  for (const n of idx.byId.values()) {
    const name = `${n.label} ${n.tag || ""} ${n.id}`.toLowerCase();
    const body = `${n.summary || ""} ${(n.detail || []).join(" ")} ${(n.facts || []).flat().join(" ")}`.toLowerCase();
    const score = name.includes(q) ? (n.label.toLowerCase().startsWith(q) ? 3 : 2) : body.includes(q) ? 1 : 0;
    if (score) hits.push({ id: n.id, score, depth: ancestors(idx, n.id).length });
  }
  hits.sort((a, b) => b.score - a.score || a.depth - b.depth);
  return hits.slice(0, limit).map((h) => h.id);
}

/* Line routing. A connection leaves one box straight out of a side and enters
 * the other straight into a side. Of the candidate paths, the one that crosses
 * the least text wins: first the direct curve (at three tensions), then, only
 * if that crosses text, curves bent through one waypoint -- in the gutter just
 * outside a box's corner or side, or in the empty lower part of a box. Paths
 * are lists of cubic segments [p0, c1, c2, p3]; obstacles and boxes are
 * {x, y, w, h} rectangles in the same coordinates. */
const SIDE_NORMAL = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };

function bezierAt(g, t) {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return { x: a * g[0].x + b * g[1].x + c * g[2].x + d * g[3].x, y: a * g[0].y + b * g[1].y + c * g[2].y + d * g[3].y };
}

function samplePath(segs, per = 24) {
  const pts = [];
  segs.forEach((g, i) => { for (let k = i ? 1 : 0; k <= per; k++) pts.push(bezierAt(g, k / per)); });
  return pts;
}

function textHits(pts, obstacles, ends, pad = 3) {
  let hits = 0;
  for (const p of pts) {
    if (ends.some((e) => Math.hypot(p.x - e.x, p.y - e.y) < 14)) continue;   // where it attaches
    for (const o of obstacles) {
      if (p.x > o.x - pad && p.x < o.x + o.w + pad && p.y > o.y - pad && p.y < o.y + o.h + pad) { hits++; break; }
    }
  }
  return hits;
}

function pathLength(pts) {
  let n = 0;
  for (let i = 1; i < pts.length; i++) n += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return n;
}

function pathD(segs) {
  const f = (n) => n.toFixed(1);
  return `M${f(segs[0][0].x)},${f(segs[0][0].y)}` + segs.map((g) => ` C${f(g[1].x)},${f(g[1].y)} ${f(g[2].x)},${f(g[2].y)} ${f(g[3].x)},${f(g[3].y)}`).join("");
}

function directSegs(p1, s1, p2, s2, tension) {
  let k = Math.max(28, Math.hypot(p2.x - p1.x, p2.y - p1.y) * tension);
  const [ax, ay] = SIDE_NORMAL[s1], [bx, by] = SIDE_NORMAL[s2];
  // Facing sides close together: keep the handles inside the gap, or the
  // curve overshoots and loops back on itself (and crosses its neighbours).
  const gap = (p2.x - p1.x) * ax + (p2.y - p1.y) * ay;
  if (ax === -bx && ay === -by && gap > 0) k = Math.min(k, Math.max(10, gap * 0.5));
  return [[p1, { x: p1.x + ax * k, y: p1.y + ay * k }, { x: p2.x + bx * k, y: p2.y + by * k }, p2]];
}

function viaSegs(p1, s1, p2, s2, w, t) {      // through waypoint w, heading along unit vector t there
  const [ax, ay] = SIDE_NORMAL[s1], [bx, by] = SIDE_NORMAL[s2];
  const k1 = Math.max(20, Math.hypot(w.x - p1.x, w.y - p1.y) * 0.4);
  const k2 = Math.max(20, Math.hypot(p2.x - w.x, p2.y - w.y) * 0.4);
  return [[p1, { x: p1.x + ax * k1, y: p1.y + ay * k1 }, { x: w.x - t[0] * k1, y: w.y - t[1] * k1 }, w],
          [w, { x: w.x + t[0] * k2, y: w.y + t[1] * k2 }, { x: p2.x + bx * k2, y: p2.y + by * k2 }, p2]];
}

function waypoints(boxes, gap) {
  const out = [];
  for (const r of boxes) {
    const L = r.x - gap, R = r.x + r.w + gap, T = r.y - gap, B = r.y + r.h + gap;
    out.push({ x: L, y: T }, { x: R, y: T }, { x: L, y: B }, { x: R, y: B },
             { x: L, y: r.y + r.h / 2 }, { x: R, y: r.y + r.h / 2 }, { x: r.x + r.w / 2, y: T }, { x: r.x + r.w / 2, y: B });
    for (const f of [0.25, 0.5, 0.75]) out.push({ x: r.x + r.w * f, y: r.y + r.h * 0.85 });   // a box's empty lower part
  }
  return out;
}

/* Where along its side a line should leave so that neighbouring lines don't
 * cross: by the direction to the other end. On a left/right side a line going
 * further down leaves lower; on a top/bottom side, one going further right
 * leaves further right. */
function exitKey(side, from, to) {
  const dx = to.x - from.x, dy = to.y - from.y;
  return side === "left" || side === "right" ? dy / Math.max(8, Math.abs(dx)) : dx / Math.max(8, Math.abs(dy));
}

/* How many times two sampled paths cross (ignoring shared end points). */
function crossings(A, B) {
  const o = (p, q, r) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  let n = 0;
  for (let i = 0; i + 1 < A.length; i++) {
    for (let j = 0; j + 1 < B.length; j++) {
      const a = A[i], b = A[i + 1], c = B[j], d = B[j + 1];
      if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x) ||
          Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.max(c.y, d.y) < Math.min(a.y, b.y)) continue;
      if (o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0) n++;
    }
  }
  return n;
}

function bboxOf(pts) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const p of pts) { x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y); x2 = Math.max(x2, p.x); y2 = Math.max(y2, p.y); }
  return { x1, y1, x2, y2 };
}

// `others` are the other lines' sampled points: crossing one costs less than
// crossing text, but a clean alternative is preferred.
/* A line that runs alongside an already-routed one (same two sides): the same
 * shape, shifted by how far its ends are from that one's ends, so a bundle of
 * lines stays parallel instead of weaving through each other. */
function followRoute(lead, p1, s1, p2, s2) {
  const how = lead.how || { tension: 0.42 };
  let segs;
  if (how.w) {
    const a = lead.segs[0][0], b = lead.segs[lead.segs.length - 1][3];
    const shift = { x: ((p1.x - a.x) + (p2.x - b.x)) / 2, y: ((p1.y - a.y) + (p2.y - b.y)) / 2 };
    segs = viaSegs(p1, s1, p2, s2, { x: how.w.x + shift.x, y: how.w.y + shift.y }, how.t);
  } else segs = directSegs(p1, s1, p2, s2, how.tension);
  const pts = samplePath(segs);
  return { segs, pts, hits: 0, cross: 0, cost: 0, d: pathD(segs), how };
}

/* Points of a path that double back over one of its own end boxes: a line
 * that leaves a box and then crosses back over it reads as a loop, and makes
 * it hard to tell where the line starts (2026-12-04). */
function backtracks(pts, endBoxes, ends, pad = 2) {
  let n = 0;
  for (const p of pts) {
    if (ends.some((e) => Math.hypot(p.x - e.x, p.y - e.y) < 18)) continue;
    if (endBoxes.some((r) => p.x > r.x + pad && p.x < r.x + r.w - pad && p.y > r.y + pad && p.y < r.y + r.h - pad)) n++;
  }
  return n;
}

/* A waypoint is only worth trying if it is in front of both ends' sides:
 * one behind a side makes the line leave, turn round and come back. */
function inFront(w, p, side, min = 6) {
  const [nx, ny] = SIDE_NORMAL[side];
  return (w.x - p.x) * nx + (w.y - p.y) * ny >= min;
}

function routePath(p1, s1, p2, s2, obstacles, boxes, gap = 11, others = [], endBoxes = []) {
  const near2 = others.map((pts) => ({ pts, b: bboxOf(pts) }));
  const margin = 300;
  const lo = { x: Math.min(p1.x, p2.x) - margin, y: Math.min(p1.y, p2.y) - margin };
  const hi = { x: Math.max(p1.x, p2.x) + margin, y: Math.max(p1.y, p2.y) + margin };
  const near = (o) => o.x + o.w > lo.x - 80 && o.x < hi.x + 80 && o.y + o.h > lo.y - 80 && o.y < hi.y + 80;
  const obs = obstacles.filter(near), ends = [p1, p2];
  let best = null;
  // A long way round reads worse than crossing a box's title: past this
  // length a detour isn't considered at all, and the line goes over (2026-12-04).
  const straight = Math.hypot(p2.x - p1.x, p2.y - p1.y), longest = Math.max(1.5 * straight, straight + 80);
  const consider = (segs, penalty, how) => {
    const pts = samplePath(segs);
    if (best && pathLength(pts) > longest) return;
    const hits = textHits(pts, obs, ends), b = bboxOf(pts);
    let cross = 0;
    for (const o of near2) {
      if (o.b.x2 < b.x1 || b.x2 < o.b.x1 || o.b.y2 < b.y1 || b.y2 < o.b.y1) continue;
      cross += crossings(pts, o.pts);
    }
    const back = endBoxes.length ? backtracks(pts, endBoxes, ends) : 0;
    const cost = hits * 1000 + back * 1500 + cross * 700 + pathLength(pts) + penalty;
    if (!best || cost < best.cost) best = { segs, pts, hits, cross, cost, d: pathD(segs), how };
  };
  consider(directSegs(p1, s1, p2, s2, 0.42), 0, { tension: 0.42 });
  if (best.cost - pathLength(best.pts) === 0) return best;      // no text, no crossings, no doubling back
  consider(directSegs(p1, s1, p2, s2, 0.25), 20, { tension: 0.25 });
  consider(directSegs(p1, s1, p2, s2, 0.7), 20, { tension: 0.7 });
  const [ax, ay] = SIDE_NORMAL[s1], [bx, by] = SIDE_NORMAL[s2];
  const dx = (p2.x + bx * 30) - (p1.x + ax * 30), dy = (p2.y + by * 30) - (p1.y + ay * 30), len = Math.hypot(dx, dy) || 1;
  const tangents = [[dx / len, dy / len], [0, Math.sign(dy) || 1], [Math.sign(dx) || 1, 0]];
  for (const w of waypoints(boxes, gap)) {
    if (w.x < lo.x || w.x > hi.x || w.y < lo.y || w.y > hi.y) continue;
    if (endBoxes.length && (!inFront(w, p1, s1) || !inFront(w, p2, s2))) continue;
    if (obs.some((o) => w.x > o.x - 4 && w.x < o.x + o.w + 4 && w.y > o.y - 4 && w.y < o.y + o.h + 4)) continue;
    for (const t of tangents) consider(viaSegs(p1, s1, p2, s2, w, t), 60, { w, t });
  }
  return best;
}

/* ---- lanes (2026-12-04) ----
 * Two boxes side by side with a narrow gap, joined by a line whose ends are
 * far apart along the gap: the line is nearly straight up and down, and a
 * second such line in the same gap lies right on top of it. Such lines get a
 * lane each: out of the side, along the gap at the lane's own distance, and
 * into the other side, so every line has its own track and both of its ends
 * stay readable. */
const OPP = { left: "right", right: "left", top: "bottom", bottom: "top" };

function jogInfo(c) {                    // {n, t, lo, hi, tlo, thi} for a line that needs a lane, else null
  if (OPP[c.sa] !== c.sb) return null;
  const n = c.sa === "left" || c.sa === "right" ? "x" : "y", t = n === "x" ? "y" : "x";
  const [ax, ay] = SIDE_NORMAL[c.sa];
  const gap = (c.pb.x - c.pa.x) * ax + (c.pb.y - c.pa.y) * ay;
  const lat = Math.abs(c.pb[t] - c.pa[t]);
  if (gap <= 4 || gap > 160 || lat < 2.5 * gap) return null;
  return { n, t, lo: Math.min(c.pa[n], c.pb[n]), hi: Math.max(c.pa[n], c.pb[n]),
           tlo: Math.min(c.pa[t], c.pb[t]), thi: Math.max(c.pa[t], c.pb[t]) };
}

function laneSegs(p1, p2, n, L) {
  const t = n === "x" ? "y" : "x", dir = Math.sign(p2[t] - p1[t]) || 1, dt = Math.abs(p2[t] - p1[t]);
  const at = (p, nv, tv) => (n === "x" ? { x: nv, y: tv } : { x: tv, y: nv });
  const h1 = Math.min(dt / 3, Math.max(10, Math.abs(L - p1[n]))), h2 = Math.min(dt / 3, Math.max(10, Math.abs(L - p2[n])));
  const c1 = at(p1, L, p1[t]), q1 = at(p1, L, p1[t] + dir * h1);
  const c2 = at(p2, L, p2[t]), q2 = at(p2, L, p2[t] - dir * h2);
  const lerp = (a, b, f) => ({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
  return [[p1, c1, c1, q1], [q1, lerp(q1, q2, 1 / 3), lerp(q1, q2, 2 / 3), q2], [q2, c2, c2, p2]];
}

/* Lane positions for the lines that need one: Map(index in conns -> {n, L}).
 * Lines share a channel when their gaps overlap and their runs overlap; the
 * lanes split the shared gap evenly, in the order that crosses least. */
function assignLanes(conns) {
  const info = conns.map(jogInfo), ids = info.map((x, i) => (x ? i : -1)).filter((i) => i >= 0);
  const parent = new Map(ids.map((i) => [i, i]));
  const find = (i) => (parent.get(i) === i ? i : find(parent.get(i)));
  for (const i of ids) for (const j of ids) {
    if (j <= i) continue;
    const a = info[i], b = info[j];
    if (a.n !== b.n) continue;
    const over = Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo);
    if (over < 0.5 * Math.min(a.hi - a.lo, b.hi - b.lo)) continue;
    if (Math.min(a.thi, b.thi) <= Math.max(a.tlo, b.tlo)) continue;
    parent.set(find(j), find(i));
  }
  const groups = new Map();
  for (const i of ids) { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i); }
  const out = new Map();
  for (const g of groups.values()) {
    const n = info[g[0]].n;
    let lo = Math.max(...g.map((i) => info[i].lo)), hi = Math.min(...g.map((i) => info[i].hi));
    if (hi - lo < 8) { lo = Math.min(...g.map((i) => info[i].lo)); hi = Math.max(...g.map((i) => info[i].hi)); }
    const lanes = g.map((_, k) => lo + (hi - lo) * (k + 1) / (g.length + 1));
    const pathFor = (i, L) => samplePath(laneSegs(conns[i].pa, conns[i].pb, n, L), 10);
    const cost = (order) => {
      const P = order.map((i, k) => pathFor(i, lanes[k]));
      let x = 0;
      for (let a = 0; a < P.length; a++) for (let b = a + 1; b < P.length; b++) x += crossings(P[a], P[b]);
      return x;
    };
    let best = [...g].sort((a, b) => (info[a].tlo + info[a].thi) - (info[b].tlo + info[b].thi));
    if (g.length > 1 && g.length <= 5) {
      let bestCost = cost(best);
      const perm = (arr, k) => {
        if (k === arr.length) { const c = cost(arr); if (c < bestCost) { bestCost = c; best = [...arr]; } return; }
        for (let m = k; m < arr.length; m++) { [arr[k], arr[m]] = [arr[m], arr[k]]; perm(arr, k + 1); [arr[k], arr[m]] = [arr[m], arr[k]]; }
      };
      if (bestCost) perm([...g], 0);
    }
    best.forEach((i, k) => out.set(i, { n, L: lanes[k] }));
  }
  return out;
}

/* ---- line labels (2026-12-04) ----
 * Pointing at a box labels each of its lines. A label is short (two items,
 * then "+N more"; the line's own tooltip has the whole list), sits beside its
 * own line near the box being pointed at, and never on top of another label:
 * it slides along its line until it is clear. */
function labelText(labels, keep = 2) {
  const list = [...new Set(labels)];
  return list.slice(0, keep).join(" · ") + (list.length > keep ? ` +${list.length - keep} more` : "");
}

function rectsOverlap(a, b, pad = 3) {
  return a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
}

/* Where to put a label of size {w, h} on the sampled line `pts`, starting
 * `from` the end at index 0 (reverse pts for the other end). Beside the line:
 * to the right of a steep stretch, above a flat one. Returns the label's box,
 * or null if every spot along the line is taken. */
function labelSpot(pts, size, placed, bounds, lead = 40) {
  const total = pathLength(pts);
  const at = (dist) => {                  // point and direction `dist` along the line
    let run = 0;
    for (let i = 1; i < pts.length; i++) {
      const seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      if (run + seg >= dist || i === pts.length - 1) {
        const f = seg ? Math.min(1, (dist - run) / seg) : 0;
        return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f,
                 dx: pts[i].x - pts[i - 1].x, dy: pts[i].y - pts[i - 1].y };
      }
      run += seg;
    }
    return { ...pts[0], dx: 1, dy: 0 };
  };
  const start = Math.min(lead, total * 0.45);
  for (let d = start; d <= total - 12; d += 8) {
    const p = at(d);
    const steep = Math.abs(p.dy) > Math.abs(p.dx);
    const r = steep ? { x: p.x + 7, y: p.y - size.h / 2, w: size.w, h: size.h }
                    : { x: p.x - size.w / 2, y: p.y - size.h - 6, w: size.w, h: size.h };
    if (bounds && (r.x < bounds.x || r.y < bounds.y || r.x + r.w > bounds.x + bounds.w || r.y + r.h > bounds.y + bounds.h)) continue;
    if (placed.some((q) => rectsOverlap(r, q))) continue;
    return r;
  }
  return null;
}

const HIW = { indexModel, ancestors, lowestCommonAncestor, representative, outsideAnchor, routeEdges,
              layout, openDepth, descendantKinds, parseState, stateHash, richText, searchModel,
              routePath, followRoute, samplePath, textHits, backtracks, inFront, jogInfo, laneSegs, assignLanes, labelText, labelSpot, rectsOverlap, exitKey, crossings, directSegs };
if (typeof module !== "undefined") module.exports = HIW;

/* ------------------------------------------------------------------- DOM */

if (typeof document !== "undefined") (function app() {
  const M = JSON.parse(document.getElementById("hiw-model").textContent);
  const idx = indexModel(M.root);
  const KINDS = M.kinds, EDGE_TYPES = M.edgeTypes;
  const $ = (s, r = document) => r.querySelector(s);
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const stage = $("#stage"), views = $("#views"), svg = $("#wires"), railL = $("#rail-left"), railR = $("#rail-right");
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const S = Object.assign({ view: "zoom", focus: M.root.id, sel: M.root.id, open: [], compare: [] }, cleanState(parseState(location.hash)));
  let hoverId = null, hlKind = null;

  function cleanState(s) {
    const ok = (id) => id && idx.byId.has(id);
    const hasKids = (id) => ok(id) && (idx.byId.get(id).children || []).length > 0;
    return {
      view: s.view,
      focus: hasKids(s.focus) ? s.focus : M.root.id,
      sel: ok(s.sel) ? s.sel : (hasKids(s.focus) ? s.focus : M.root.id),
      open: s.open.filter(hasKids),
      compare: s.compare.filter(hasKids).slice(0, 3),
    };
  }

  /* ---- header: legend, view switch, search ---- */
  const legend = $("#legend");
  const used = new Set([...idx.byId.values()].map((n) => n.kind));
  for (const [k, v] of Object.entries(KINDS)) {
    if (!used.has(k)) continue;
    const b = el("button", "chip", `<span class="sw" style="--c:var(--k-${k})">${icon(k)}</span>${v.label}`);
    b.type = "button";
    b.title = v.blurb;
    b.dataset.kind = k;
    b.addEventListener("mouseenter", () => setKind(k));
    b.addEventListener("mouseleave", () => setKind(null));
    b.addEventListener("focus", () => setKind(k));
    b.addEventListener("blur", () => setKind(null));
    // hovering already shows the highlight, so a click pins it (or unpins it)
    b.addEventListener("click", () => setKind(kindPinned && hlKind === k ? null : k, true));
    legend.append(b);
  }
  let kindPinned = false;
  function setKind(k, pin) {
    if (kindPinned && !pin) return;
    if (pin) kindPinned = !!k;
    if (!pin && !k && kindPinned) return;
    hlKind = k;
    document.body.dataset.hl = k || "";
    for (const c of legend.children) c.classList.toggle("on", c.dataset.kind === k);
    markKind();
  }
  function markKind() {
    for (const b of views.querySelectorAll(".box")) {
      const n = idx.byId.get(b.dataset.id);
      b.classList.toggle("kmatch", !!hlKind && n.kind === hlKind);
      b.classList.toggle("kinside", !!hlKind && n.kind !== hlKind && !!descendantKinds(n)[hlKind]);
    }
    for (const t of views.querySelectorAll(".tile")) {
      const n = idx.byId.get(t.dataset.id);
      t.classList.toggle("kmatch", !!hlKind && (n.kind === hlKind || !!descendantKinds(n)[hlKind]));
    }
  }

  for (const b of document.querySelectorAll("#viewswitch button")) {
    b.addEventListener("click", () => {
      if (S.view === b.dataset.view) return;
      if (b.dataset.view === "expand") {            // keep your place: open the path to where you were
        const path = ancestors(idx, S.sel || S.focus).slice(1).reverse().filter((id) => id !== M.root.id);
        const sel = S.sel || S.focus;
        if (sel !== M.root.id && (idx.byId.get(sel).children || []).length) path.push(sel);
        S.open = [...new Set([...S.open, ...path])];
        S.compare = [];
      } else {
        const sel = S.sel || M.root.id;
        S.focus = (idx.byId.get(sel).children || []).length ? sel : idx.parent.get(sel) || M.root.id;
      }
      S.view = b.dataset.view;
      go();
    });
  }

  const search = $("#search"), results = $("#results");
  let hits = [], hitAt = 0;
  search.addEventListener("input", () => {
    hits = searchModel(idx, search.value);
    hitAt = 0;
    drawResults();
  });
  search.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (hits.length) hitAt = (hitAt + (ev.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length;
      drawResults();
    } else if (ev.key === "Enter" && hits.length) {
      reveal(hits[hitAt]);
      search.value = ""; hits = []; drawResults(); search.blur();
    } else if (ev.key === "Escape") {
      search.value = ""; hits = []; drawResults(); search.blur();
    }
  });
  search.addEventListener("blur", () => setTimeout(() => { results.hidden = true; }, 150));
  function drawResults() {
    results.innerHTML = "";
    results.hidden = !hits.length;
    hits.forEach((id, i) => {
      const n = idx.byId.get(id);
      const path = ancestors(idx, id).slice(1, -1).reverse().map((x) => idx.byId.get(x).label).join(" › ");
      const b = el("button", "hit" + (i === hitAt ? " at" : ""),
        `<span class="sw" style="--c:var(--k-${n.kind})">${icon(n.kind)}</span><span><b>${esc(n.label)}</b><small>${esc(path || "System")}</small></span>`);
      b.type = "button";
      b.addEventListener("mousedown", (ev) => { ev.preventDefault(); reveal(id); search.value = ""; hits = []; drawResults(); search.blur(); });
      results.append(b);
    });
  }

  /* ---- navigation ---- */
  function reveal(id) {             // make `id` visible as a box and select it
    if (S.view === "zoom") {
      S.compare = [];
      S.focus = id === M.root.id ? id : idx.parent.get(id);
    } else {
      for (const a of ancestors(idx, id).slice(1)) if (a !== M.root.id && !S.open.includes(a)) S.open.push(a);
    }
    S.sel = id;
    go(id);
  }

  function zoomTo(id) {
    S.compare = [];
    S.focus = id;
    S.sel = id;
    go();
  }

  function activate(id, ev) {
    const n = idx.byId.get(id), kids = (n.children || []).length;
    if (S.view === "zoom") {
      if (ev && ev.shiftKey && kids) {
        const base = S.compare.length ? S.compare : [];
        S.compare = base.includes(id) ? base.filter((x) => x !== id) : [...base, id].slice(-3);
        S.sel = id;
      } else if (kids) {
        return zoomTo(id);
      } else {
        S.sel = id;
        return select();
      }
    } else {
      if (kids) {
        if (S.open.includes(id)) {
          if (S.sel === id) S.open = S.open.filter((x) => !ancestors(idx, x).includes(id));
        } else S.open.push(id);
      }
      S.sel = id;
    }
    go();
  }

  function up() {
    if (S.view === "zoom") {
      if (S.compare.length) { S.compare = []; return go(); }
      if (S.focus !== M.root.id) { const f = S.focus; S.focus = idx.parent.get(f); S.sel = f; go(f); }
    } else if (S.open.length) {
      const last = S.open.pop();
      S.open = S.open.filter((x) => !ancestors(idx, x).includes(last));
      S.sel = last;
      go();
    }
  }

  document.addEventListener("keydown", (ev) => {
    if (ev.target === search) return;
    if (ev.key === "Escape" || (ev.key === "Backspace" && ev.target === document.body)) { ev.preventDefault(); up(); }
    if (ev.key === "/" && ev.target === document.body) { ev.preventDefault(); search.focus(); }
  });

  window.addEventListener("hashchange", () => {
    if (location.hash === lastHash) return;
    Object.assign(S, cleanState(parseState(location.hash)));
    render();
  });

  let lastHash = "";
  function go(flashId) {
    lastHash = stateHash(S);
    history.replaceState(null, "", lastHash);
    const run = () => { render(); if (flashId) flash(flashId); };
    if (document.startViewTransition && !reduceMotion) document.startViewTransition(run);
    else run();
  }

  function select() {
    lastHash = stateHash(S);
    history.replaceState(null, "", lastHash);
    for (const b of views.querySelectorAll(".box")) b.classList.toggle("sel", b.dataset.id === S.sel);
    drawPanel();
    drawWires();
  }

  function flash(id) {
    const b = views.querySelector(`.box[data-id="${CSS.escape(id)}"]`);
    if (!b) return;
    b.classList.remove("flash");
    void b.offsetWidth;
    b.classList.add("flash");
  }

  /* ---- rendering ---- */
  function render() {
    document.body.dataset.view = S.view;
    for (const b of document.querySelectorAll("#viewswitch button")) b.setAttribute("aria-pressed", String(b.dataset.view === S.view));
    drawCrumbs();
    drawStage();
    drawPanel();
    markKind();
    requestAnimationFrame(drawWires);
  }

  function narrow() { return stage.clientWidth < 620; }

  function drawStage() {
    views.innerHTML = "";
    const open = new Set(S.view === "expand" ? S.open : []);
    if (S.view === "zoom" && S.compare.length) {
      views.className = "views split";
      for (const id of S.compare) {
        const pane = el("section", "pane");
        const n = idx.byId.get(id);
        pane.style.setProperty("--c", `var(--k-${n.kind})`);
        const h = el("button", "pane-hd", `<span class="sw">${icon(n.kind)}</span><b>${esc(n.label)}</b><span class="x" title="Remove from comparison">×</span>`);
        h.type = "button";
        h.addEventListener("click", (ev) => {
          if (ev.target.classList.contains("x")) { S.compare = S.compare.filter((x) => x !== id); go(); }
          else zoomTo(id);
        });
        // each pane gets its share of the width; lay it out for that, not the stage
        const paneW = (views.clientWidth || stage.clientWidth) / S.compare.length;
        pane.append(h, grid(n, open, 1, paneW < 520));
        views.append(pane);
      }
    } else {
      views.className = "views";
      const node = S.view === "zoom" ? idx.byId.get(S.focus) : M.root;
      views.append(grid(node, open, 0));
    }
  }

  function grid(node, open, depth, isNarrow = narrow()) {
    const L = layout(node, open, isNarrow);
    const g = el("div", "grid");
    const leavesOnly = (node.children || []).every((c) => !(c.children || []).length);
    g.style.gridTemplateColumns = L.colW.map((w) => `minmax(0,${w}fr)`).join(" ");
    // A level made only of leaves (fields, pages) gets compact rows rather than
    // stretching a one-line card to fill the screen.
    g.style.gridTemplateRows = leavesOnly && depth === 0
      ? `repeat(${L.rows}, minmax(0, 150px))`
      : L.rowW.map((w) => `minmax(0,${w}fr)`).join(" ");
    if (leavesOnly && depth === 0) g.classList.add("leaves");
    for (const c of L.cells) {
      const b = box(idx.byId.get(c.id), open, depth, isNarrow);
      b.style.gridArea = `${c.row} / ${c.col} / span ${c.h} / span ${c.w}`;
      g.append(b);
    }
    return g;
  }

  function box(n, open, depth, isNarrow) {
    const kids = (n.children || []).length;
    const isOpen = open.has(n.id);
    const b = el("div", `box${isOpen ? " open" : ""}${kids ? " has-kids" : ""}${n.private ? " private" : ""}${n.id === S.sel ? " sel" : ""}`);
    b.dataset.id = n.id;
    b.dataset.kind = n.kind;
    b.style.setProperty("--c", `var(--k-${n.kind})`);
    b.style.setProperty("--depth", depth);
    if (!reduceMotion) b.style.viewTransitionName = "n-" + n.id.replace(/[^a-zA-Z0-9_-]/g, "_");
    b.tabIndex = 0;
    b.setAttribute("role", "button");
    b.setAttribute("aria-label", `${n.label}${kids ? `, ${kids} parts` : ""}`);

    const hd = el("div", "hd", `<span class="sw">${icon(n.kind)}</span><span class="lbl">${esc(n.label)}</span>${n.tag ? `<span class="tag">${esc(n.tag)}</span>` : ""}${n.private ? '<span class="pv" title="Not on the public site">private</span>' : ""}`);
    b.append(hd);
    if (isOpen) {
      if (n.summary) b.append(el("div", "sum", richText(n.summary)));
      b.append(grid(n, open, depth + 1, isNarrow));
    } else {
      if (n.summary) b.append(el("div", "sum", richText(n.summary)));
      if (!kids && (n.facts || []).length) {
        const dl = el("dl", "kv");
        for (const [k, v] of n.facts.slice(0, 4)) dl.append(el("dt", null, richText(k)), el("dd", null, richText(v)));
        b.append(dl);
      }
      if (kids) {
        b.classList.add("has-peek");
        const pk = peek(n);
        // a one- or two-column miniature still reads in a narrow box; a wide one doesn't
        b.classList.add((n.grid || [3])[0] <= 2 ? "peek-narrow" : "peek-wide");
        b.append(pk);
        const comp = descendantKinds(n), total = Object.values(comp).reduce((a, x) => a + x, 0);
        const ft = el("div", "ft");
        const strip = el("div", "comp");
        for (const k of Object.keys(KINDS)) if (comp[k]) {
          const s = el("span");
          s.style.cssText = `flex:${comp[k]};background:var(--k-${k})`;
          s.title = `${comp[k]} ${KINDS[k].label.toLowerCase()}`;
          strip.append(s);
        }
        ft.append(strip, el("span", "more", `${kids} part${kids > 1 ? "s" : ""}${total > kids ? ` · ${total} inside` : ""} <i>${S.view === "zoom" ? "⤢" : "+"}</i>`));
        b.append(ft);
      }
    }
    b.addEventListener("click", (ev) => {
      if (ev.target.closest(".box") !== b) return;
      if (isOpen && ev.target.closest(".grid") && ev.target.closest(".grid") !== b.parentElement) return;
      activate(n.id, ev);
    });
    b.addEventListener("keydown", (ev) => {
      if ((ev.key === "Enter" || ev.key === " ") && ev.target === b) { ev.preventDefault(); activate(n.id, ev); }
    });
    b.addEventListener("mouseenter", () => { hoverId = n.id; drawWires(); });
    b.addEventListener("mouseleave", () => { if (hoverId === n.id) { hoverId = null; drawWires(); } });
    return b;
  }

  /* A miniature of a closed box's parts, in the layout they'll have when
     opened. Hidden by a container query when the box is too small. */
  function peek(n) {
    const L = layout(n, new Set(), false);
    const g = el("div", "peek");
    g.style.gridTemplateColumns = `repeat(${L.cols}, minmax(0, 1fr))`;
    g.style.gridTemplateRows = `repeat(${L.rows}, minmax(0, 1fr))`;
    for (const c of L.cells) {
      const k = idx.byId.get(c.id);
      const t = el("div", "tile" + (k.private ? " private" : ""), `<span>${esc(k.label)}</span>`);
      t.dataset.id = k.id;
      t.style.gridArea = `${c.row} / ${c.col} / span ${c.h} / span ${c.w}`;
      t.style.setProperty("--c", `var(--k-${k.kind})`);
      t.title = k.summary ? `${k.label}: ${k.summary.replace(/[`*]/g, "")}` : k.label;
      t.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (S.view === "zoom") { S.compare = []; S.focus = n.id; }
        else if (!S.open.includes(n.id)) S.open.push(n.id);
        S.sel = k.id;
        go(k.id);
      });
      g.append(t);
    }
    return g;
  }

  function drawCrumbs() {
    const c = $("#crumbs");
    c.innerHTML = "";
    let chain;
    if (S.view === "zoom") chain = ancestors(idx, S.focus).reverse();
    else chain = ancestors(idx, S.sel || M.root.id).reverse();
    chain.forEach((id, i) => {
      const n = idx.byId.get(id);
      if (i) c.append(el("span", "sep", "›"));
      const b = el("button", "crumb" + (i === chain.length - 1 ? " here" : ""), `<span class="dot" style="--c:var(--k-${n.kind})"></span>${esc(n.label)}`);
      b.type = "button";
      b.addEventListener("click", () => {
        if (S.view === "zoom") zoomTo(id);
        else { S.sel = id; S.open = S.open.filter((x) => x === id || !ancestors(idx, x).includes(id)); go(); }   // close what's inside it
      });
      c.append(b);
    });
    if (S.view === "zoom" && S.compare.length) {
      c.append(el("span", "sep", "·"));
      const x = el("button", "crumb clear", `Side by side: ${S.compare.map((id) => esc(idx.byId.get(id).label)).join(" + ")} <i>×</i>`);
      x.type = "button";
      x.addEventListener("click", () => { S.compare = []; go(); });
      c.append(x);
    }
    const hint = el("span", "hint", S.view === "zoom"
      ? "Click a box to zoom in · Shift-click for side by side · Esc goes up"
      : "Click a box to open it in place · click again to close · Esc closes the last");
    c.append(hint);
  }

  /* ---- detail panel ---- */
  function drawPanel() {
    const p = $("#panel-body");
    const n = idx.byId.get(S.sel || M.root.id);
    const kind = KINDS[n.kind];
    p.innerHTML = "";
    p.style.setProperty("--c", `var(--k-${n.kind})`);
    const path = ancestors(idx, n.id).slice(1).reverse();
    p.append(el("div", "p-path", path.map((id) => esc(idx.byId.get(id).label)).join(" › ") || "&nbsp;"));
    const h = el("div", "p-title", `<span class="sw big">${icon(n.kind)}</span><div><h2>${esc(n.label)}</h2><div class="p-kind">${esc(kind.label)}${n.tag ? ` · <span class="mono">${esc(n.tag)}</span>` : ""}</div></div>`);
    p.append(h);
    if (n.private) p.append(el("div", "p-private", "Private: not on the public site"));
    if (n.summary) p.append(el("p", "p-sum", richText(n.summary)));
    for (const para of n.detail || []) {
      if (para.startsWith("- ")) {
        const last = p.lastElementChild;
        const ul = last && last.tagName === "UL" ? last : p.appendChild(el("ul", "p-list"));
        ul.append(el("li", null, richText(para.slice(2))));
      } else p.append(el("p", null, richText(para)));
    }
    if ((n.links || []).length) {
      p.append(el("h3", null, "Where it comes from"));
      const wrap = el("div", "p-links");
      for (const [label, url] of n.links) {
        const u = new URL(url);
        wrap.append(el("a", "src-link", `<b>${esc(label)} <span aria-hidden="true">↗</span></b><small>${esc(u.host + u.pathname + u.search)}</small>`));
        const a = wrap.lastElementChild;
        a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer";
      }
      p.append(wrap);
    }
    if ((n.facts || []).length) {
      const dl = el("dl", "p-facts");
      for (const [k, v] of n.facts) dl.append(el("dt", null, richText(k)), el("dd", null, richText(v)));
      p.append(dl);
    }
    const kids = n.children || [];
    if (kids.length) {
      p.append(el("h3", null, "Inside"));
      const wrap = el("div", "p-links");
      for (const c of kids) wrap.append(linkBtn(c.id, null));
      p.append(wrap);
    }
    // A field or other small part with no connections of its own shows its
    // nearest enclosing part's, e.g. which script writes a field's group.
    let links = connections(n.id), via = null;
    for (let x = idx.parent.get(n.id); !links.length && x && x !== M.root.id; x = idx.parent.get(x)) {
      const l = connections(x);
      if (l.length) { links = l; via = x; }
    }
    if (links.length) {
      p.append(el("h3", null, via ? `Connects to (through ${esc(idx.byId.get(via).label)})` : "Connects to"));
      const wrap = el("div", "p-conns");
      for (const l of links) wrap.append(linkBtn(l.other, l));
      p.append(wrap);
    }
    $("#panel").scrollTop = 0;
  }

  function connections(id) {             // edges touching id or anything inside it, to the outside
    const inside = (x) => ancestors(idx, x).includes(id);
    const out = new Map();
    for (const e of M.edges) {
      const fi = inside(e.from), ti = inside(e.to);
      if (fi === ti) continue;
      const other = fi ? e.to : e.from, dir = fi ? "out" : "in";
      const k = `${other}|${dir}|${e.type}`;
      const c = out.get(k) || { other, dir, type: e.type, labels: [], notes: [] };
      if (e.label && !c.labels.includes(e.label)) c.labels.push(e.label);
      if (e.note && !c.notes.includes(e.note)) c.notes.push(e.note);
      out.set(k, c);
    }
    return [...out.values()].sort((a, b) => (a.dir === b.dir ? 0 : a.dir === "in" ? -1 : 1));
  }

  function linkBtn(id, conn) {
    const n = idx.byId.get(id);
    const b = el("button", "lnk" + (conn ? " conn" : ""));
    b.type = "button";
    b.style.setProperty("--c", `var(--k-${n.kind})`);
    if (conn) {
      const t = EDGE_TYPES[conn.type];
      b.style.setProperty("--e", `var(--e-${conn.type})`);
      b.innerHTML = `<span class="dir">${conn.dir === "in" ? "←" : "→"}</span><span class="sw">${icon(n.kind)}</span>` +
        `<span><b>${esc(n.label)}</b><small>${esc(t.label)}${conn.labels.length ? ": " + conn.labels.map(esc).join("; ") : ""}</small>` +
        `${conn.notes.length ? `<small class="note">${conn.notes.map(richText).join(" ")}</small>` : ""}</span>`;
    } else {
      b.innerHTML = `<span class="sw">${icon(n.kind)}</span><span><b>${esc(n.label)}</b>${n.summary ? `<small>${richText(n.summary)}</small>` : ""}</span>`;
    }
    b.addEventListener("click", () => reveal(id));
    b.addEventListener("mouseenter", () => { hoverId = id; drawWires(); });
    b.addEventListener("mouseleave", () => { hoverId = null; drawWires(); });
    return b;
  }

  /* ---- wires ---- */
  function drawWires() {
    const boxes = new Map([...views.querySelectorAll(".box")].map((b) => [b.dataset.id, b]));
    const visible = new Set(boxes.keys());
    const focuses = S.view === "zoom" ? (S.compare.length ? S.compare : [S.focus]) : [M.root.id];
    const R = routeEdges(idx, M.edges, visible, focuses);
    const sr = stage.getBoundingClientRect();
    svg.setAttribute("viewBox", `0 0 ${sr.width} ${sr.height}`);
    svg.setAttribute("width", sr.width);
    svg.setAttribute("height", sr.height);

    // stubs first: they change the rails' width, and so the boxes' positions
    railL.innerHTML = ""; railR.innerHTML = "";
    const stubEls = [];
    // Stubs stack in the order of the boxes they connect to (top to bottom),
    // so their lines don't cross on the way in.
    const midY = (st) => {
      const ys = st.links.map((l) => { const e = boxes.get(l.inside); if (!e) return 0; const r = e.getBoundingClientRect(); return r.top + r.height / 2; });
      return ys.reduce((x, y) => x + y, 0) / Math.max(1, ys.length);
    };
    for (const s of R.stubs.sort((a, b) => midY(a) - midY(b) || a.anchor.localeCompare(b.anchor))) {
      const a = idx.byId.get(s.anchor), t = idx.byId.get(s.target);
      const name = s.target !== s.anchor ? `${a.label} › ${t.label}` : a.label;
      const st = el("button", "stub " + s.side);
      st.type = "button";
      st.style.setProperty("--e", `var(--e-${s.types[0]})`);
      st.style.setProperty("--c", `var(--k-${a.kind})`);
      const kinds = s.types.map((t) => `<i style="color:var(--e-${t})">${esc(EDGE_TYPES[t].label)}</i>`).join(" · ");
      st.innerHTML = `<span class="sw">${icon(a.kind)}</span><span class="st-t"><b>${esc(name)}</b><small>${kinds}</small></span>`;
      st.title = `${s.side === "left" ? "From" : "To"} ${name}: ${s.types.map((t) => EDGE_TYPES[t].label).join(", ")}${s.labels.length ? " (" + s.labels.join("; ") + ")" : ""}`;
      st.addEventListener("click", () => reveal(s.target));
      st.addEventListener("mouseenter", () => { hoverId = "stub:" + s.anchor; paint(); });
      st.addEventListener("mouseleave", () => { hoverId = null; paint(); });
      (s.side === "left" ? railL : railR).append(st);
      stubEls.push([s, st]);
    }
    stage.classList.toggle("has-left", !!railL.children.length);
    stage.classList.toggle("has-right", !!railR.children.length);

    const paths = [];
    const rectOf = (e) => {
      const r = e.getBoundingClientRect();
      return { x: r.left - sr.left, y: r.top - sr.top, w: r.width, h: r.height };
    };
    // The zoomed-into node is "selected" but contains everything on screen;
    // highlighting its lines would highlight all of them.
    const active = S.sel && !focuses.includes(S.sel) ? S.sel : null;
    const touches = (ids) => {
      const keys = [hoverId, active].filter(Boolean);
      return keys.some((k) => ids.some((id) => id === k || (k && !k.startsWith("stub:") && ancestors(idx, id).includes(k)) || (idx.byId.has(k) && ancestors(idx, k).includes(id))));
    };
    // Labels only for what the pointer is on: the selected part may have a
    // dozen lines, and a dozen labels pile up into an unreadable stack.
    const hovered = (ids) => !!hoverId && !hoverId.startsWith("stub:") &&
      ids.some((id) => id === hoverId || ancestors(idx, id).includes(hoverId) || ancestors(idx, hoverId).includes(id));
    // Each line attaches to a side of each box. The ends that share a side are
    // spread along it, ordered by where their other end is, so no two lines
    // start or end at the same point and they don't cross where they attach.
    const conns = [];
    for (const l of R.lines) {
      const a = rectOf(boxes.get(l.from)), b = rectOf(boxes.get(l.to));
      const sa = facing(a, b);
      conns.push({ a, b, ka: l.from + "|" + sa, kb: l.to + "|" + OPPOSITE[sa], sa, sb: OPPOSITE[sa], type: l.type,
                   edges: l.edges, ends: [l.from, l.to],
                   labels: hovered([l.from, l.to]) ? l.labels : [], hot: touches([l.from, l.to]), mid: mid(a, b) });
    }
    for (const [s, st] of stubEls) {
      const r = rectOf(st);
      for (const { inside: id, type, edges } of s.links) {
        const bx = rectOf(boxes.get(id));
        const stubSide = s.side === "left" ? "right" : "left";       // the stub's side that faces the boxes
        const ends = { r, k: "stub:" + s.anchor + "|" + stubSide, side: stubSide };
        const boxEnd = { r: bx, k: id + "|" + s.side, side: s.side };
        const [A, B] = s.side === "left" ? [ends, boxEnd] : [boxEnd, ends];
        conns.push({ a: A.r, b: B.r, ka: A.k, kb: B.k, sa: A.side, sb: B.side, type, labels: [], edges,
                     ends: s.side === "left" ? [s.anchor, id] : [id, s.anchor],
                     hot: hoverId === "stub:" + s.anchor || touches([id]), mid: null });
      }
    }
    const groups = new Map();
    const join = (k, c, end) => { if (!groups.has(k)) groups.set(k, []); groups.get(k).push({ c, end }); };
    for (const c of conns) { join(c.ka, c, "a"); join(c.kb, c, "b"); }
    // Spread the ends that share a side. First by where the other box is,
    // then twice more by the direction to the other end's actual point,
    // which is what decides whether two neighbouring lines cross.
    const placeAll = (key) => {
      for (const list of groups.values()) {
        const { c: c0, end: e0 } = list[0];
        const side = e0 === "a" ? c0.sa : c0.sb;
        const along = side === "left" || side === "right" ? "y" : "x";
        const keyed = list.map((it) => ({ it, k: key(it, side, along) }));
        keyed.sort((p, q) => p.k - q.k);
        keyed.forEach(({ it: { c, end } }, i) => {
          const r = end === "a" ? c.a : c.b;
          const len = along === "y" ? r.h : r.w;
          const spread = Math.min(len * 0.7, Math.max(0, list.length - 1) * 22);   // at most 70% of the side
          const off = list.length > 1 ? -spread / 2 + spread * i / (list.length - 1) : 0;
          c[end === "a" ? "pa" : "pb"] = port(r, side, off);
        });
      }
    };
    placeAll(({ c, end }, side, along) => { const r = end === "a" ? c.b : c.a; return r[along] + (along === "y" ? r.h : r.w) / 2; });
    for (let pass = 0; pass < 2; pass++) {
      placeAll(({ c, end }, side) => {
        const r = end === "a" ? c.a : c.b;
        return exitKey(side, port(r, side, 0), end === "a" ? c.pb : c.pa);
      });
    }
    // Straighten what doesn't need to jog: when two boxes face each other and
    // their facing sides overlap, put both ends at the same height (or the same
    // x, for up/down lines), unless that lands on another line's end.
    // (Routing only depends on where things are, so it is cached until the
    // layout changes; hovering, which redraws the lines, reuses it.)
    const sig = [sr.width, sr.height, ...[...boxes.values(), ...stubEls.map(([, st]) => st)]
      .map((e) => { const r = rectOf(e); return `${r.x | 0},${r.y | 0},${r.w | 0},${r.h | 0}`; })].join(";");
    if (sig !== routeSig) { routeSig = sig; routeCache.clear(); textCache = null; }
    if (!textCache) {
      // the text, plus everything outside the stage: lines must not leave it
      const W = sr.width, H = sr.height, F = 1e4;
      textCache = textRects(sr).concat([{ x: -F, y: -F, w: W + 2 * F, h: F + 2 }, { x: -F, y: H - 2, w: W + 2 * F, h: F },
                                        { x: -F, y: -F, w: F + 2, h: H + 2 * F }, { x: W - 2, y: -F, w: F, h: H + 2 * F }]);
    }
    for (const c of conns) straighten(c, groups, textCache);
    // Last, untangle: where two neighbouring ends on a side belong to lines
    // that cross, swap them if that removes the crossing.
    untangle(groups);
    // Route each line around text where it can (see routePath). Routing only
    // depends on where things are, so it is cached until the layout changes;
    // hovering, which redraws the lines, reuses it.
    const lanes = assignLanes(conns);
    const drawn = conns.map((c, i) => samplePath(lanes.has(i) ? laneSegs(c.pa, c.pb, lanes.get(i).n, lanes.get(i).L)
                                                              : directSegs(c.pa, c.sa, c.pb, c.sb, 0.42)));
    const bundles = new Map();          // "box|side>box|side" -> the first route between those sides
    conns.forEach((c, i) => {
      const key = `${c.ka}>${c.kb}:${c.pa.x | 0},${c.pa.y | 0},${c.pb.x | 0},${c.pb.y | 0}`;
      let route = null;
      if (lanes.has(i)) {
        const segs = laneSegs(c.pa, c.pb, lanes.get(i).n, lanes.get(i).L);
        route = { segs, pts: samplePath(segs), d: pathD(segs) };
      } else route = routeCache.get(key);
      if (!route) {
        const around = [...boxes.values()].map(rectOf).concat(stubEls.map(([, st]) => rectOf(st)));
        const lead = bundles.get(`${c.ka}>${c.kb}`);
        route = lead ? followRoute(lead, c.pa, c.sa, c.pb, c.sb)
                     : routePath(c.pa, c.sa, c.pb, c.sb, textCache, around, 11, drawn.filter((_, j) => j !== i), [c.a, c.b]);
        routeCache.set(key, route);
      }
      if (!lanes.has(i) && !bundles.has(`${c.ka}>${c.kb}`)) bundles.set(`${c.ka}>${c.kb}`, route);
      drawn[i] = route.pts;
      const m = c.mid && route.pts[Math.floor(route.pts.length / 2)];
      paths.push({ d: route.d, type: c.type, labels: c.labels, hot: c.hot, mid: m, edges: c.edges, ends: c.ends, pts: route.pts });
    });
    lastPaths = paths;
    paint();
  }
  let lastPaths = [];
  let routeSig = "", routeCache = new Map(), textCache = null;

  function untangle(groups) {
    const pts = (c) => samplePath(directSegs(c.pa, c.sa, c.pb, c.sb, 0.42), 16);
    for (let pass = 0; pass < 3; pass++) {
      let swapped = false;
      for (const list of groups.values()) {
        if (list.length < 2) continue;
        const { c: c0, end: e0 } = list[0];
        const side = e0 === "a" ? c0.sa : c0.sb;
        const along = side === "left" || side === "right" ? "y" : "x";
        const at = ({ c, end }) => (end === "a" ? c.pa : c.pb);
        list.sort((p, q) => at(p)[along] - at(q)[along]);
        for (let i = 0; i + 1 < list.length; i++) {
          const P = list[i], Q = list[i + 1];
          if (P.c === Q.c) continue;
          const before = crossings(pts(P.c), pts(Q.c));
          if (!before) continue;
          const kp = P.end === "a" ? "pa" : "pb", kq = Q.end === "a" ? "pa" : "pb";
          const vp = P.c[kp], vq = Q.c[kq];
          P.c[kp] = { ...vp, [along]: vq[along] }; Q.c[kq] = { ...vq, [along]: vp[along] };
          if (crossings(pts(P.c), pts(Q.c)) < before) { list[i] = Q; list[i + 1] = P; swapped = true; }
          else { P.c[kp] = vp; Q.c[kq] = vq; }
        }
      }
      if (!swapped) break;
    }
  }

  // Straight across, at the height (or x) nearest the middle of the shared
  // range where the straight line crosses no text: a line may cross a box,
  // so it slides along the sides to the box's empty part rather than going
  // round (2026-12-04). Falls back to the middle when every height hits text.
  function straighten(c, groups, text = []) {
    if (OPPOSITE[c.sa] !== c.sb) return;
    const along = c.sa === "left" || c.sa === "right" ? "y" : "x", size = along === "y" ? "h" : "w";
    const across = along === "y" ? "x" : "y", asize = along === "y" ? "w" : "h";
    const inset = (r) => Math.min(14, r[size] * 0.15);
    const lo = Math.max(c.a[along] + inset(c.a), c.b[along] + inset(c.b));
    const hi = Math.min(c.a[along] + c.a[size] - inset(c.a), c.b[along] + c.b[size] - inset(c.b));
    if (lo > hi) return;                                   // the sides don't overlap: it has to jog
    const from = Math.min(c.pa[across], c.pb[across]) + 14, to = Math.max(c.pa[across], c.pb[across]) - 14;
    const hitsText = (v) => text.some((o) => o[across] < to && o[across] + o[asize] > from &&
                                             v > o[along] - 5 && v < o[along] + o[size] + 5);
    // ... and not past (or onto) a neighbour on the same side, which would cross them
    const clear = (k, old, v) => (groups.get(k) || []).every(({ c: o, end }) => {
      if (o === c) return true;
      const ov = (end === "a" ? o.pa : o.pb)[along];
      return ov <= Math.min(old, v) - 12 || ov >= Math.max(old, v) + 12;
    });
    const ok = (v) => clear(c.ka, c.pa[along], v) && clear(c.kb, c.pb[along], v);
    const mid = Math.min(hi, Math.max(lo, (c.pa[along] + c.pb[along]) / 2));
    let v = null;
    for (let d = 0; d <= hi - lo && v == null; d += 4) {
      for (const cand of [mid + d, mid - d]) {
        if (cand < lo || cand > hi || !ok(cand) || hitsText(cand)) continue;
        v = cand; break;
      }
    }
    if (v == null) { if (!ok(mid)) return; v = mid; }
    c.pa = { ...c.pa, [along]: v };
    c.pb = { ...c.pb, [along]: v };
  }

  // Where the text is: one rectangle per laid-out line of each title, summary,
  // fact list and tile label (and each stub's label), clipped to its element so
  // lines hidden by line-clamping don't count. A tile counts only by its label,
  // not its whole area: a big, mostly empty part (GitHub's "Repository") is a
  // fine place for a line to cross, and treating it as solid made lines arch
  // round it and squeeze past real text instead (2026-12-04).
  function textRects(sr) {
    const out = [];
    const sel = ".box .hd .sw, .box .lbl, .box .tag, .box .pv, .box .sum, .box .kv, .box .more, .tile > span, .stub .st-t";
    for (const e of stage.querySelectorAll(sel)) {
      const er = e.getBoundingClientRect();
      if (er.width < 1 || er.height < 1) continue;
      let rects = [er];
      if (!e.classList.contains("sw")) {                                     // the icon is a whole-element obstacle
        const range = document.createRange();
        range.selectNodeContents(e);
        rects = [...range.getClientRects()];
      }
      for (const q of rects) {
        const x1 = Math.max(q.left, er.left), y1 = Math.max(q.top, er.top);
        const x2 = Math.min(q.right, er.right), y2 = Math.min(q.bottom, er.bottom);
        if (x2 - x1 >= 1 && y2 - y1 >= 1) out.push({ x: x1 - sr.left, y: y1 - sr.top, w: x2 - x1, h: y2 - y1 });
      }
    }
    return out;
  }
  function paint() {
    const anyHot = lastPaths.some((p) => p.hot) || hoverLine != null;
    const heat = (p, i) => (p.hot || i === hoverLine ? " hot" : anyHot ? " cold" : "");
    let out = "", hits = "";
    lastPaths.forEach((p, i) => {
      out += `<path class="wh${heat(p, i)}" d="${p.d}"/><path class="w w-${p.type}${heat(p, i)}" d="${p.d}" marker-start="url(#s-${p.type})" marker-end="url(#m-${p.type})"/>`;
      hits += `<path class="wx" data-i="${i}" d="${p.d}"/>`;
    });
    svg.querySelector("#wire-layer").innerHTML = out + hits;
    // Labels: beside each line, near the box being pointed at, short, and
    // never on top of each other (labelSpot). Sized after the text is laid out.
    const near = (id) => !!hoverId && (id === hoverId || ancestors(idx, id).includes(hoverId) || ancestors(idx, hoverId).includes(id));
    const layer = svg.querySelector("#wire-layer"), NS = "http://www.w3.org/2000/svg";
    const vb = svg.viewBox.baseVal, bounds = vb && vb.width ? { x: 2, y: 2, w: vb.width - 4, h: vb.height - 4 } : null;
    const placed = [];
    lastPaths.forEach((p, i) => {
      if (!(p.hot || i === hoverLine) || !p.labels.length || !p.mid || i === hoverLine || !p.pts) return;
      const g = document.createElementNS(NS, "g");
      g.setAttribute("class", `wl w-${p.type}`);
      const t = document.createElementNS(NS, "text");
      t.setAttribute("dominant-baseline", "middle");
      t.textContent = labelText(p.labels);
      g.append(t);                       // the whole list is in the line's own tooltip
      layer.insertBefore(g, layer.querySelector(".wx"));
      const bb = t.getBBox(), size = { w: bb.width + 12, h: bb.height + 6 };
      const pts = p.ends && !near(p.ends[0]) && near(p.ends[1]) ? [...p.pts].reverse() : p.pts;
      const r = labelSpot(pts, size, placed, bounds) || labelSpot(pts, size, placed, null) ||
                { x: p.mid.x - size.w / 2, y: p.mid.y - size.h / 2, ...size };
      placed.push(r);
      t.setAttribute("x", r.x + 6); t.setAttribute("y", r.y + r.h / 2);
      const bg = document.createElementNS(NS, "rect");
      bg.setAttribute("x", r.x); bg.setAttribute("y", r.y);
      bg.setAttribute("width", r.w); bg.setAttribute("height", r.h);
      bg.setAttribute("rx", 6);
      g.insertBefore(bg, t);
    });
  }

  /* ---- hovering and clicking a line ---- */
  // A drawn line can stand for several connections in the model (everything
  // between two boxes, or between a box and something out of view). Each has
  // a short note on how and why it flows.
  let hoverLine = null;
  const tip = el("div", "wtip");
  tip.setAttribute("role", "tooltip");
  stage.append(tip);

  function flows(p) {                    // the model connections behind a line, de-duplicated
    const seen = new Set(), out = [];
    for (const e of p.edges || []) {
      const k = `${e.from}>${e.to}`;
      if (!seen.has(k)) { seen.add(k); out.push(e); }
    }
    return out;
  }
  const nodeLabel = (id) => esc(idx.byId.get(id).label);

  function tipHtml(p) {
    const list = flows(p), t = EDGE_TYPES[p.type];
    const shown = list.slice(0, 4).map((e) =>
      `<div class="wt-flow"><b>${nodeLabel(e.from)} → ${nodeLabel(e.to)}</b>${e.label ? ` <span class="wt-lbl">${esc(e.label)}</span>` : ""}` +
      `${e.note ? `<p>${richText(e.note)}</p>` : ""}</div>`).join("");
    const more = list.length > 4 ? `<div class="wt-more">+ ${list.length - 4} more: click the line</div>` : "";
    return `<div class="wt-kind" style="--e:var(--e-${p.type})">${esc(t.label)}</div>${shown}${more}<div class="wt-hint">Click for details</div>`;
  }

  function placeTip(ev) {
    const sr = stage.getBoundingClientRect(), tw = tip.offsetWidth, th = tip.offsetHeight;
    let x = ev.clientX - sr.left + 16, y = ev.clientY - sr.top + 16;
    if (x + tw > sr.width - 8) x = ev.clientX - sr.left - tw - 16;
    if (y + th > sr.height - 8) y = Math.max(8, ev.clientY - sr.top - th - 16);
    tip.style.left = Math.max(8, x) + "px"; tip.style.top = y + "px";
  }

  const wireLayer = svg.querySelector("#wire-layer");
  wireLayer.addEventListener("mousemove", (ev) => {
    const hit = ev.target.closest && ev.target.closest(".wx");
    if (!hit) return;
    const i = +hit.dataset.i;
    if (i !== hoverLine) {
      hoverLine = i;
      tip.innerHTML = tipHtml(lastPaths[i]);
      tip.classList.add("on");
      paint();
    }
    placeTip(ev);
  });
  wireLayer.addEventListener("mouseout", (ev) => {
    if (ev.relatedTarget && ev.relatedTarget.closest && ev.relatedTarget.closest(".wx")) return;
    if (hoverLine == null) return;
    hoverLine = null; tip.classList.remove("on"); paint();
  });
  wireLayer.addEventListener("click", (ev) => {
    const hit = ev.target.closest && ev.target.closest(".wx");
    if (!hit) return;
    ev.stopPropagation();
    tip.classList.remove("on");
    drawConnectionPanel(lastPaths[+hit.dataset.i]);
    document.body.classList.add("sheet-open");
  });

  function drawConnectionPanel(path) {
    const p = $("#panel-body"), t = EDGE_TYPES[path.type];
    const [a, b] = path.ends.map((id) => idx.byId.get(id));
    p.innerHTML = "";
    p.style.setProperty("--c", `var(--e-${path.type})`);
    p.append(el("div", "p-path", "Connection"));
    p.append(el("div", "p-title", `<span class="sw big" style="--c:var(--e-${path.type})">${icon("network")}</span>` +
      `<div><h2>${esc(a.label)} → ${esc(b.label)}</h2><div class="p-kind" style="color:var(--e-${path.type})">${esc(t.label)}</div></div>`));
    const list = flows(path);
    p.append(el("h3", null, list.length > 1 ? `${list.length} flows on this line` : "What flows, and why"));
    for (const e of list) {
      const f = el("div", "p-flow");
      f.innerHTML = `<b>${nodeLabel(e.from)} → ${nodeLabel(e.to)}</b>${e.label ? ` <span class="wt-lbl">${esc(e.label)}</span>` : ""}` +
        (e.note ? `<p>${richText(e.note)}</p>` : "");
      p.append(f);
    }
    p.append(el("h3", null, "Ends"));
    const wrap = el("div", "p-links");
    for (const id of new Set(list.flatMap((e) => [e.from, e.to]))) wrap.append(linkBtn(id, null));
    p.append(wrap);
    $("#panel").scrollTop = 0;
  }

  function mid(a, b) { return { x: (a.x + a.w / 2 + b.x + b.w / 2) / 2, y: (a.y + a.h / 2 + b.y + b.h / 2) / 2 }; }

  const OPPOSITE = { left: "right", right: "left", top: "bottom", bottom: "top" };

  function facing(a, b) {                // which side of box a faces box b
    const dx = (b.x + b.w / 2) - (a.x + a.w / 2), dy = (b.y + b.h / 2) - (a.y + a.h / 2);
    const horiz = Math.abs(dx) / (a.w + b.w + 1) > Math.abs(dy) / (a.h + b.h + 1);
    return horiz ? (dx >= 0 ? "right" : "left") : (dy >= 0 ? "bottom" : "top");
  }

  function port(r, side, off) {          // a point on one side of r, `off` px from its middle
    if (side === "left") return { x: r.x, y: r.y + r.h / 2 + off };
    if (side === "right") return { x: r.x + r.w, y: r.y + r.h / 2 + off };
    if (side === "top") return { x: r.x + r.w / 2 + off, y: r.y };
    return { x: r.x + r.w / 2 + off, y: r.y + r.h };
  }

  /* ---- bits ---- */
  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }

  function icon(kind) {
    const P = {
      hardware: '<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
      network: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18"/>',
      storage: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
      code: '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/>',
      ai: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
      source: '<path d="M3 21h18M5 21V10M19 21V10M9 21v-6h6v6M2 10l10-7 10 7"/>',
      web: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M7 6.5h.01M10 6.5h.01"/>',
      ops: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l3 2M9 2h6"/>',
      people: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/>',
      data: '<path d="M4 4h16v16H4zM4 10h16M4 15h16M10 4v16"/>',
    };
    return `<svg viewBox="0 0 24 24" aria-hidden="true">${P[kind] || P.code}</svg>`;
  }

  /* ---- text size (2026-12-04): one slider scales every font on the page ---- */
  const fsInput = $("#fs");
  const setFs = (v) => {
    const f = Math.min(1.7, Math.max(0.95, Number(v) || 1.12));
    document.documentElement.style.setProperty("--fs", String(f));
    if (fsInput) fsInput.value = String(f);
    return f;
  };
  try { const saved = localStorage.getItem("hiw-fs"); if (saved) setFs(saved); } catch (e) { /* private mode */ }
  let fsFrame = 0;
  if (fsInput) fsInput.addEventListener("input", () => {
    const f = setFs(fsInput.value);
    try { localStorage.setItem("hiw-fs", String(f)); } catch (e) { /* private mode */ }
    cancelAnimationFrame(fsFrame);
    fsFrame = requestAnimationFrame(() => drawWires());     // boxes re-flow; the lines follow
  });

  /* ---- hover text (2026-12-07) ----
   * The browser's own tooltip (the title attribute) ignores the page's text
   * size, so every title on the page is shown in our own tooltip instead,
   * sized with --fs. The text moves from title to data-tip on first hover (and
   * to aria-description, so screen readers still get it). */
  const htip = el("div", "htip");
  htip.setAttribute("role", "tooltip");
  document.body.append(htip);
  let htipFor = null, htipTimer = 0;
  const hideHtip = () => { clearTimeout(htipTimer); htipFor = null; htip.classList.remove("on"); };
  const placeHtip = (x, y) => {
    const w = htip.offsetWidth, h = htip.offsetHeight, W = innerWidth, H = innerHeight;
    let left = x + 14, top = y + 18;
    if (left + w > W - 8) left = Math.max(8, x - w - 14);
    if (top + h > H - 8) top = Math.max(8, y - h - 14);
    htip.style.left = left + "px"; htip.style.top = top + "px";
  };
  document.addEventListener("mouseover", (ev) => {
    const t = ev.target.closest && ev.target.closest("[title], [data-tip]");
    if (!t) { hideHtip(); return; }
    if (t.hasAttribute("title")) {
      t.dataset.tip = t.getAttribute("title");
      if (!t.hasAttribute("aria-label")) t.setAttribute("aria-description", t.dataset.tip);
      t.removeAttribute("title");
    }
    if (t === htipFor) return;
    hideHtip();
    htipFor = t;
    const x = ev.clientX, y = ev.clientY;
    htipTimer = setTimeout(() => {
      if (htipFor !== t || !t.dataset.tip) return;
      htip.textContent = t.dataset.tip;
      htip.classList.add("on");
      placeHtip(x, y);
    }, 350);
  });
  document.addEventListener("mousemove", (ev) => { if (htip.classList.contains("on")) placeHtip(ev.clientX, ev.clientY); });
  document.addEventListener("mouseout", (ev) => {
    if (htipFor && !(ev.relatedTarget && htipFor.contains(ev.relatedTarget))) hideHtip();
  });
  for (const type of ["mousedown", "scroll", "keydown"]) document.addEventListener(type, hideHtip, true);

  /* ---- panel toggle (phones) ---- */
  $("#panel-toggle").addEventListener("click", () => document.body.classList.toggle("sheet-open"));
  stage.addEventListener("click", (ev) => { if (ev.target.closest(".box")) document.body.classList.add("sheet-open"); });

  new ResizeObserver(() => requestAnimationFrame(() => {
    const wasNarrow = stage.dataset.narrow === "1", isNarrow = narrow();
    stage.dataset.narrow = isNarrow ? "1" : "0";
    if (wasNarrow !== isNarrow) drawStage(), markKind();
    drawWires();
  })).observe(stage);

  document.addEventListener("transitionend", (ev) => { if (ev.target.classList && ev.target.classList.contains("box")) drawWires(); });

  lastHash = stateHash(S);
  history.replaceState(null, "", lastHash);
  stage.dataset.narrow = narrow() ? "1" : "0";
  render();
})();
