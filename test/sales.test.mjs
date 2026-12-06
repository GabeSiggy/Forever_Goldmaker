import assert from "node:assert";
import { detectSales, updateSalesHistory, summarizeSales } from "../scripts/lib/aggregate.mjs";
// [auctionId, unitPrice, qty, timeLeft(0 SHORT..3 VERY_LONG), isGear]
const prev = {
  1: [[11, 100, 5, 3, 0], [12, 120, 5, 3, 0], [13, 500, 5, 3, 0]],   // cheapest sells, priciest cancelled
  2: [[21, 100, 10, 3, 0]],                                          // partial buy: 10 -> 4
  3: [[31, 100, 2, 0, 0], [32, 150, 2, 3, 0]],                       // SHORT one vanished: may have expired
  4: [[41, 900, 1, 3, 1], [42, 1000, 1, 3, 1]]                       // gear: 900 vanished, 1000 left (within 15%)
};
const cur = { 1: [[12, 120, 5, 3, 0]], 2: [[21, 100, 4, 3, 0]], 3: [[32, 150, 2, 3, 0]], 4: [[42, 1000, 1, 3, 1]] };
const s = detectSales(prev, cur, 1);
assert.deepStrictEqual(s[1], [5, 500]);            // only the cheap listing, not the 500 cancel
assert.deepStrictEqual(s[2], [6, 600]);            // partial buy
assert.strictEqual(s[3], undefined);               // SHORT listing could have expired
assert.deepStrictEqual(s[4], [1, 900]);
assert.deepStrictEqual(detectSales(prev, cur, 13), {});  // gap too long: nothing counted
const h = updateSalesHistory({ days: {} }, s, 1, new Date("2026-12-06T10:00Z"));
updateSalesHistory(h, {}, 11, new Date("2026-12-06T21:00Z"));
const sum = summarizeSales(h, new Date("2026-12-06T22:00Z"));
assert.strictEqual(sum.hours, 12);
assert.deepStrictEqual(sum.items[1], [10, 100, 5]); // 5 units in 12h = 10/day at 100c
console.log("sales detection OK");
