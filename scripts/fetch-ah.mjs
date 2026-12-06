#!/usr/bin/env node
// Pulls every WoW Forever auction house in a region from Blizzard's Game Data API and writes
// compact price files for the website. No dependencies (Node 18+).
//
// Env:
//   BLIZZARD_CLIENT_ID / BLIZZARD_CLIENT_SECRET  (from https://develop.battle.net)
//   REGION        us | eu | kr | tw          (default us)
//   RULESET_ID    ruleset to list houses from (default: first one the API returns)
//   OUT_DIR       where to write JSON          (default site/data)
//   SITE_URL      your published site URL; used to carry price history + item names between runs
//   MOCK_DIR      read API responses from local JSON files instead of the network (tests)
//
// Forever API notes (unofficial as of Nov 2026, see README): realms don't exist; auction houses hang
// off rulesets under the dynamic-forever-{region} namespace.

import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { aggregateListings, normalizeAuctions, updateHistory, summarizeHistory, factionFromName,
         snapshotOf, detectSales, updateSalesHistory, summarizeSales } from "./lib/aggregate.mjs";

const REGION = (process.env.REGION || "us").toLowerCase();
const OUT_DIR = process.env.OUT_DIR || "site/data";
const SITE_URL = (process.env.SITE_URL || "").replace(/\/$/, "");
const MOCK_DIR = process.env.MOCK_DIR;
// Last scan's full listing snapshots (kept in the GitHub Actions cache, not on the site) for sales detection.
const SNAP_DIR = process.env.SNAP_DIR || ".cache/snapshots";
const MAX_ITEM_LOOKUPS = Number(process.env.MAX_ITEM_LOOKUPS || process.env.MAX_NAME_LOOKUPS || 800);
const QUALITY = { POOR: 0, COMMON: 1, UNCOMMON: 2, RARE: 3, EPIC: 4, LEGENDARY: 5 };
const API = `https://${REGION}.api.blizzard.com`;
const DYNAMIC = `dynamic-forever-${REGION}`;
const STATIC = `static-forever-${REGION}`;

let token = null;

async function getToken() {
  if (MOCK_DIR) return "mock";
  const id = process.env.BLIZZARD_CLIENT_ID, secret = process.env.BLIZZARD_CLIENT_SECRET;
  if (!id || !secret) throw new Error("Set BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET");
  const res = await fetch("https://oauth.battle.net/token", {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(`${id}:${secret}`).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "grant_type=client_credentials"
  });
  if (!res.ok) throw new Error(`OAuth failed: ${res.status} ${await res.text()}`);
  return (await res.json()).access_token;
}

/** GET an API path (or absolute href) with a namespace. Returns parsed JSON, or null on 404. */
async function api(pathOrHref, namespace, { retries = 3 } = {}) {
  if (MOCK_DIR) return mockApi(pathOrHref);
  const url = new URL(pathOrHref.startsWith("http") ? pathOrHref : API + pathOrHref);
  url.searchParams.set("namespace", namespace);
  url.searchParams.set("locale", "en_US");
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 404) return null;
    if (res.ok) return res.json();
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    throw new Error(`GET ${url.pathname} -> ${res.status}`);
  }
}

