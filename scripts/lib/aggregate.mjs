// Pure functions: turn raw auction listings into per-item price stats, and roll them into history.

/**
 * listings: array of { itemId, unitPrice (copper), quantity }
 * returns { [itemId]: [min, market, qty, listings] }
 *   market = average unit price of the cheapest 15% of units (same idea TSM/forevermastery use),
 *   after dropping listings priced > 10x the cheapest-15% average (troll/outlier listings).
 */
export function aggregateListings(listings) {
  const byItem = new Map();
  for (const l of listings) {
    if (!l.unitPrice || l.unitPrice <= 0 || !l.quantity) continue;
    let arr = byItem.get(l.itemId);
    if (!arr) byItem.set(l.itemId, (arr = []));
    arr.push(l);
  }
  const out = {};
  for (const [itemId, arr] of byItem) {
    arr.sort((a, b) => a.unitPrice - b.unitPrice);
    const totalQty = arr.reduce((s, l) => s + l.quantity, 0);
    const market = cheapestShareAvg(arr, totalQty, 0.15);
    out[itemId] = [arr[0].unitPrice, Math.round(market), totalQty, arr.length];
  }
  return out;
}

function cheapestShareAvg(sorted, totalQty, share) {
  const target = Math.max(1, Math.ceil(totalQty * share));
  let taken = 0, sum = 0;
  for (const l of sorted) {
    const take = Math.min(l.quantity, target - taken);
    sum += take * l.unitPrice;
    taken += take;
    if (taken >= target) break;
  }
  return sum / taken;
}

/** Normalize Blizzard auction entries (commodities use unit_price; items use buyout for the whole stack). */
export function normalizeAuctions(entries = []) {
  const out = [];
  for (const a of entries) {
    const itemId = a.item?.id;
    const quantity = a.quantity ?? 1;
    let unitPrice = a.unit_price;
    if (unitPrice == null && a.buyout != null) unitPrice = Math.round(a.buyout / quantity);
    if (itemId && unitPrice) out.push({ itemId, unitPrice, quantity });
  }
  return out;
}

/**
 * history: { days: { [itemId]: [[dayNumber, avgMarket, samples], ...] } }
 * Adds this snapshot's market prices into today's running average; keeps `keepDays` days.
 */
export function updateHistory(history, items, now = new Date(), keepDays = 14) {
  const day = Math.floor(now.getTime() / 86400000);
  const h = history && history.days ? history : { days: {} };
  for (const [id, stats] of Object.entries(items)) {
    const market = stats[1];
    const series = h.days[id] || (h.days[id] = []);
    const last = series[series.length - 1];
    if (last && last[0] === day) {
      last[1] = Math.round((last[1] * last[2] + market) / (last[2] + 1));
      last[2] += 1;
    } else {
      series.push([day, market, 1]);
    }
  }
  for (const id of Object.keys(h.days)) {
    h.days[id] = h.days[id].filter(p => p[0] > day - keepDays);
    if (!h.days[id].length) delete h.days[id];
  }
  return h;
}

/** Collapse history into { [itemId]: [avg7d, daysOfData] } for the website. */
export function summarizeHistory(history, now = new Date()) {
  const day = Math.floor(now.getTime() / 86400000);
  const out = {};
  for (const [id, series] of Object.entries(history.days || {})) {
    const recent = series.filter(p => p[0] > day - 7);
    if (!recent.length) continue;
    const avg = recent.reduce((s, p) => s + p[1], 0) / recent.length;
    out[id] = [Math.round(avg), recent.length];
  }
  return out;
}

/** "Alliance Auction House" -> "Alliance"; Blackwater is the neutral house. */
export function factionFromName(name = "") {
  if (/alliance/i.test(name)) return "Alliance";
  if (/horde/i.test(name)) return "Horde";
  if (/blackwater|neutral/i.test(name)) return "Blackwater";
  return "Unknown";
}

