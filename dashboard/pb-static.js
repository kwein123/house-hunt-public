/*
 * pb-static.js -- the public site's stand-in for Pocketbase (2026-12-01).
 *
 * The public dashboard must not talk to Pocketbase: its API rules allow
 * writes, and its records carry fields that must never leave the house
 * (docs/public-release-review.md). Instead, scripts/export_public_snapshot.py
 * writes an allow-listed copy of each collection to data/<collection>.json,
 * and this file answers the pages' existing Pocketbase-style requests
 * (`/api/collections/<c>/records?filter=&sort=&fields=&page=&perPage=`)
 * from those files, so the pages themselves are unchanged.
 *
 * Only loaded by the public build. The private dashboard never includes it.
 *
 * Filter support is exactly what the pages send: comparisons
 * (= != < <= > >= ~), && || and parentheses, string and number literals.
 * `~` is a case-insensitive "contains", as in Pocketbase.
 */
(function (global) {
  "use strict";

  const MAX_PER_PAGE = 500;          // Pocketbase's own cap; pages already page through
  const datasets = new Map();        // collection -> Promise<object[]>
  const results = new Map();         // "collection|filter|sort" -> object[] (filtered, sorted)

  // snapshot.json lists the collections this build contains; anything else
  // (e.g. the private foreclosure view) is "not found" without a request.
  let manifest = null;
  const published = () => (manifest ||= fetchOriginal("snapshot.json").then((r) => r.json())
    .then((m) => new Set(Object.keys(m.rows || {}))).catch(() => null));

  function load(collection) {
    if (!datasets.has(collection)) {
      datasets.set(collection, published().then((names) => {
        if (names && !names.has(collection)) throw Object.assign(new Error(`no public data for ${collection}`), { status: 404 });
        return fetchOriginal(`data/${encodeURIComponent(collection)}.json`);
      }).then(async (r) => {
        if (!r.ok) throw Object.assign(new Error(`no public data for ${collection}`), { status: 404 });
        const { fields, rows, dicts = {} } = await r.json();
        const lookup = fields.map((f) => dicts[f] || null);   // repeated text stored once
        return rows.map((row) => {
          const o = {};
          for (let i = 0; i < fields.length; i++) o[fields[i]] = lookup[i] ? lookup[i][row[i]] : row[i];
          return o;
        });
      }));
    }
    return datasets.get(collection);
  }

  // ---------------- filter parsing ----------------
  function tokenize(src) {
    const out = [];
    let i = 0;
    while (i < src.length) {
      const c = src[i];
      if (/\s/.test(c)) { i++; continue; }
      if (c === '"' || c === "'") {
        let j = i + 1, s = "";
        while (j < src.length && src[j] !== c) {
          if (src[j] === "\\" && j + 1 < src.length) { s += src[j + 1]; j += 2; } else { s += src[j++]; }
        }
        if (j >= src.length) throw new Error("unterminated string in filter");
        out.push({ t: "val", v: s }); i = j + 1; continue;
      }
      const two = src.slice(i, i + 2);
      if (["&&", "||", ">=", "<=", "!="].includes(two)) { out.push({ t: "op", v: two }); i += 2; continue; }
      if ("=<>~()".includes(c)) { out.push({ t: "op", v: c }); i++; continue; }
      const m = /^-?\d+(\.\d+)?([eE]-?\d+)?/.exec(src.slice(i));
      if (m) { out.push({ t: "val", v: Number(m[0]) }); i += m[0].length; continue; }
      const id = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(src.slice(i));
      if (id) {
        const w = id[0];
        out.push(w === "true" ? { t: "val", v: true } : w === "false" ? { t: "val", v: false }
          : w === "null" ? { t: "val", v: null } : { t: "id", v: w });
        i += w.length; continue;
      }
      throw new Error(`unsupported filter syntax near "${src.slice(i, i + 12)}"`);
    }
    return out;
  }

  // expr := and ( "||" and )* ; and := atom ( "&&" atom )* ; atom := "(" expr ")" | operand op operand
  function parse(src) {
    const tk = tokenize(src);
    let p = 0;
    const peek = () => tk[p];
    const take = (v) => {
      const t = tk[p];
      if (!t || (v && t.v !== v)) throw new Error(`filter: expected ${v || "token"}`);
      p++; return t;
    };
    function operand() {
      const t = take();
      if (t.t === "id") return (r) => r[t.v];
      if (t.t === "val") return () => t.v;
      throw new Error("filter: expected a field or value");
    }
    function atom() {
      if (peek() && peek().v === "(") { take("("); const e = expr(); take(")"); return e; }
      const a = operand(), op = take().v, b = operand();
      return (r) => compare(a(r), op, b(r));
    }
    function and() {
      let e = atom();
      while (peek() && peek().v === "&&") { take(); const l = e, rr = atom(); e = (r) => l(r) && rr(r); }
      return e;
    }
    function expr() {
      let e = and();
      while (peek() && peek().v === "||") { take(); const l = e, rr = and(); e = (r) => l(r) || rr(r); }
      return e;
    }
    const e = expr();
    if (p !== tk.length) throw new Error("filter: unexpected trailing input");
    return e;
  }

  function compare(a, op, b) {
    if (op === "~") return String(a ?? "").toLowerCase().includes(String(b ?? "").toLowerCase());
    // Pocketbase stores an unset number as 0 and an unset text as "", so a
    // null on one side compares like that zero value.
    if (typeof b === "number" && (a == null || a === "")) a = 0;
    if (typeof a === "number" && (b == null || b === "")) b = 0;
    switch (op) {
      case "=": return a === b || (a == null && b === "") || (a === "" && b == null);
      case "!=": return !compare(a, "=", b);
      case "<": return a < b;
      case "<=": return a <= b;
      case ">": return a > b;
      case ">=": return a >= b;
    }
    throw new Error(`filter: unsupported operator ${op}`);
  }

  function sorter(spec) {
    const keys = String(spec || "").split(",").map((s) => s.trim()).filter(Boolean)
      .map((k) => (k.startsWith("-") ? { f: k.slice(1), d: -1 } : { f: k.replace(/^\+/, ""), d: 1 }));
    return (x, y) => {
      for (const { f, d } of keys) {
        const a = x[f], b = y[f];
        if (a === b) continue;
        if (a == null) return -d;
        if (b == null) return d;
        return (a < b ? -1 : 1) * d;
      }
      return 0;
    };
  }

  async function query(collection, params) {
    const filter = params.get("filter") || "";
    const sort = params.get("sort") || "";
    const key = `${collection}|${filter}|${sort}`;
    let rows = results.get(key);
    if (!rows) {
      const all = await load(collection);
      rows = filter ? all.filter(parse(filter)) : all.slice();
      if (sort) rows.sort(sorter(sort));
      results.set(key, rows);
    }
    const perPage = Math.max(1, Math.min(MAX_PER_PAGE, Number(params.get("perPage")) || 30));
    const page = Math.max(1, Number(params.get("page")) || 1);
    const fields = (params.get("fields") || "").split(",").map((s) => s.trim()).filter(Boolean);
    const slice = rows.slice((page - 1) * perPage, page * perPage)
      .map((r) => (fields.length ? Object.fromEntries(fields.map((f) => [f, r[f]])) : { ...r }));
    return { page, perPage, totalItems: rows.length, totalPages: Math.max(1, Math.ceil(rows.length / perPage)), items: slice };
  }

  const API = /\/api\/collections\/([A-Za-z0-9_]+)\/records(?:\?(.*))?$/;
  const fetchOriginal = global.fetch ? global.fetch.bind(global) : null;

  async function staticFetch(input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    const m = API.exec(url);
    if (!m) return fetchOriginal(input, init);
    try {
      const body = await query(m[1], new URLSearchParams(m[2] || ""));
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    } catch (err) {
      const status = err.status || 400;
      return new Response(JSON.stringify({ status, message: err.message, data: {} }),
        { status, headers: { "Content-Type": "application/json" } });
    }
  }

  global.PB_STATIC = { parse, compare, sorter, query, tokenize };
  if (global.fetch) global.fetch = staticFetch;
})(typeof window !== "undefined" ? window : globalThis);