async function mockApi(p) {
  const clean = new URL(p, "https://x").pathname.replace(/^\/+|\/+$/g, "").replace(/\//g, "_");
  try { return JSON.parse(await fs.readFile(path.join(MOCK_DIR, clean + ".json"), "utf8")); }
  catch { return null; }
}

/** Some responses inline arrays, some return { href } links. Resolve either. */
async function resolveList(field, namespace) {
  if (!field) return [];
  if (Array.isArray(field)) return field;
  if (field.href) {
    const body = await api(field.href, namespace);
    return body?.auctions || [];
  }
  return [];
}

async function readPrevious(name) {
  // Prefer a local copy (local runs), then the published site (GitHub Actions runs).
  try { return JSON.parse(await fs.readFile(path.join(OUT_DIR, name), "utf8")); } catch {}
  if (!SITE_URL || MOCK_DIR) return null;
  try {
    const res = await fetch(`${SITE_URL}/data/${name}`);
    if (res.ok) return await res.json();
  } catch {}
  return null;
}

/**
 * Import every profession's recipes from the Forever static API (crafted item + reagents).
 * Runs at most once a day; otherwise reuses the copy on the live site. The API doesn't give the
 * skill a recipe needs, so imported recipes carry no skill level.
 */
const PROF_KEYS = { 171: "alchemy", 164: "blacksmithing", 333: "enchanting", 202: "engineering", 165: "leatherworking",
  197: "tailoring", 185: "cooking", 129: "firstaid" };
async function importRecipes(now) {
  const prev = await readPrevious("recipes-api.json");
  if (prev && !process.env.FORCE_RECIPES && now - new Date(prev.updated) < 86400000) return prev;
  const out = { updated: now.toISOString(), recipes: [] };
  try {
    const idx = await api("/data/wow/profession/index", STATIC);
    for (const p of idx?.professions || []) {
      const key = PROF_KEYS[p.id];
      if (!key) continue;
      const prof = await api(`/data/wow/profession/${p.id}`, STATIC);
      for (const t of prof?.skill_tiers || []) {
        const tier = await api(`/data/wow/profession/${p.id}/skill-tier/${t.id}`, STATIC);
        for (const cat of tier?.categories || []) {
          for (const rc of cat.recipes || []) {
            const r = await api(`/data/wow/recipe/${rc.id}`, STATIC);
            const item = r && (r.crafted_item || r.alliance_crafted_item || r.horde_crafted_item);
            if (!item?.id || !r.reagents?.length) continue;
            const qty = r.crafted_quantity?.value ?? r.crafted_quantity?.minimum ?? 1;
            out.recipes.push({ p: key, id: r.id, n: r.name, c: cat.name || null, i: item.id, q: qty,
              r: r.reagents.map(x => [x.reagent.id, x.quantity]) });
          }
        }
      }
    }
    console.log(`recipes imported: ${out.recipes.length}`);
    return out.recipes.length ? out : (prev || out);
  } catch (e) {
    console.log(`recipe import failed (${e.message}); keeping previous copy`);
    return prev || out;
  }
}

async function main() {
  token = await getToken();
  const now = process.env.NOW ? new Date(process.env.NOW) : new Date(); // NOW: tests only

  // 1. Pick a ruleset to read the house list from. (As of launch every ruleset returns the same houses.)
  let rulesetId = process.env.RULESET_ID;
  if (!rulesetId) {
    const idx = await api("/data/wow/ruleset/index", DYNAMIC);
    rulesetId = idx?.rulesets?.[0]?.id ?? 2;
  }

  // 2. House index (the trailing slash matters on this endpoint).
  const index = await api(`/data/wow/ruleset/${rulesetId}/auctions/`, DYNAMIC);
  const houses = (index?.auctions || []).map(h => ({ id: h.id, name: h.name || h.key?.name || `House ${h.id}` }));
  if (!houses.length) throw new Error("No auction houses returned. The Forever API may have changed; see README.");
  houses.sort((a, b) => a.id - b.id);

  await fs.mkdir(OUT_DIR, { recursive: true });
  const names = (await readPrevious("item-names.json")) || {};
  // id -> [name, quality 0-5, item level, item class id (2 weapon, 4 armor), equippable 0/1], or null if unknown to the API
  const info = (await readPrevious("item-info.json")) || {};
  const houseMeta = [];
  const seenCounts = new Map();
  const gearIds = new Set(); // non-commodity listings are gear: look these up first (disenchanting needs them)
  const recipes = await importRecipes(now);
  await fs.mkdir(OUT_DIR, { recursive: true });
  await fs.writeFile(path.join(OUT_DIR, "recipes-api.json"), JSON.stringify(recipes));
  const craftedIds = new Set(recipes.recipes.map(r => String(r.i)));

  // Group = the Nth house of each faction (by id). Live data lists ids in runs of the same faction
  // (110-112 Alliance, 113-115 Horde, 116-118 Blackwater, ...), so ids alone can't be chunked in threes.
  const factionRank = new Map();
  for (let i = 0; i < houses.length; i++) {
    const h = houses[i];
    const group = (factionRank.get(factionFromName(h.name)) || 0) + 1;
    factionRank.set(factionFromName(h.name), group);
    const house = await api(`/data/wow/ruleset/${rulesetId}/auctions/${h.id}`, DYNAMIC);
    let raw = [];
    const gearAuctionIds = new Set();
    if (house) {
      const gear = await resolveList(house.auctions, DYNAMIC);
      for (const a of gear) { if (a.item?.id) gearIds.add(String(a.item.id)); gearAuctionIds.add(a.id); }
      raw = raw.concat(gear);
      let commodities = await resolveList(house.commodities, DYNAMIC);
      if (!commodities.length) {
        const c = await api(`/data/wow/ruleset/${rulesetId}/auctions/${h.id}/commodities`, DYNAMIC);
        commodities = c?.auctions || [];
      }
      raw = raw.concat(commodities);
    }
    const items = aggregateListings(normalizeAuctions(raw));
    const prevHistory = await readPrevious(`history-${h.id}.json`);
    const history = updateHistory(prevHistory, items, now);
    const avg7 = summarizeHistory(history, now);

    // Sales: compare with the previous scan of this house.
    const snap = { t: now.toISOString(), a: snapshotOf(raw, gearAuctionIds) };
    const snapFile = path.join(SNAP_DIR, `snap-${h.id}.json.gz`);
    let prevSnap = null;
    try { prevSnap = JSON.parse(zlib.gunzipSync(await fs.readFile(snapFile))); } catch {}
    const gapHours = prevSnap ? (now - new Date(prevSnap.t)) / 3600000 : 0;
    const sold = raw.length ? detectSales(prevSnap?.a, snap.a, gapHours) : {};
    if (raw.length) updateSalesHistory(history, sold, gapHours, now);
    const sales = summarizeSales(history, now);
    if (raw.length) {
      await fs.mkdir(SNAP_DIR, { recursive: true });
      await fs.writeFile(snapFile, zlib.gzipSync(JSON.stringify(snap)));
    }

    await fs.writeFile(path.join(OUT_DIR, `prices-${h.id}.json`),
      JSON.stringify({ houseId: h.id, updated: now.toISOString(), items, avg7, sales }));
    await fs.writeFile(path.join(OUT_DIR, `history-${h.id}.json`), JSON.stringify(history));

    for (const [id, s] of Object.entries(items)) seenCounts.set(id, (seenCounts.get(id) || 0) + s[3]);
    houseMeta.push({
      id: h.id, name: h.name, faction: factionFromName(h.name), group,
      listings: raw.length, items: Object.keys(items).length
    });
    console.log(`house ${h.id} (${h.name}, group ${group}): ${raw.length} listings, ${Object.keys(items).length} items, ` +
      (prevSnap ? `${gapHours.toFixed(1)}h since last scan, ${Object.keys(sold).length} items sold` + (gapHours > 12 ? " (gap too long, sales skipped)" : "") : "no previous scan yet") +
      `, ${sales.hours}h of sales data`);
  }

  // 3. Look up item details (name, quality, item level, type) for items we haven't seen before.
  //    Gear first, then the most-listed items. The Forever item API doesn't cover every item yet.
  // Crafted items first (craft-to-disenchant needs their quality even when none are listed), then gear.
  for (const id of craftedIds) if (!seenCounts.has(id)) seenCounts.set(id, 0);
  const unknown = [...seenCounts.entries()].filter(([id]) => !(id in info))
    .sort((a, b) => (craftedIds.has(b[0]) - craftedIds.has(a[0])) || (gearIds.has(b[0]) - gearIds.has(a[0])) || (b[1] - a[1]));
  let looked = 0;
  for (const [id] of unknown.slice(0, MAX_ITEM_LOOKUPS)) {
    try {
      const item = await api(`/data/wow/item/${id}`, STATIC);
      info[id] = item ? [item.name ?? null, QUALITY[item.quality?.type] ?? null, item.level ?? null,
                         item.item_class?.id ?? null, item.is_equippable ? 1 : 0] : null;
      if (item?.name) names[id] = item.name; else if (!(id in names)) names[id] = null;
      looked++;
    } catch { /* leave for next run */ }
  }
  console.log(`item lookups: ${looked} (${unknown.length - looked} still unknown)`);

  await fs.writeFile(path.join(OUT_DIR, "item-info.json"), JSON.stringify(info));
  await fs.writeFile(path.join(OUT_DIR, "item-names.json"), JSON.stringify(names));
  await fs.writeFile(path.join(OUT_DIR, "houses.json"),
    JSON.stringify({ region: REGION, rulesetId: Number(rulesetId), updated: now.toISOString(), houses: houseMeta }, null, 1));
  console.log(`done: ${houseMeta.length} houses, ${Object.keys(names).length} item names cached`);
}

main().catch(err => { console.error(err); process.exit(1); });