// ---------------------------------------------------------------------------------------------
// Sales detection. Blizzard's API only shows what's listed, so sales are inferred by comparing two
// scans of the same house: a listing that vanished (or shrank) between scans most likely sold.
// Guards against counting expiries and cancellations as sales:
//  1. Time left: a vanished listing only counts if it couldn't have expired in the gap
//     (VERY_LONG = 12h+ left, LONG = 2h+, MEDIUM = 30m+).
//  2. Price: commodity buyers always take the cheapest listings first, so a vanished listing only
//     counts if nothing cheaper is still listed (gear: within 15% of the cheapest still listed).
//  3. A listing that shrank but is still there (partial commodity buy) is always a sale.
// ---------------------------------------------------------------------------------------------
const TL = { SHORT: 0, MEDIUM: 1, LONG: 2, VERY_LONG: 3 };
const MIN_HOURS_LEFT = [0, 0.5, 2, 12];
export const MAX_SALES_GAP_HOURS = 12;

/** Compact snapshot of one house: { itemId: [[auctionId, unitPrice, qty, timeLeft, isGear], ...] } */
export function snapshotOf(entries, gearAuctionIds) {
  const out = {};
  for (const a of entries) {
    const itemId = a.item?.id, qty = a.quantity ?? 1;
    let unit = a.unit_price;
    if (unit == null && a.buyout != null) unit = Math.round(a.buyout / qty);
    if (!itemId || !unit || a.id == null) continue;
    (out[itemId] ||= []).push([a.id, unit, qty, TL[a.time_left] ?? 0, gearAuctionIds.has(a.id) ? 1 : 0]);
  }
  return out;
}

/** Compare two snapshots `hours` apart. Returns { itemId: [unitsSold, copperValue] }. */
export function detectSales(prev, cur, hours) {
  const sales = {};
  if (!prev || !cur || !(hours > 0) || hours > MAX_SALES_GAP_HOURS) return sales;
  for (const [itemId, before] of Object.entries(prev)) {
    const after = cur[itemId] || [];
    const now = new Map(after.map(a => [a[0], a]));
    let cheapestLeft = Infinity;
    for (const a of after) if (a[1] < cheapestLeft) cheapestLeft = a[1];
    let units = 0, value = 0;
    for (const [aid, unit, qty, tl, gear] of before) {
      const still = now.get(aid);
      if (still) {
        if (still[2] < qty) { units += qty - still[2]; value += (qty - still[2]) * unit; } // partial buy
        continue;
      }
      if (MIN_HOURS_LEFT[tl] <= hours) continue;                 // may simply have expired
      if (unit > cheapestLeft * (gear ? 1.15 : 1)) continue;     // cheaper stock still up: cancelled, not bought
      units += qty; value += qty * unit;
    }
    if (units) sales[itemId] = [units, value];
  }
  return sales;
}

/**
 * Adds one comparison to the house's sales history:
 * history.salesHours = [[day, hoursObserved]], history.sales[itemId] = [[day, units, copper]].
 */
export function updateSalesHistory(history, sales, hours, now = new Date(), keepDays = 14) {
  const day = Math.floor(now.getTime() / 86400000);
  history.salesHours ||= []; history.sales ||= {};
  if (hours > 0 && hours <= MAX_SALES_GAP_HOURS) {
    const last = history.salesHours[history.salesHours.length - 1];
    if (last && last[0] === day) last[1] += hours; else history.salesHours.push([day, hours]);
    for (const [id, [u, v]] of Object.entries(sales)) {
      const s = history.sales[id] ||= [];
      const l = s[s.length - 1];
      if (l && l[0] === day) { l[1] += u; l[2] += v; } else s.push([day, u, v]);
    }
  }
  history.salesHours = history.salesHours.filter(p => p[0] > day - keepDays);
  for (const id of Object.keys(history.sales)) {
    history.sales[id] = history.sales[id].filter(p => p[0] > day - keepDays);
    if (!history.sales[id].length) delete history.sales[id];
  }
  return history;
}

/** Last 7 days: { hours, items: { itemId: [unitsPerDay, avgSalePrice, unitsSold] } } */
export function summarizeSales(history, now = new Date()) {
  const day = Math.floor(now.getTime() / 86400000);
  const hours = (history.salesHours || []).filter(p => p[0] > day - 7).reduce((s, p) => s + p[1], 0);
  const items = {};
  if (hours > 0) for (const [id, series] of Object.entries(history.sales || {})) {
    let u = 0, v = 0;
    for (const p of series) if (p[0] > day - 7) { u += p[1]; v += p[2]; }
    if (u) items[id] = [+(u / hours * 24).toFixed(2), Math.round(v / u), u];
  }
  return { hours: +hours.toFixed(1), items };
}
