/*
 * bargain-engine.js -- shared logic for the demo pages (shortlist, wizard,
 * explore, compare) plus demos.html and valuation.html.
 *
 * 2026-09-19 addendum: added Estimated Market Value -- see
 * docs/adr/0007-bargain-score-explainable-and-extensible.md's addendum of
 * the same date. The owner caught a house assessed at $3,400 against
 * a $485,000 2018 sale -- a corrupted assessed_value that would have
 * silently made this house look like the best "bargain" in the dataset.
 * Rather than patch that one record, this adds a general, three-signal
 * estimate (sale history adjusted for appreciation, assessed value
 * corrected by an EMPIRICALLY-derived ratio rather than an assumed one,
 * and a comp-based fallback) that also, as a side effect of blending
 * signals, flags a record whose own assessed value disagrees wildly with
 * its own sale history -- which is exactly what that house was.
 * See CONTEXT.md's "Confirmed data quirks" log for the specific incident.
 */
(function (global) {
  "use strict";

  const POCKETBASE_URL = "";
  const PAGE_SIZE = 500;
  const MIN_COMP_GROUP_SIZE = 5;
  const DISTANCE_BUCKET_MILES = 2;
  const CATEGORIES = [
    "crime", "permit", "tax", "sale", "zoning", "development", "environment", "other",
  ];

  // ------------------------------------------------------------------
  // Missing-vs-zero, reused unchanged from dashboard/index.html's rule.
  // ------------------------------------------------------------------
  function isMissing(v) { return v == null || v === 0; }
  function isMissingStr(v) { return v == null || v === ""; }

  // ------------------------------------------------------------------
  // Fetching (unchanged from the first version of this file).
  // ------------------------------------------------------------------
  async function fetchCollection(collection, filter, sort) {
    let page = 1, totalPages = 1;
    const items = [];
    do {
      let url = `${POCKETBASE_URL}/api/collections/${collection}/records?perPage=${PAGE_SIZE}&page=${page}`;
      if (sort) url += `&sort=${encodeURIComponent(sort)}`;
      if (filter) url += `&filter=${encodeURIComponent(filter)}`;
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching ${collection}`);
      const data = await resp.json();
      items.push(...(data.items || []));
      totalPages = data.totalPages || 1;
      page += 1;
    } while (page <= totalPages);
    return items;
  }

  async function fetchAddresses(scopeMiles, onProgress) {
    const filter = scopeMiles != null ? `distance_mi<=${scopeMiles}` : "";
    let page = 1, totalPages = 1;
    const items = [];
    do {
      let url = `${POCKETBASE_URL}/api/collections/realestate_addresses/records?perPage=${PAGE_SIZE}&page=${page}&sort=full_address`;
      if (filter) url += `&filter=${encodeURIComponent(filter)}`;
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status} loading addresses`);
      const data = await resp.json();
      items.push(...(data.items || []));
      totalPages = data.totalPages || 1;
      if (onProgress) onProgress(items.length, totalPages);
      page += 1;
    } while (page <= totalPages);
    return items;
  }

  async function fetchFindingsForParcels(parcelIds, onProgress) {
    const map = new Map();
    const ids = parcelIds.filter(Boolean);
    const BATCH = 40;
    for (let i = 0; i < ids.length; i += BATCH) {
      const batch = ids.slice(i, i + BATCH);
      const filter = batch.map((id) => `parcel_id="${String(id).replace(/"/g, '\\"')}"`).join("||");
      const rows = await fetchCollection("address_news", filter);
      for (const row of rows) {
        if (!map.has(row.parcel_id)) map.set(row.parcel_id, []);
        map.get(row.parcel_id).push(row);
      }
      if (onProgress) onProgress(Math.min(i + BATCH, ids.length), ids.length);
    }
    return map;
  }

  // ------------------------------------------------------------------
  // Comparable Address Records (unchanged grouping logic).
  // ------------------------------------------------------------------
  function distanceBucket(rec) {
    const d = rec.distance_mi;
    if (d == null) return null;
    return Math.floor(d / DISTANCE_BUCKET_MILES);
  }
  function compKey(rec, useBeds) {
    const bucket = distanceBucket(rec);
    if (bucket == null) return null;
    const type = rec.property_type || "unknown_type";
    const bedsPart = useBeds ? `beds${rec.beds}` : "anybeds";
    return `${type}|${bedsPart}|d${bucket}`;
  }
  function buildCompIndex(records) {
    const withBeds = new Map();
    const withoutBeds = new Map();
    for (const rec of records) {
      if (isMissing(rec.assessed_value)) continue;
      const kNoBeds = compKey(rec, false);
      if (kNoBeds) {
        if (!withoutBeds.has(kNoBeds)) withoutBeds.set(kNoBeds, []);
        withoutBeds.get(kNoBeds).push(rec);
      }
      if (!isMissing(rec.beds)) {
        const kBeds = compKey(rec, true);
        if (kBeds) {
          if (!withBeds.has(kBeds)) withBeds.set(kBeds, []);
          withBeds.get(kBeds).push(rec);
        }
      }
    }
    return { withBeds, withoutBeds };
  }
  function median(values) {
    const sorted = values.slice().sort((a, b) => a - b);
    const n = sorted.length;
    if (!n) return null;
    const mid = Math.floor(n / 2);
    return n % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }
  function findCompGroup(rec, compIndex) {
    if (!isMissing(rec.beds)) {
      const key = compKey(rec, true);
      const group = key ? compIndex.withBeds.get(key) : null;
      if (group && group.length >= MIN_COMP_GROUP_SIZE) return { group, usedBeds: true };
    }
    const fallbackKey = compKey(rec, false);
    const fallbackGroup = fallbackKey ? compIndex.withoutBeds.get(fallbackKey) : null;
    if (fallbackGroup && fallbackGroup.length >= MIN_COMP_GROUP_SIZE) {
      return { group: fallbackGroup, usedBeds: false };
    }
    return null;
  }

  // ------------------------------------------------------------------
  // Valuation settings -- user-tunable, persisted in localStorage so the
  // separate valuation.html page can feed all four demo pages without a
  // backend. Decision, and why localStorage rather than (say) a URL
  // param: settings should survive between visits without being copied
  // by hand into every page's link, and this project has no session or
  // account system to hang a "current settings" concept off of instead.
  // The real cost, worth stating rather than discovering later: it's
  // per-browser, not shared between devices, and invisible if browser
  // data is cleared -- acceptable for a personal tool, not something to
  // build a second page's worth of infrastructure around fixing.
  // ------------------------------------------------------------------
  const SETTINGS_KEY = "bargainValuationSettings.v1";
  const DEFAULT_SETTINGS = {
    // Annual rate applied to last_sale_price to bring an old sale to
    // today's dollars. This is a regional HOME-PRICE appreciation rate,
    // not general CPI inflation -- the two diverge a lot, and DataQuick's
    // "Inflated Sale Price Model" (see valuation.html's own explanation)
    // is explicit that price-index change is the right adjustment, not
    // inflation. 4% is a commonly-cited long-run US average, offered as a
    // starting point to adjust, not a researched figure for this specific
    // county.
    appreciationRate: 0.04,
    // null = auto-compute from whatever's loaded (see computeAssessmentRatio).
    // Set only if you have a real reason to distrust the auto-computed one.
    assessmentRatioOverride: null,
  };
  function getValuationSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return Object.assign({}, DEFAULT_SETTINGS);
      return Object.assign({}, DEFAULT_SETTINGS, JSON.parse(raw));
    } catch (e) {
      return Object.assign({}, DEFAULT_SETTINGS);
    }
  }
  function setValuationSettings(patch) {
    const merged = Object.assign({}, getValuationSettings(), patch);
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged)); } catch (e) { /* ignore */ }
    return merged;
  }

  function yearsSince(dateStr) {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return null;
    const years = (Date.now() - d.getTime()) / (365.25 * 24 * 3600 * 1000);
    return years >= 0 ? years : null;
  }

  // Signal 1: DataQuick's "Inflated Sale Price Model" -- last sale price,
  // carried forward at the user's chosen appreciation rate. Depends on
  // nothing but the record's own sale history, so it is immune to a
  // corrupted assessed_value by construction.
  function saleBasedEstimate(rec, settings) {
    if (isMissing(rec.last_sale_price) || !rec.last_sale_date) return null;
    const years = yearsSince(rec.last_sale_date);
    if (years == null) return null;
    return rec.last_sale_price * Math.pow(1 + settings.appreciationRate, years);
  }

  // Signal 2's calibration: DataQuick's "Tax Assessed Value Model" corrects
  // assessed value by the RATIO between assessed value and true (sale-
  // based) value, derived empirically from records that have both --
  // rather than assuming a statutory ratio, which varies by jurisdiction
  // and would need verifying county law to get right. Sanity-bounded so a
  // record as broken as the $3,400 one (ratio near 0.007) can't drag
  // the very ratio meant to catch it.
  const RATIO_SANITY_MIN = 0.05, RATIO_SANITY_MAX = 5, MIN_RATIO_SAMPLE = 20, FALLBACK_RATIO = 1.0;
  function computeAssessmentRatio(records, settings) {
    if (settings.assessmentRatioOverride != null) {
      return { ratio: settings.assessmentRatioOverride, sampleSize: null, overridden: true, insufficientSample: false };
    }
    const ratios = [];
    for (const rec of records) {
      if (isMissing(rec.assessed_value) || rec.assessed_value < ASSESSED_FLOOR) continue;
      // Real sales only, and recent enough that carrying them forward at a
      // flat rate is still a fair guess (2026-09-23: a $1 deed transfer on
      // one house's $1 transfer showed nominal sales must never calibrate anything).
      if (isMissing(rec.last_sale_price) || rec.last_sale_price < NOMINAL_SALE_FLOOR) continue;
      if (rec.last_sale_conveyance && rec.last_sale_conveyance !== "1") continue;
      const age = yearsSince(rec.last_sale_date);
      if (age == null || age > RATIO_MAX_SALE_AGE_YEARS) continue;
      const sale = saleBasedEstimate(rec, settings);
      if (sale == null || sale <= 0) continue;
      const r = rec.assessed_value / sale;
      if (r >= RATIO_SANITY_MIN && r <= RATIO_SANITY_MAX) ratios.push(r);
    }
    if (ratios.length < MIN_RATIO_SAMPLE) {
      return { ratio: FALLBACK_RATIO, sampleSize: ratios.length, overridden: false, insufficientSample: true };
    }
    return { ratio: median(ratios), sampleSize: ratios.length, overridden: false, insufficientSample: false };
  }

  // ---- Which numbers count as evidence (2026-09-23) ----
  // The owner found one house valued at ~$126K because its last "sale"
  // was a $1 deed transfer -- family, trust or spouse transfers that
  // appraisers call non-arm's-length and never use as value evidence. And
  // the old divergence check then threw out its good $361,800 assessment,
  // because it always assumed the ASSESSMENT was the broken side (true for
  // the $3,400 house, false here). Now each number must first be plausible
  // on its own, and a genuine disagreement is settled by the comps.
  const NOMINAL_SALE_FLOOR = 10000;      // below this, not a market sale
  const NOMINAL_SALE_FRACTION = 1 / RATIO_SANITY_MAX; // < 20% of assessment-implied value
  const ASSESSED_FLOOR = 10000;          // catches $3,400-style assessment errors
  const RATIO_MAX_SALE_AGE_YEARS = 10;
  const DIVERGENCE_FACTOR = 2.5;

  // The comparables' median, for one house, leaving that house out
  // (2026-12-01). It used to filter, map and SORT the ~900-house group for
  // every house, twice -- 14 s for 16,041 houses on each Shortlist change.
  // Now each group's values are sorted once (per ratio) and the median
  // "without this house" is read straight off the sorted list. Same
  // numbers as before, to the cent.
  const _groupSorted = new WeakMap();      // group array -> { ratio, sorted, members }
  function compStatsExcluding(rec, group, ratio) {
    let c = _groupSorted.get(group);
    if (!c || c.ratio !== ratio) {
      const usable = group.filter((r) => !isMissing(r.assessed_value) && r.assessed_value >= ASSESSED_FLOOR);
      c = { ratio, sorted: usable.map((r) => r.assessed_value / ratio).sort((a, b) => a - b), members: new Set(usable) };
      _groupSorted.set(group, c);
    }
    const v = c.sorted;
    let skip = -1;                         // index of this house's own value, if it is in the group
    if (c.members.has(rec)) {
      const x = rec.assessed_value / ratio;
      let lo = 0, hi = v.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (v[mid] < x) lo = mid + 1; else hi = mid; }
      skip = lo;
    }
    const n = v.length - (skip >= 0 ? 1 : 0);
    if (!n) return { count: 0, median: null };
    const at = (i) => v[skip >= 0 && i >= skip ? i + 1 : i];
    const median = n % 2 ? at((n - 1) / 2) : (at(n / 2 - 1) + at(n / 2)) / 2;
    return { count: n, median };
  }

  // Signal 3: comparable Address Records' own assessed-based estimates
  // (not their full blended estimate -- deliberately non-recursive, so
  // this never needs to resolve a cycle of "your value depends on my
  // value depends on yours").
  function estimateMarketValue(rec, ratioInfo, compIndex, settings) {
    const explanation = [];
    const saleDate = String(rec.last_sale_date || "").slice(0, 10);

    let assessed = null, flaggedAssessed = false;
    if (!isMissing(rec.assessed_value)) {
      if (rec.assessed_value < ASSESSED_FLOOR) {
        flaggedAssessed = true;
        explanation.push(`Assessed value ${fmtMoney(rec.assessed_value)} is too low to be a real house ` +
          `assessment, so it was not used. Worth checking this record at the source.`);
      } else {
        assessed = rec.assessed_value / ratioInfo.ratio;
      }
    }

    let sale = null, nominalSale = false;
    // Maryland's own arm's-length code comes first (2026-09-23): only code 1
    // (arm's-length, improved) is a usable single-house price. The price
    // rules below are the fallback for records with no code on file.
    const CONVEYANCE_NOT_USABLE = {
      "2": "was recorded as the sale of vacant land, before this house existed",
      "3": "covered several parcels at once, so its price isn't this house's price",
      "4": "was recorded by the county as a non-arm's-length transfer (for example a foreclosure, gift or auction)",
    };
    const code = rec.last_sale_conveyance || "";
    if (!isMissing(rec.last_sale_price) && rec.last_sale_date && CONVEYANCE_NOT_USABLE[code]) {
      nominalSale = true;
      explanation.push(`The last transfer (${fmtMoney(rec.last_sale_price)} on ${saleDate}) ` +
        `${CONVEYANCE_NOT_USABLE[code]}, so it was not used as evidence of value.`);
    } else if (!isMissing(rec.last_sale_price) && rec.last_sale_date) {
      const today = saleBasedEstimate(rec, settings);
      if (rec.last_sale_price < NOMINAL_SALE_FLOOR ||
          (today != null && assessed != null && today < assessed * NOMINAL_SALE_FRACTION)) {
        nominalSale = true;
        explanation.push(`The last recorded transfer (${fmtMoney(rec.last_sale_price)} on ${saleDate}) ` +
          `looks like a non-market transfer — for example between family members or into a trust — ` +
          `so it was not used as evidence of value.`);
      } else {
        sale = today;
      }
    }

    let comp = null;
    const found = findCompGroup(rec, compIndex);
    if (found) {
      const cs = compStatsExcluding(rec, found.group, ratioInfo.ratio);
      if (cs.count >= MIN_COMP_GROUP_SIZE - 1) comp = cs.median;
    }

    // Both plausible but still far apart: let the neighbours decide which
    // to drop, instead of assuming. No comps -> keep both, say so.
    let flaggedSale = false, uncertain = false;
    if (sale != null && assessed != null &&
        (assessed / sale > DIVERGENCE_FACTOR || sale / assessed > DIVERGENCE_FACTOR)) {
      if (comp != null) {
        const off = (v) => Math.abs(Math.log(v / comp));
        if (off(sale) > off(assessed)) {
          flaggedSale = true;
          explanation.push(`The last sale (${fmtMoney(rec.last_sale_price)} on ${saleDate}) is far out of line ` +
            `with both this house's assessment and its neighbours, so it was not used.`);
          sale = null;
        } else {
          flaggedAssessed = true;
          explanation.push(`Assessed value ${fmtMoney(rec.assessed_value)} is far out of line with both this ` +
            `house's own sale history and its neighbours, so it was not used. Worth checking at the source.`);
          assessed = null;
        }
      } else {
        uncertain = true;
        explanation.push(`This house's sale price and assessment disagree sharply and there are no comparable ` +
          `houses to settle it, so the estimate below blends both and is uncertain.`);
      }
    }

    const parts = [];
    if (sale != null) parts.push({ value: sale, weight: 3 });
    if (assessed != null) parts.push({ value: assessed, weight: 2 });
    if (comp != null) parts.push({ value: comp, weight: 1 });

    if (sale != null) {
      const years = yearsSince(rec.last_sale_date);
      explanation.push(
        `Last sold for ${fmtMoney(rec.last_sale_price)} on ${saleDate} — ` +
          `${fmtMoney(sale)} in today's dollars at ${fmtPct(settings.appreciationRate)}/year over ${years.toFixed(1)} years.`
      );
    }
    if (assessed != null) {
      explanation.push(
        `Assessed at ${fmtMoney(rec.assessed_value)}, implying ${fmtMoney(assessed)} at this area's typical ` +
          `assessed-to-market ratio (${ratioInfo.ratio.toFixed(3)})` +
          (ratioInfo.overridden ? " (set manually on the Valuation page)."
            : ratioInfo.insufficientSample ? " (too few recent sales to calibrate -- using 1:1, see Valuation page)."
            : ` (calibrated from ${ratioInfo.sampleSize} recent sales).`)
      );
    }
    if (comp != null) {
      explanation.push(`Comparable houses nearby imply around ${fmtMoney(comp)}.`);
    }

    const meta = { flaggedAssessed, flaggedSale, nominalSale, uncertain, sale, assessed, comp };
    if (!parts.length) {
      return { value: null, ...meta,
        explanation: explanation.length ? explanation : ["Not enough data on file to estimate a market value for this house yet."] };
    }
    const totalWeight = parts.reduce((s, p) => s + p.weight, 0);
    const value = parts.reduce((s, p) => s + p.value * p.weight, 0) / totalWeight;
    return { value, ...meta, explanation };
  }

  // ------------------------------------------------------------------
  // Bargain Score -- now anchored on Estimated Market Value rather than
  // raw assessed_value, so a corrupted assessed_value no longer corrupts
  // the score (ADR 0007 + its 2026-09-19 addendum).
  // ------------------------------------------------------------------
  function bargainScore(rec, compIndex, ratioInfo, settings) {
    const estimate = estimateMarketValue(rec, ratioInfo, compIndex, settings);
    if (estimate.value == null) {
      return { score: null, reason: estimate.explanation[0], compGroupSize: 0, explanation: [], estimate };
    }
    const found = findCompGroup(rec, compIndex);
    if (!found) {
      return { score: null, reason: "Not enough comparable houses nearby yet to judge value against.", compGroupSize: 0, explanation: estimate.explanation, estimate };
    }
    const cs = compStatsExcluding(rec, found.group, ratioInfo.ratio);
    if (cs.count < MIN_COMP_GROUP_SIZE - 1) {
      return { score: null, reason: "Not enough comparable houses nearby yet to judge value against.", compGroupSize: cs.count, explanation: estimate.explanation, estimate };
    }

    const compMedian = cs.median;
    const belowCompPct = (compMedian - estimate.value) / compMedian;
    let score = belowCompPct * 100;

    const explanation = estimate.explanation.slice();
    explanation.push(
      `Estimated market value ${fmtMoney(estimate.value)} is ${Math.abs(Math.round(belowCompPct * 100))}% ` +
        `${belowCompPct >= 0 ? "below" : "above"} the ${fmtMoney(compMedian)} typical estimated value for ` +
        `${cs.count} comparable house(s) ${found.usedBeds ? "with the same bed count " : ""}nearby.`
    );

    let listingPct = null;
    if (!isMissing(rec.list_price)) {
      listingPct = (estimate.value - rec.list_price) / estimate.value;
      score += listingPct * 100 * 0.5;
      explanation.push(
        `Listed at ${fmtMoney(rec.list_price)}, ${Math.abs(Math.round(listingPct * 100))}% ` +
          `${listingPct > 0 ? "below" : "above"} its estimated market value.`
      );
    }

    return { score, reason: null, compGroupSize: cs.count, usedBeds: found.usedBeds, estimate, listingPct, explanation };
  }

  function rankByBargain(records, compIndex, ratioInfo, settings) {
    return records
      .map((rec) => ({ rec, bargain: bargainScore(rec, compIndex, ratioInfo, settings) }))
      .filter((x) => x.bargain.score != null)
      .sort((a, b) => b.bargain.score - a.bargain.score);
  }

  // ------------------------------------------------------------------
  // Estimated bedrooms (2026-09-27, ADR 0013). ~60% of houses have no
  // confirmed count from any source we may use; for those, beds_est is the
  // most common count among the 12 most similar houses that have one. It
  // lives in its own field and is ALWAYS shown marked ("~3 est."), with its
  // basis and measured accuracy on hover. Filters and the Match Score use a
  // confirmed count first, then the estimate if the viewer allows it (one
  // switch, on by default). Comparable-house groups never use estimates:
  // an estimate must not become evidence for another estimate.
  // ------------------------------------------------------------------
  const BEDS_EST_KEY = "useBedEstimates.v1";
  function getUseBedEstimates() {
    try { return localStorage.getItem(BEDS_EST_KEY) !== "0"; } catch (e) { return true; }
  }
  function setUseBedEstimates(on) {
    try { localStorage.setItem(BEDS_EST_KEY, on ? "1" : "0"); } catch (e) { /* ignore */ }
  }
  let bedsAccuracy = null;       // dashboard/beds_estimate_accuracy.json, measured on held-out houses
  const bedsAccuracyReady = typeof fetch !== "function" ? Promise.resolve(null)
    : fetch("beds_estimate_accuracy.json").then((r) => r.ok ? r.json() : null)
      .then((j) => { bedsAccuracy = j; return j; }).catch(() => null);
  function agreementBand(a) {
    return a >= 0.75 ? "high (>=75% agree)" : a >= 0.5 ? "medium (50-74%)" : "low (<50%)";
  }
  // {n, estimated, agreement, basis} or null. useEst defaults to the viewer's setting.
  function bedsValue(rec, useEst = getUseBedEstimates()) {
    if (!isMissing(rec.beds)) return { n: rec.beds, estimated: false };
    if (useEst && !isMissing(rec.beds_est)) {
      return { n: rec.beds_est, estimated: true, agreement: rec.beds_est_agreement, basis: rec.beds_est_basis || "" };
    }
    return null;
  }
  function bedsTitle(v) {
    const band = bedsAccuracy && bedsAccuracy.by_agreement && bedsAccuracy.by_agreement[agreementBand(v.agreement)];
    return `Estimated, not confirmed. ${v.basis}.` +
      (band ? ` Estimates like this (${agreementBand(v.agreement)}) were exactly right ${Math.round(band.exact * 100)}% of the time when tested on ${band.houses} houses with known counts.` : "");
  }
  // Display: a confirmed count plainly, an estimate always marked. Always
  // shows an estimate when one exists, whatever the filter setting.
  function bedsHtml(rec) {
    const v = bedsValue(rec, true);
    if (!v) return "\u2013";
    if (!v.estimated) return fmtInt(v.n);
    return `<span class="be-est" title="${escapeHtml(bedsTitle(v))}">~${fmtInt(v.n)}<sup>est.</sup></span>`;
  }
  // Compare-page rows for the public-record fields (ADR 0013). Missing is
  // shown as "not checked", never as "no".
  function publicRecordRows() {
    const txt = (v) => isMissingStr(v) ? "not checked" : escapeHtml(v);
    return [
      { label: "Flood zone (FEMA)", tip: "floodZone", fn: (r) => isMissingStr(r.flood_zone) ? "not mapped / not checked"
          : `${escapeHtml(r.flood_zone)}${r.flood_sfha === "yes" ? " — <b>Special Flood Hazard Area</b>" : ""}` },
      { label: "Garage (assessor)", tip: "garageType", fn: (r) => txt(r.garage_type) +
          (!isMissing(r.garage_sqft) ? `, ${fmtInt(r.garage_sqft)} sq ft` : "") },
      { label: "Porch, deck, patio", fn: (r) => txt(r.outdoor_spaces) },
      { label: "Historic site", tip: "historicSite", fn: (r) => r.historic_site === "yes" ? "<b>Yes</b>" : r.historic_site === "no" ? "No" : "not checked" },
    ];
  }
  (function injectEstimateStyle() {
    if (typeof document === "undefined" || !document.head) return;
    const st = document.createElement("style");
    st.textContent = ".be-est{font-style:italic;border-bottom:1px dashed currentColor;cursor:help;opacity:.85}" +
      ".be-est sup{font-size:.62em;font-style:normal;letter-spacing:.02em;margin-left:1px;opacity:.9}";
    document.head.appendChild(st);
  })();

  // ------------------------------------------------------------------
  // Filters -- hard gates, upstream of scoring. Price now prefers a live
  // list_price (the most concrete number for "can I afford this"),
  // falling back to Estimated Market Value instead of raw assessed_value.
  // ------------------------------------------------------------------
  // Homes only, by default (2026-12-01). The inventory is every parcel in
  // three zips, so warehouses, shops and churches were topping the Shortlist
  // on size and value. Property type alone can't tell: real houses are filed
  // as Exempt, Commercial/Residential and even Commercial, and two churches
  // and a school are filed as Residential. The building style can: every
  // dwelling's style is a story count ("STRY 2 Story With Basement",
  // "STRY Split Foyer", "1.5 Story ...") or a condominium. Records with no
  // style fall back to the residential types.
  const HOME_TYPES = new Set(["Residential (R)", "Town House (TH)", "Residential Condominium (U)"]);
  function isHome(rec) {
    const style = String(rec.building_style || "").trim();
    if (style) return /^STRY\b/.test(style) || /^HOUSING Condominium\b/.test(style) || /^\d+(?:\.\d|\s+1\/2)?\s+Story\b/i.test(style);
    return HOME_TYPES.has(rec.property_type);
  }

  // ---------------- foreclosure filings: PRIVATE view (2026-12-01) ----------------
  // Exact filings matched to houses live in `foreclosure_filings`, which the
  // public snapshot never contains: there the request 404s and every page
  // behaves as if the feature did not exist (null = "not available here").
  async function fetchForeclosures(parcelId) {
    try {
      const filter = parcelId ? `parcel_id="${String(parcelId).replace(/"/g, "")}"` : 'parcel_id!=""';
      const rows = await fetchAllPages("foreclosure_filings", {
        filter, sort: "-filed_on", fields: "parcel_id,filed_on,filed_address,match_method",
      });
      const map = new Map();
      for (const r of rows) {
        const list = map.get(r.parcel_id) || [];
        list.push({ date: String(r.filed_on || "").slice(0, 10), address: r.filed_address, method: r.match_method });
        map.set(r.parcel_id, list);
      }
      // Newest first. Pages arrive in parallel, so the server's sort order is
      // not kept across them (found 2026-12-01: 2018 listed before 2020).
      for (const list of map.values()) list.sort((a, b) => b.date.localeCompare(a.date));
      return map;
    } catch (e) {
      return null;
    }
  }
  // Group a house's filings into cases (2026-12-01). The county's dataset is
  // reports "of foreclosed properties", one row per report: about 1 in 5
  // repeats at an address comes within 14 days of the last (the same case
  // reported again, often with a corrected field), while most are months or
  // years apart (a new case). Filings within CASE_GAP_DAYS join one case,
  // dated by its first report.
  const CASE_GAP_DAYS = 30;
  function foreclosureCases(filings) {
    const asc = (filings || []).map((f) => f.date).filter(Boolean).sort();
    const cases = [];
    for (const d of asc) {
      const last = cases[cases.length - 1];
      if (last && (Date.parse(d) - Date.parse(last.reports[last.reports.length - 1])) / 864e5 <= CASE_GAP_DAYS) last.reports.push(d);
      else cases.push({ date: d, reports: [d] });
    }
    return cases.reverse();                                  // newest case first
  }
  function foreclosureCaseText(c) {
    const again = c.reports.slice(1).map((d) => d.slice(5)).join(", ");
    return c.date + (again ? ` (re-reported ${again})` : "");
  }
  function foreclosureSummary(filings) {
    const cases = foreclosureCases(filings);
    if (!cases.length) return "";
    const earlier = cases.slice(1).map((c) => c.date);
    return `${foreclosureCaseText(cases[0])}${earlier.length ? `; earlier case${earlier.length > 1 ? "s" : ""} ${earlier.join(", ")}` : ""}`;
  }
  // RentCast's own value estimate (scripts/rentcast_values.py), next to ours.
  // Private fields: absent on the public site, where this returns "".
  function rentcastValueText(rec, ours) {
    if (isMissing(rec.rentcast_value)) return "";
    const range = !isMissing(rec.rentcast_value_low) && !isMissing(rec.rentcast_value_high)
      ? ` (range ${fmtMoney(rec.rentcast_value_low)}–${fmtMoney(rec.rentcast_value_high)})` : "";
    let cmp = "";
    if (ours != null && ours > 0) {
      const d = (ours - rec.rentcast_value) / rec.rentcast_value;
      cmp = Math.abs(d) < 0.05 ? "; ours agrees within 5%"
        : `; ours is ${Math.abs(Math.round(d * 100))}% ${d > 0 ? "higher" : "lower"}`;
    }
    return `RentCast estimates ${fmtMoney(rec.rentcast_value)}${range}, as of ${rec.rentcast_value_at || "?"}${cmp}.`;
  }
  function attachForeclosures(records, map) {
    for (const r of records) r._foreclosures = map ? (map.get(r.parcel_id) || []) : null;
  }
  function monthsAgoIso(months) {
    const d = new Date();
    d.setMonth(d.getMonth() - months);
    return d.toISOString().slice(0, 10);
  }
  function foreclosureHtml(rec) {
    const fc = rec._foreclosures;
    if (!fc || !fc.length) return "";
    const cases = foreclosureCases(fc);
    const more = cases.length > 1 ? ` (${cases.length - 1} earlier case${cases.length > 2 ? "s" : ""})` : "";
    return `<span class="fc-badge" title="${escapeHtml(foreclosureSummary(fc))}">Foreclosure filed ${escapeHtml(cases[0].date)}${more}${tip("foreclosure")}</span>`;
  }

  function passesFilters(rec, f, ctx) {
    if (!f.includeNonResidential && !isHome(rec)) return false;
    if (f.foreclosureMonths != null) {
      const fc = rec._foreclosures;
      if (!fc || !fc.length) return false;
      if (f.foreclosureMonths > 0 && fc[0].date < monthsAgoIso(f.foreclosureMonths)) return false;
    }
    // The owner, 2026-09-23: scores assumed every house could be bought. With
    // RentCast listings synced (scripts/sync_listings.py), this narrows to
    // houses actually on the market.
    if (f.forSaleOnly && rec.listing_status !== "for_sale") return false;
    if (f.minBeds != null) {
      const v = bedsValue(rec, f.useBedEstimates ?? getUseBedEstimates());
      if (!v) { if (!f.includeUnknownBeds) return false; }
      else if (v.n < f.minBeds) return false;
    }
    if (f.minBaths != null) {
      if (isMissing(rec.baths)) { if (!f.includeUnknownBaths) return false; }
      else if (rec.baths < f.minBaths) return false;
    }
    if (f.priceMin != null || f.priceMax != null) {
      let price = !isMissing(rec.list_price) ? rec.list_price : null;
      if (price == null && ctx) price = estimateMarketValue(rec, ctx.ratioInfo, ctx.compIndex, ctx.settings).value;
      if (isMissing(price)) { if (!f.includeUnknownPrice) return false; }
      else {
        if (f.priceMin != null && price < f.priceMin) return false;
        if (f.priceMax != null && price > f.priceMax) return false;
      }
    }
    if (f.propertyType && rec.property_type !== f.propertyType) return false;
    return true;
  }

  // ------------------------------------------------------------------
  // Tolerance (unchanged from the first version).
  // ------------------------------------------------------------------
  function toleranceCheck(rec, findingsByParcel, t) {
    if (!t || t.maxCount == null) return { active: false, passes: true, unknown: false };
    const checked = rec.news_check_status === "ok" || rec.news_check_status === "nothing_found";
    if (!checked) return { active: true, unknown: true, passes: !!t.includeUnknown, count: null };
    const findings = findingsByParcel.get(rec.parcel_id) || [];
    const qualifying = findings.filter(
      (f) =>
        (!t.categories || t.categories.has(f.category)) &&
        (f.distance_meters == null || f.distance_meters <= t.radiusMeters)
    );
    return { active: true, unknown: false, passes: qualifying.length <= t.maxCount, count: qualifying.length, qualifying };
  }

  // ------------------------------------------------------------------
  // Dirty-bit helper. A button whose action has real latency (a data
  // load, a re-score over thousands of records) shouldn't be clickable
  // when clicking it would recompute the exact same thing -- reported
  // 2026-09-19. `snapshotFn` returns whatever the action's own inputs
  // are; the tracker only needs to notice when that changes.
  // ------------------------------------------------------------------
  function makeDirtyTracker() {
    let lastClean; // undefined until first markClean() -- starts dirty
    return {
      isDirty(snapshot) { return lastClean === undefined || JSON.stringify(snapshot) !== lastClean; },
      markClean(snapshot) { lastClean = JSON.stringify(snapshot); },
      forceDirty() { lastClean = undefined; },
    };
  }

  // ------------------------------------------------------------------
  // Formatting.
  // ------------------------------------------------------------------
  function fmtMoney(v) { return isMissing(v) ? "\u2013" : "$" + Math.round(v).toLocaleString(); }
  function fmtInt(v) { return isMissing(v) ? "\u2013" : Math.round(v).toLocaleString(); }
  function fmtNum(v, d) { return isMissing(v) ? "\u2013" : Number(v).toFixed(d == null ? 1 : d); }
  function fmtPct(v) { return v == null ? "\u2013" : (Math.round(v * 1000) / 10) + "%"; }
  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // ==================================================================
  // 2026-09-23 ADDITIONS -- ADR 0009 (incidents stored once), scoping by
  // distance slider or street, top-N results, the priority-weighted
  // Match Score, and the shared glossary. Everything below is used by
  // every page, which is the reason it lives here and nowhere else.
  // ==================================================================

  const DEFAULT_TOP_N = 20;               // The owner: "no more than about 20 of the best"
  const INCIDENT_LOAD_MARGIN_M = 1000;    // widest radius any page offers
  const FETCH_CONCURRENCY = 5;

  // Pages 2..N fetched in parallel once page 1 reveals totalPages. Loads
  // that were strictly sequential (20 round trips over Tailscale, one after
  // another) now overlap -- the biggest single load-time win available.
  async function fetchAllPages(collection, { filter, sort, fields, onProgress } = {}) {
    const base = `${POCKETBASE_URL}/api/collections/${collection}/records?perPage=${PAGE_SIZE}` +
      (sort ? `&sort=${encodeURIComponent(sort)}` : "") +
      (filter ? `&filter=${encodeURIComponent(filter)}` : "") +
      (fields ? `&fields=${encodeURIComponent(fields)}` : "");
    const getPage = async (p) => {
      const resp = await fetch(`${base}&page=${p}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status} loading ${collection}`);
      return resp.json();
    };
    const first = await getPage(1);
    const items = [...(first.items || [])];
    const total = first.totalPages || 1;
    if (onProgress) onProgress(items.length, first.totalItems || items.length);
    let next = 2;
    const worker = async () => {
      while (next <= total) {
        const p = next++;
        const data = await getPage(p);
        items.push(...(data.items || []));
        if (onProgress) onProgress(items.length, first.totalItems || items.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(FETCH_CONCURRENCY, Math.max(0, total - 1)) }, worker));
    return items;
  }

  // ---------------- scope: distance slider + street ----------------
  function scopeFilter(scope) {
    const parts = [];
    if (scope && scope.maxMiles != null) parts.push(`distance_mi<=${Number(scope.maxMiles)}`);
    if (scope && scope.street) parts.push(`street="${String(scope.street).replace(/"/g, "")}"`);
    return parts.join(" && ");
  }

  const _streetCache = new Map();
  async function fetchStreets(maxMiles) {
    const key = maxMiles == null ? "all" : String(maxMiles);
    if (_streetCache.has(key)) return _streetCache.get(key);
    const rows = await fetchAllPages("realestate_addresses", {
      filter: scopeFilter({ maxMiles }), fields: "street",
    });
    const counts = new Map();
    for (const r of rows) {
      const s = (r.street || "").trim();
      if (s) counts.set(s, (counts.get(s) || 0) + 1);
    }
    const list = [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, count }));
    _streetCache.set(key, list);
    return list;
  }

  async function fetchAddressesScoped(scope, onProgress) {
    return fetchAllPages("realestate_addresses", {
      filter: scopeFilter(scope), sort: "full_address", onProgress,
    });
  }

  // ---------------- incidents (ADR 0009) ----------------
  // Stored once in `area_incidents`; "what is near this house" is computed
  // here. A grid index keeps each lookup to the few cells a circle touches,
  // so thousands of houses x thousands of incidents stays in milliseconds.
  const CELL_DEG = 0.003;          // ~330 m north-south

  function metersBetween(lat1, lon1, lat2, lon2) {
    // Equirectangular: under 0.1% error at these distances, ~10x cheaper
    // than haversine, which matters inside a loop over every candidate.
    const x = (lon2 - lon1) * Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
    const y = lat2 - lat1;
    return Math.sqrt(x * x + y * y) * 111320;
  }

  // Which incidents count toward numbers compared ACROSS areas: Match Score,
  // incident filters, the 250 m / 500 m counts (2026-09-26, ADR 0011
  // addendum). A type counts only if the county published it at that date,
  // one rule for every source -- so Cheverly's fuller log (fraud,
  // trespassing, suspicious persons...) is shown on a house's Incidents
  // page but never makes the town look worse than neighbours whose police
  // publish less. Vandalism: the county's archive has it until July 2023,
  // its current feed does not. Mirrors cheverly_newsletter.comparable().
  const COUNTY_TYPES = new Set([
    "ACCIDENT", "ACCIDENT WITH IMPOUND", "ASSAULT", "ASSAULT, SHOOTING", "ASSAULT, WEAPON",
    "AUTO, STOLEN", "AUTO, STOLEN & RECOVERED", "B & E, COMMERCIAL", "B & E, OTHER",
    "B & E, RESIDENTIAL", "HOMICIDE", "ROBBERY, COMMERCIAL", "ROBBERY, OTHER", "ROBBERY, RESIDENTIAL",
    "ROBBERY, VEHICLE", "SEX OFFENSE", "THEFT", "THEFT FROM AUTO",
  ]);
  const COUNTY_ARCHIVE_TYPES = new Set(["VANDALISM", "B & E, SCHOOL", "B & E, VACANT", "B & E, RESIDENTIAL (VACANT)"]);
  const COUNTY_ARCHIVE_END = Date.parse("2023-07-01");
  // County-only types: Cheverly's log barely records traffic accidents, and
  // they are ~37% of county rows, so counting them made towns with their
  // own log look safer. Shown on the Incidents page, never counted.
  const NOT_IN_EVERY_SOURCE = new Set(["ACCIDENT", "ACCIDENT WITH IMPOUND"]);
  function isComparable(type, t) {
    if (NOT_IN_EVERY_SOURCE.has(type)) return false;
    return COUNTY_TYPES.has(type) || (COUNTY_ARCHIVE_TYPES.has(type) && t < COUNTY_ARCHIVE_END);
  }

  class IncidentIndex {
    constructor(rows) {
      this.cells = new Map();
      this.count = 0;
      this.newest = null;
      for (const r of rows || []) {
        if (r.lat == null || r.lon == null || (r.lat === 0 && r.lon === 0)) continue;
        const t = r.occurred_on ? Date.parse(String(r.occurred_on).slice(0, 10)) : NaN;
        const type = r.incident_type || "";
        const inc = { lat: r.lat, lon: r.lon, t, type, block: r.block || "", street: r.street || "",
                      source: r.source_id || "", comparable: isComparable(type, t) };
        const key = `${Math.floor(r.lat / CELL_DEG)}|${Math.floor(r.lon / CELL_DEG)}`;
        if (!this.cells.has(key)) this.cells.set(key, []);
        this.cells.get(key).push(inc);
        this.count += 1;
        if (!isNaN(t) && (this.newest == null || t > this.newest)) this.newest = t;
      }
    }
    // Comparable incidents only, unless { all: true } -- only a page that
    // LISTS incidents (incidents.html) asks for all; anything that counts
    // or scores must not.
    near(lat, lon, radiusM, sinceT, { all = false } = {}) {
      const dLat = radiusM / 111320;
      const dLon = radiusM / (111320 * Math.max(0.01, Math.cos(lat * Math.PI / 180)));
      const out = [];
      for (let i = Math.floor((lat - dLat) / CELL_DEG); i <= Math.floor((lat + dLat) / CELL_DEG); i++) {
        for (let j = Math.floor((lon - dLon) / CELL_DEG); j <= Math.floor((lon + dLon) / CELL_DEG); j++) {
          for (const inc of this.cells.get(`${i}|${j}`) || []) {
            if (sinceT != null && !(inc.t >= sinceT)) continue;
            if (!all && !inc.comparable) continue;
            const d = metersBetween(lat, lon, inc.lat, inc.lon);
            if (d <= radiusM) out.push({ ...inc, distance: d });
          }
        }
      }
      return out;
    }
  }

  // Bounding box around a set of houses, widened by the widest radius any
  // page offers -- the one server-side filter behind both loaders below.
  function nearbyFilter(records) {
    const pts = records.filter(hasCoords);
    if (!pts.length) return null;
    let latMin = Infinity, latMax = -Infinity, lonMin = Infinity, lonMax = -Infinity;
    for (const r of pts) {
      latMin = Math.min(latMin, r.lat); latMax = Math.max(latMax, r.lat);
      lonMin = Math.min(lonMin, r.lon); lonMax = Math.max(lonMax, r.lon);
    }
    const dLat = INCIDENT_LOAD_MARGIN_M / 111320;
    const dLon = INCIDENT_LOAD_MARGIN_M / (111320 * Math.cos(((latMin + latMax) / 2) * Math.PI / 180));
    const r6 = (v) => Math.round(v * 1e6) / 1e6;
    return `lat>=${r6(latMin - dLat)} && lat<=${r6(latMax + dLat)} && lon>=${r6(lonMin - dLon)} && lon<=${r6(lonMax + dLon)}`;
  }

  async function fetchIncidentsFor(records, onProgress) {
    const filter = nearbyFilter(records);
    if (!filter) return new IncidentIndex([]);
    const rows = await fetchAllPages("area_incidents", {
      filter, fields: "lat,lon,occurred_on,incident_type,block,street,source_id", onProgress,
    });
    return new IncidentIndex(rows);
  }

  // Town news items near some houses (area_news, ADR 0012), or null if that
  // collection does not exist yet -- which a page must say, not show as "none".
  async function fetchNewsFor(records) {
    const filter = nearbyFilter(records);
    if (!filter) return [];
    try {
      return await fetchAllPages("area_news", {
        filter, fields: "lat,lon,issue,issue_month,event_date,category,status,summary,place,block,street,precision,source_url",
      });
    } catch (e) {
      return null;
    }
  }

  function hasCoords(r) {
    return r && r.lat != null && r.lon != null && !(r.lat === 0 && r.lon === 0);
  }

  // Can this house's nearby incidents be known at all? (2026-09-25) The
  // county feed excludes towns with their own police (Cheverly among them),
  // so a house there shows zero incidents because nobody published them --
  // which must read as UNKNOWN, never as "perfectly safe". Marked by
  // scripts/check_incident_coverage.py: "county", "town" (the town's own
  // police log is loaded -- Cheverly, 2026-09-26, ADR 0011) or "none".
  function incidentsKnown(r) {
    return hasCoords(r) && r.incident_coverage !== "none";
  }

  function sinceFromYears(years) {
    if (!years) return null;
    return Date.now() - years * 365.25 * 24 * 3600 * 1000;
  }

  // Tolerance, rebuilt on the incident index. Hard filter, like any other.
  // A house with no coordinates cannot be checked: it is "unknown", and
  // excluded unless includeUnknown -- same missing-is-not-zero rule as beds.
  function incidentToleranceCheck(rec, index, t) {
    if (!t || t.maxCount == null) return { active: false, passes: true, unknown: false };
    if (!incidentsKnown(rec) || !index) return { active: true, unknown: true, passes: !!t.includeUnknown, count: null };
    const count = index.near(rec.lat, rec.lon, t.radiusMeters || 500, sinceFromYears(t.sinceYears)).length;
    return { active: true, unknown: false, passes: count <= t.maxCount, count };
  }

  // ---------------- priorities & Match Score ----------------
  // The owner, 2026-09-23: "priorities feed directly into one combined score."
  // Each factor becomes a percentile among the houses that passed the
  // filters (so units never matter: square feet and incident counts are
  // comparable once both are "better than X% of this group"), then a
  // weighted average. A missing value counts as the 50th percentile --
  // "unknown, assume typical" -- for that house (changed 2026-09-25).
  // The first version DROPPED the factor and renormalised the weights,
  // described as "neither for nor against". The owner caught that it was in
  // fact FOR: a house with no bedroom count outranked its neighbour (3 bd,
  // 31st percentile, weight 7) because its bedrooms were effectively
  // scored at the average of its other, strong factors. Neutral 0.5 means
  // a house with gaps drifts toward the middle instead of floating up on
  // its known strengths. Coverage is still shown.
  const PRIORITY_KEY = "bargainPriorities.v1";
  const PRIORITY_FACTORS = [
    { key: "value",   label: "Good value for money",       tip: "bargain",   def: 5, better: "high" },
    { key: "sqft",    label: "More living space",          tip: "sqft",      def: 3, better: "high" },
    { key: "beds",    label: "More bedrooms",              tip: null,        def: 2, better: "high" },
    { key: "baths",   label: "More bathrooms",             tip: null,        def: 2, better: "high" },
    { key: "rooms",   label: "More rooms",                 tip: "rooms",     def: 1, better: "high" },
    { key: "lot",     label: "Bigger lot",                 tip: "lot",       def: 1, better: "high" },
    { key: "newer",   label: "Newer construction",         tip: null,        def: 1, better: "high" },
    { key: "quality", label: "Better construction quality", tip: "grade",     def: 2, better: "high" },
    { key: "close",   label: "Closer to reference point",       tip: "distance",  def: 2, better: "low" },
    { key: "quiet250",label: "Few incidents within 250 m", tip: "incidents", def: 3, better: "low" },
    { key: "quiet500",label: "Few incidents within 500 m", tip: "incidents", def: 1, better: "low" },
    { key: "costs",   label: "Lower monthly tax + HOA",    tip: "costs",     def: 1, better: "low" },
  ];

  function getPriorities() {
    const d = {};
    PRIORITY_FACTORS.forEach((f) => { d[f.key] = f.def; });
    try { return Object.assign(d, JSON.parse(localStorage.getItem(PRIORITY_KEY) || "{}")); }
    catch (e) { return d; }
  }
  function setPriorities(p) {
    try { localStorage.setItem(PRIORITY_KEY, JSON.stringify(p)); } catch (e) { /* ignore */ }
  }

  function factorValue(key, rec, c) {
    switch (key) {
      case "value": return c.bargain && c.bargain.score != null ? c.bargain.score : null;
      case "sqft": return isMissing(rec.sqft) ? null : rec.sqft;
      case "beds": { const v = bedsValue(rec); return v ? v.n : null; }
      case "baths": return isMissing(rec.baths) ? null : rec.baths;
      case "rooms": return isMissing(rec.total_rooms) ? null : rec.total_rooms;
      case "lot": return isMissing(rec.lot_size_acres) ? null : rec.lot_size_acres;
      case "newer": return isMissing(rec.year_built) ? null : rec.year_built;
      case "quality": return isMissing(rec.construction_grade) ? null : rec.construction_grade;
      case "close": return rec.distance_mi == null ? null : rec.distance_mi;
      case "quiet250": return c.inc250;
      case "quiet500": return c.inc500;
      case "costs":
        if (isMissing(rec.estimated_property_tax_monthly)) return null;
        return rec.estimated_property_tax_monthly + (isMissing(rec.hoa_fee_monthly) ? 0 : rec.hoa_fee_monthly);
    }
    return null;
  }

  function percentiles(values) {
    // values: array of number|null -> array of 0..1|null (1 = best is
    // applied by the caller). Ties share the average rank.
    const present = values.map((v, i) => [v, i]).filter(([v]) => v != null).sort((a, b) => a[0] - b[0]);
    const out = values.map(() => null);
    const n = present.length;
    for (let k = 0; k < n;) {
      let e = k;
      while (e + 1 < n && present[e + 1][0] === present[k][0]) e++;
      const p = n > 1 ? ((k + e) / 2) / (n - 1) : 0.5;
      for (let m = k; m <= e; m++) out[present[m][1]] = p;
      k = e + 1;
    }
    return out;
  }

  // candidates: [{rec, bargain, inc250, inc500}] -- already filtered.
  // Returns them sorted by Match Score with a per-house explanation.
  function rankByPriorities(candidates, priorities) {
    const w = priorities || getPriorities();
    const active = PRIORITY_FACTORS.filter((f) => (w[f.key] || 0) > 0);
    const totalW = active.reduce((s, f) => s + w[f.key], 0) || 1;
    const pct = {};
    for (const f of active) {
      const p = percentiles(candidates.map((c) => factorValue(f.key, c.rec, c)));
      pct[f.key] = f.better === "high" ? p : p.map((v) => (v == null ? null : 1 - v));
    }
    const scored = candidates.map((c, i) => {
      let sum = 0, knownW = 0;
      const parts = [];
      const missing = [];
      for (const f of active) {
        const known = pct[f.key][i];
        const p = known == null ? 0.5 : known;
        sum += w[f.key] * p;
        if (known == null) missing.push(f.label);
        else { knownW += w[f.key]; parts.push({ label: f.label, p, weight: w[f.key] }); }
      }
      const score = active.length ? (100 * sum) / totalW : 50;
      parts.sort((a, b) => b.weight * b.p - a.weight * a.p);
      const explain = parts.map((x) => `${x.label}: better than ${Math.round(x.p * 100)}% of these matches (weight ${x.weight})`);
      if (missing.length) explain.push(`No data, counted as average: ${missing.join(", ")}`);
      return { ...c, match: score, coverage: knownW / totalW, matchExplain: explain };
    });
    return scored.sort((a, b) => b.match - a.match || b.coverage - a.coverage);
  }

  // ---------------- glossary + tips ----------------
  // One definition per term, shared by every page, written for both a
  // real-estate pro and a first-time buyer. Hover on desktop; tap on a
  // phone (pure hover does not exist on touch screens).
  const GLOSSARY = {
    bargain: "How far this house's estimated market value sits below (+) or above (−) the typical value of comparable houses nearby, in percent. +15 means about 15% cheaper than similar houses. It judges price relative to similar houses, not the house's condition.",
    match: "0–100: how well this house fits the priorities you set, compared with the other houses that passed your filters. A factor with no data on file counts as average, so missing information neither sinks nor lifts a house. It is relative — the same house can score differently in a different search.",
    emv: "Estimated Market Value: our estimate of today's selling price, blending the last sale price (brought up to today's dollars), the county's assessed value (adjusted to market levels), and the values of comparable houses nearby. Tunable on the Valuation page.",
    assessed: "The county's valuation for property-tax purposes. Available for almost every house, but set for taxes, so it often differs from what the house would actually sell for.",
    ratio: "How assessed values compare with real sale prices in the loaded area, measured from houses that have both. Used to turn an assessed value into a market-value estimate.",
    appreciation: "The average yearly rise in local home prices, used to bring an old sale price up to today's dollars. Home prices and general inflation often move very differently.",
    comps: "Comparable houses (\"comps\"): same property type, same bedroom count when known, in the same ~2-mile distance band from the reference point. At least 5 are needed before any value comparison is made.",
    distance: "Straight-line distance from the reference point in Cheverly, the centre of this search.",
    scope: "Which houses to load. A wider area takes longer to load, but once loaded every filter and sort is instant.",
    street: "Optionally limit the search to a single street inside the chosen distance.",
    relevance: "How likely an incident concerns this house, from fixed distance rules (the same ones the monthly crime-judge audit checks): same block (same street and hundred-block), very close (under 100 m), next corner (100–250 m), neighbourhood (250–500 m), wider area (to 1 km). The county publishes block-level locations, so no incident can be pinned to one house.",
    judgeAudit: "Each month a local AI model (Qwen4 since December 2026; Qwen3 8B before) re-judges a random ~2% of these rule-based verdicts, drawn from houses in every zip, as a check on the rules. 'Same decision' means both would (or would not) count the incident for the house; 'close confidence' means their confidence scores were within 0.15.",
    incidents: "Police-reported incidents from Prince George's County open data. The county publishes locations at block level (e.g. '5800 block of Main St') on purpose, so these describe the neighbourhood, never a specific house.",
    radius: "How close an incident must be to count. 250 m is about two blocks; 500 m is roughly a six-minute walk.",
    maxCount: "A hard filter: hide houses with more than this many incidents inside the radius. Leave blank for no limit. For a softer preference, use the priority sliders instead.",
    lookback: "Only count incidents from this many recent years. The county's data reaches back to February 2017 once its archive has been loaded, otherwise to mid-2023.",
    bedsEstimate: "About 6 in 10 houses have no confirmed bedroom count: Maryland's assessment records have none, and the licensed data source covers about 4 in 10. For those, the site shows an ESTIMATE, marked like ~3 est.: the most common count among the 12 most similar houses that do have one (same type and bathrooms; closest in size, stories, basement, age and location). Hover one to see its basis and how often estimates like it were right when tested. Untick the box to use confirmed counts only.",
    floodZone: "FEMA's flood map for this spot. Zones starting with A (AE, AH...) are the Special Flood Hazard Area: a 1% or greater chance of flooding each year, and flood insurance is required for a federally backed mortgage. X (0.2%) is moderate risk; X (minimal) is low. Blank means FEMA has no mapped zone here.",
    garageType: "From Maryland's assessment records: attached garages, basement garages and carports. Detached garages are NOT in that data, so 'none recorded' does not mean there is no garage.",
    historicSite: "Listed by Prince George's County as a historic site or resource. Designation can limit exterior changes and demolition.",
    townNews: "Items from the Town of Cheverly's monthly newsletter that are tied to a place: development, zoning, road work, traffic changes, parks and flooding, code enforcement. A local AI model reads each issue and lists them; this site then checks every date against the text, places each item on the map from state parcel data, and removes names of private people. Summaries are the site's own words -- follow the link to read the newsletter itself. Places are approximate: a block, an intersection or a named site.",
    townOnly: "Not every source records every kind of call: Cheverly's own police log lists fraud, trespassing, suspicious persons and more that the county never publishes, and the county lists traffic accidents that Cheverly's log barely records. They are shown here because more information helps, but they are left out of every count and score, so no area looks better or worse just because of what its police publish. A type counts only if every source published it at that date.",
    noCoverage: "This house is in a town with its own police department. The county only publishes incidents its own police handle, so there is no incident data here — which is not the same as no incidents. It is treated as unknown, never as safe.",
    unknown: "County records are often incomplete. By default a filter excludes a house whose value for that filter is missing; tick this to keep such houses in.",
    filtersGate: "Filters are hard requirements: a house that fails one is not ranked at all, however good a deal it is.",
    priorities: "Drag each slider to say how much that factor matters to you (0 = ignore it). Saved in this browser and used on every page.",
    topN: "Only the best matches are shown, to keep the list useful. Use 'Show more' to see further down the ranking.",
    listPrice: "The asking price. Only houses currently listed for sale have one — most houses here are not for sale.",
    lastSale: "The most recent recorded sale price and date. Can be many years old.",
    sqft: "Finished living area in square feet, from county records.",
    lot: "Land area in acres (1 acre ≈ 43,560 sq ft).",
    costs: "Estimated monthly property tax plus any homeowners-association (HOA) fee.",
    hoa: "Monthly homeowners-association fee, if the house belongs to one.",
    propertyType: "The county's classification: single family, townhouse, condo, and so on.",
    grade: "The state assessor's construction-quality grade, from 1 (lowest) to 9 (highest), based on materials and workmanship. It reflects how the house was built, not its current condition or recent renovations.",
    rooms: "Total rooms recorded by the state assessor — all rooms, including kitchen, living and dining rooms, not just bedrooms. A size signal for houses with no bedroom count on file.",
    seriousness: "The county records only an incident's type, never how serious it was. This site groups types into tiers: violent crime highest, then break-ins, vehicle theft, theft, vandalism and traffic accidents. The table at the bottom shows the tier given to every type near this house.",
    incidentPriority: "0–100: seriousness, nearness and recency blended with your weights. 100 would be the most serious kind of incident, right at the house, today.",
    recency: "How recent an incident is. Its weight halves every year: a one-year-old incident counts half as much as one from today, a two-year-old one a quarter.",
    forSale: "Houses currently in an active for-sale listing, from RentCast's listing data, refreshed when the listing sync is run. A house not shown as for sale may still be listed somewhere the feed doesn't cover.",
    flagged: "One of this house's own numbers — its assessed value or its last sale — was implausible or far out of line with its neighbours, so it was left out of the value estimate. Often a data-entry error in county records.",
    foreclosure: "A foreclosure case was filed against this house in Prince George's County (the county's foreclosure filings data). It means the lender started foreclosure, not that the house was sold or is for sale: many cases end with the owner catching up, refinancing or selling. Reports a few days apart are grouped as one case; several cases over the years usually mean repeated trouble. The county's data has not been updated since 28 August 2026. Shown only on this private dashboard, never on the public site.",
    nonResidential: "Warehouses, shops, offices, churches, schools and apartment buildings. They are in the data because every parcel in these zip codes is, but they are left out unless you tick this. A house is recognised by its building style in the state's records (a story count or a condominium), not by its tax class, because some real houses are taxed as exempt or commercial.",
    nominalSale: "Not every recorded transfer is a real sale. Maryland codes each deed: only an 'arm's-length' sale between unrelated parties shows market value. Gifts, family transfers, foreclosures, auctions, multi-parcel and vacant-land sales are shown but never used to estimate value. Where the county gave no code, token prices (like $1) are excluded the same way.",
  };

  function tip(key) {
    const text = GLOSSARY[key];
    if (!text) return "";
    return `<span class="be-tip" tabindex="0" role="button" aria-label="What is this?" data-tip="${escapeHtml(text)}">ⓘ</span>`;
  }

  function installTips() {
    if (document.getElementById("be-tip-style")) return;
    const style = document.createElement("style");
    style.id = "be-tip-style";
    style.textContent = `
      .be-tip{position:relative;display:inline-block;margin-left:4px;cursor:help;color:var(--ink-muted,#888);font-size:.85em;font-weight:400;text-transform:none;letter-spacing:0;line-height:1;vertical-align:baseline}
      .be-tip:focus{outline:2px solid var(--accent,#4a7);outline-offset:2px;border-radius:50%}
      .be-tip::after{content:attr(data-tip);position:absolute;left:50%;bottom:calc(100% + 8px);transform:translateX(-50%);width:max-content;max-width:min(280px,80vw);padding:9px 11px;border-radius:8px;background:#1d1d1d;color:#fff;font-size:12.5px;font-weight:400;line-height:1.45;text-align:left;white-space:normal;box-shadow:0 4px 16px rgba(0,0,0,.25);opacity:0;pointer-events:none;transition:opacity .12s;z-index:1000}
      .be-tip:hover::after,.be-tip.open::after{opacity:1}
    `;
    document.head.appendChild(style);
    // Attribution required by the State of Maryland's licence for MD iMAP
    // data ("any data derived from the Data must acknowledge the State of
    // Maryland"), added 2026-09-23 with the switch to Planning's services.
    if (!document.getElementById("be-attrib")) {
      const foot = document.createElement("footer");
      foot.id = "be-attrib";
      foot.style.cssText = "max-width:960px;margin:24px auto 32px;padding:0 20px;font-size:11.5px;color:var(--ink-muted,#888);line-height:1.5";
      foot.textContent = "Property data: State of Maryland (SDAT, Maryland Department of Planning, MD iMAP), provided as is. " +
        "Incident data: Prince George's County open data; in Cheverly, the Town of Cheverly Police crime reports from the town newsletter. Estimates and scores are this site's own calculations.";
      document.body.appendChild(foot);
    }
    // Tap support: toggle on click, close when tapping elsewhere. Stops
    // propagation so a tip inside a clickable card doesn't also open it.
    document.addEventListener("click", (e) => {
      const t = e.target.closest && e.target.closest(".be-tip");
      document.querySelectorAll(".be-tip.open").forEach((el) => { if (el !== t) el.classList.remove("open"); });
      if (t) { e.preventDefault(); e.stopPropagation(); t.classList.toggle("open"); }
    }, true);
  }

  // ---------------- shared UI: scope picker + priorities panel ----------------
  function mountScopePicker(el, { onChange, defaultMiles = 3 } = {}) {
    el.innerHTML = `
      <div class="field" style="min-width:220px">
        <label>Distance from reference point ${tip("scope")}</label>
        <div style="display:flex;align-items:center;gap:10px">
          <input type="range" class="be-miles" min="0.25" max="10" step="0.25" value="${defaultMiles}" style="flex:1">
          <span class="be-miles-val" style="min-width:58px;font-weight:600">${defaultMiles} mi</span>
        </div>
        <label style="font-weight:400;display:flex;gap:6px;align-items:center;margin-top:4px"><input type="checkbox" class="be-nolimit"> No distance limit (slow)</label>
      </div>
      <div class="field" style="min-width:200px">
        <label>Street ${tip("street")}</label>
        <select class="be-street"><option value="">Any street</option></select>
      </div>`;
    const slider = el.querySelector(".be-miles");
    const val = el.querySelector(".be-miles-val");
    const nolimit = el.querySelector(".be-nolimit");
    const streetSel = el.querySelector(".be-street");
    const get = () => ({ maxMiles: nolimit.checked ? null : Number(slider.value), street: streetSel.value });
    let seq = 0;
    async function refreshStreets() {
      const my = ++seq;
      const keep = streetSel.value;
      streetSel.disabled = true;
      streetSel.innerHTML = `<option value="">loading streets…</option>`;
      try {
        const list = await fetchStreets(get().maxMiles);
        if (my !== seq) return;
        streetSel.innerHTML = `<option value="">Any street (${list.length})</option>` +
          list.map((s) => `<option value="${escapeHtml(s.name)}">${escapeHtml(s.name)} (${s.count})</option>`).join("");
        if (list.some((s) => s.name === keep)) streetSel.value = keep;
      } catch (e) {
        if (my === seq) streetSel.innerHTML = `<option value="">could not load streets</option>`;
      } finally {
        if (my === seq) streetSel.disabled = false;
        if (onChange) onChange(get());
      }
    }
    slider.addEventListener("input", () => { val.textContent = `${Number(slider.value)} mi`; if (onChange) onChange(get()); });
    slider.addEventListener("change", refreshStreets);
    nolimit.addEventListener("change", () => { slider.disabled = nolimit.checked; val.style.opacity = nolimit.checked ? .4 : 1; refreshStreets(); });
    streetSel.addEventListener("change", () => onChange && onChange(get()));
    refreshStreets();
    return { get };
  }

  function mountPrioritiesPanel(el, onChange) {
    const p = getPriorities();
    el.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:10px 22px">
        ${PRIORITY_FACTORS.map((f) => `
          <label style="display:flex;flex-direction:column;gap:3px;font-size:12.5px;color:var(--ink-2,inherit)">
            <span style="display:flex;justify-content:space-between"><span>${f.label}${f.tip ? tip(f.tip) : ""}</span><b class="be-pv" data-k="${f.key}">${p[f.key]}</b></span>
            <input type="range" min="0" max="10" step="1" value="${p[f.key]}" data-k="${f.key}" class="be-pr">
          </label>`).join("")}
      </div>
      <button type="button" class="btn btn-ghost btn-sm be-pr-reset" style="margin-top:10px">Reset to defaults</button>`;
    const read = () => {
      const out = {};
      el.querySelectorAll(".be-pr").forEach((s) => { out[s.dataset.k] = Number(s.value); });
      return out;
    };
    el.addEventListener("input", (e) => {
      if (!e.target.classList.contains("be-pr")) return;
      el.querySelector(`.be-pv[data-k="${e.target.dataset.k}"]`).textContent = e.target.value;
      const now = read(); setPriorities(now); if (onChange) onChange(now);
    });
    el.querySelector(".be-pr-reset").addEventListener("click", () => {
      PRIORITY_FACTORS.forEach((f) => {
        el.querySelector(`.be-pr[data-k="${f.key}"]`).value = f.def;
        el.querySelector(`.be-pv[data-k="${f.key}"]`).textContent = f.def;
      });
      const now = read(); setPriorities(now); if (onChange) onChange(now);
    });
    return { get: read };
  }

  // ---------------- incident seriousness (2026-09-25) ----------------
  // The county publishes an incident TYPE, never a severity. This is this
  // site's own scale, first match wins, shown in full on incidents.html so
  // an odd assignment is visible rather than buried. Unknown types land in
  // "Other" -- listed there too, so a new county type is noticed.
  const SEVERITY_RULES = [
    [/HOMICIDE|MURDER|SHOOTING/, 1.0, "Violent (most serious)"],
    [/KIDNAP/, 0.95, "Violent"],
    // Town-log-only labels (Cheverly, ADR 0011 addendum). Placed before the
    // general rules they would otherwise hit (WEAPON CALL is not an assault).
    [/SHOTS FIRED/, 0.7, "Weapon / shots"],
    [/WEAPON CALL/, 0.5, "Weapon / shots"],
    [/ABUSE REPORT/, 0.6, "Violent"],
    [/ARSON/, 0.6, "Serious property"],
    [/INDECENT/, 0.4, "Disturbance"],
    [/THREATS|DOMESTIC DISPUTE/, 0.35, "Disturbance"],
    [/DRUGS/, 0.3, "Disturbance"],
    [/STOLEN PROPERTY/, 0.25, "Theft"],
    [/PROPERTY DAMAGE/, 0.2, "Vandalism"],
    [/FRAUD/, 0.2, "Fraud"],
    [/TRESPASS|DISORDERLY|JUVENILE/, 0.2, "Disturbance"],
    [/^DUI$/, 0.2, "Traffic"],
    [/SUSPICIOUS/, 0.1, "Suspicious activity"],
    [/ARREST \/ STOP/, 0.1, "Police activity"],
    [/LOST \/ FOUND|ANIMAL|OTHER CALL/, 0.05, "Minor call"],
    // County foreclosure filings, block-level (ADR 0013): a housing-market
    // signal about the area, not a crime. Never counted in scores.
    [/FORECLOSURE/, 0.1, "Housing market"],
    [/SEX/, 0.95, "Violent"],
    [/ROBBERY|CARJACK/, 0.9, "Violent"],
    [/WEAPON/, 0.9, "Violent"],
    [/ASSAULT/, 0.75, "Violent"],
    [/(B\s*&\s*E|BURGLARY).*RESID/, 0.7, "Home break-in"],
    [/B\s*&\s*E|BURGLARY/, 0.55, "Other break-in"],
    [/AUTO,\s*STOLEN|STOLEN AUTO|VEHICLE THEFT/, 0.45, "Vehicle theft"],
    [/THEFT FROM AUTO|FROM VEHICLE/, 0.35, "Theft from vehicle"],
    [/THEFT|LARCENY|SHOPLIFT/, 0.3, "Theft"],
    [/VANDAL|DESTRUCTION|GRAFFITI/, 0.25, "Vandalism"],
    [/ACCIDENT|COLLISION/, 0.15, "Traffic accident"],
  ];
  function incidentSeverity(type) {
    const t = String(type || "").toUpperCase();
    let base = { score: 0.2, tier: "Other" };
    for (const [re, score, tier] of SEVERITY_RULES) if (re.test(t)) { base = { score, tier }; break; }
    // A user's own rating for this exact type wins (2026-09-25, set on
    // incidents.html). The default tier NAME is kept -- so the row still
    // says what the site thought -- flagged as adjusted.
    const o = getSeverityOverrides()[String(type || "")];
    return typeof o === "number" ? { score: o / 100, tier: base.tier, adjusted: true, defaultScore: base.score }
                                  : { ...base, adjusted: false, defaultScore: base.score };
  }

  const SEVERITY_KEY = "incidentSeverity.v1";
  function getSeverityOverrides() {
    try { return JSON.parse(localStorage.getItem(SEVERITY_KEY) || "{}"); } catch (e) { return {}; }
  }
  function setSeverityOverride(type, score) {     // score 0-100, or null to reset
    const all = getSeverityOverrides();
    if (score == null) delete all[type]; else all[type] = Math.max(0, Math.min(100, Math.round(score)));
    try { localStorage.setItem(SEVERITY_KEY, JSON.stringify(all)); } catch (e) { /* ignore */ }
  }
  function clearSeverityOverrides() {
    try { localStorage.removeItem(SEVERITY_KEY); } catch (e) { /* ignore */ }
  }

  // ---- Default map view (2026-12-02) ----------------------------------
  // With eight zips, fitting a map to every house or every filing shows a
  // ~12 km box where single houses are unreadable. Maps open instead on a
  // circle of DEFAULT_VIEW_KM around the reference point (the centre every
  // distance is measured from, rounded to ~100 m); the user zooms out.
  const REF_POINT = [38.921, -76.919];
  const DEFAULT_VIEW_KM = 3;
  function fitDefaultView(map) {
    map.invalidateSize();
    map.fitBounds(L.latLng(REF_POINT).toBounds(DEFAULT_VIEW_KM * 2000));
  }

  // ---- Relevance labels: the crime judge's rules, in the browser (2026-12-02)
  // Same bands as src/news_agent/rules.py (DISTANCE_BANDS, SAME_BLOCK_FLOOR),
  // so what the Incidents page shows is what the monthly audit checks
  // (scripts/audit_crime_judge.py). Keep the two in step.
  const RELEVANCE_BANDS = [
    { far: 100, hi: 0.85, lo: 0.60, label: "very close" },
    { far: 250, hi: 0.55, lo: 0.35, label: "next corner" },
    { far: 500, hi: 0.30, lo: 0.15, label: "neighbourhood" },
    { far: 1000, hi: 0.15, lo: 0.05, label: "wider area" },
  ];
  const _DIRS = /\s+(NB|SB|EB|WB|N|S|E|W|NE|NW|SE|SW)$/;
  function _streetOf(s) { return String(s || "").toUpperCase().replace(_DIRS, "").trim(); }
  function relevance(distance, fullAddress, inc) {
    if (distance == null || !isFinite(distance)) return { label: "unknown", confidence: 0, rule: "no location recorded" };
    let near = 0, conf = 0.02, label = "beyond 1 km";
    for (const b of RELEVANCE_BANDS) {
      if (distance <= b.far) {
        const f = Math.max(0, Math.min(1, (distance - near) / (b.far - near)));
        conf = +(b.hi - (b.hi - b.lo) * f).toFixed(3); label = b.label; break;
      }
      near = b.far;
    }
    const m = String(fullAddress || "").toUpperCase().match(/^(\d+)\s+(.*)$/);
    const blk = parseInt(String((inc && inc.block) || ""), 10);
    if (m && isFinite(blk) && Math.floor(+m[1] / 100) * 100 === blk) {
      const hs = _streetOf(m[2]), is = _streetOf(inc.street);
      if (hs && is && (is === hs || is.startsWith(hs + " ") || hs.startsWith(is + " "))) {
        return { label: "same block", confidence: Math.max(0.70, conf), rule: "same street and same hundred-block" };
      }
    }
    return { label, confidence: conf, rule: `${Math.round(distance)} m away` };
  }

  global.BargainEngine = {
    REF_POINT, DEFAULT_VIEW_KM, fitDefaultView, RELEVANCE_BANDS, relevance,
    POCKETBASE_URL, PAGE_SIZE, MIN_COMP_GROUP_SIZE, DISTANCE_BUCKET_MILES, CATEGORIES,
    DEFAULT_TOP_N, PRIORITY_FACTORS, GLOSSARY,
    isMissing, isMissingStr, hasCoords, incidentsKnown,
    bedsValue, bedsHtml, getUseBedEstimates, setUseBedEstimates, bedsAccuracyReady,
    publicRecordRows,
    fetchCollection, fetchAddresses, fetchFindingsForParcels,
    fetchAllPages, fetchStreets, fetchAddressesScoped, scopeFilter,
    fetchIncidentsFor, fetchNewsFor, IncidentIndex, sinceFromYears, isComparable,
    buildCompIndex, findCompGroup,
    getValuationSettings, setValuationSettings, computeAssessmentRatio, estimateMarketValue,
    bargainScore, rankByBargain,
    passesFilters, isHome,
    fetchForeclosures, attachForeclosures, foreclosureHtml, foreclosureCases, foreclosureSummary, rentcastValueText,
    toleranceCheck: incidentToleranceCheck,
    getPriorities, setPriorities, rankByPriorities,
    incidentSeverity, getSeverityOverrides, setSeverityOverride, clearSeverityOverrides, metersBetween,
    tip, installTips, mountScopePicker, mountPrioritiesPanel,
    makeDirtyTracker,
    fmtMoney, fmtInt, fmtNum, fmtPct, escapeHtml, median, yearsSince,
  };
})(window);
