#!/usr/bin/env node
// Diagnostic: does Blizzard's API serve WoW Forever profession and recipe data?
// Tries the retail-style endpoints under static-forever-{region} and prints what comes back.
const REGION = (process.env.REGION || "us").toLowerCase();
const API = `https://${REGION}.api.blizzard.com`;
const NS = [`static-forever-${REGION}`, `static-classic-${REGION}`];

async function token() {
  const r = await fetch("https://oauth.battle.net/token", { method: "POST",
    headers: { Authorization: "Basic " + Buffer.from(`${process.env.BLIZZARD_CLIENT_ID}:${process.env.BLIZZARD_CLIENT_SECRET}`).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded" }, body: "grant_type=client_credentials" });
  return (await r.json()).access_token;
}
const tok = await token();
async function get(p, ns) {
  const u = new URL(p.startsWith("http") ? p : API + p); u.searchParams.set("namespace", ns); u.searchParams.set("locale", "en_US");
  const r = await fetch(u, { headers: { Authorization: `Bearer ${tok}` } });
  let body = null; try { body = await r.json(); } catch {}
  return { status: r.status, body };
}
const short = o => JSON.stringify(o).slice(0, 700);

for (const ns of NS) {
  console.log(`\n=== namespace ${ns}`);
  const idx = await get("/data/wow/profession/index", ns);
  console.log("profession/index", idx.status, short(idx.body));
  const lw = await get("/data/wow/profession/165", ns);
  console.log("profession/165", lw.status, short(lw.body));
  const tiers = lw.body?.skill_tiers || [];
  for (const t of tiers.slice(0, 3)) {
    const tier = await get(`/data/wow/profession/165/skill-tier/${t.id}`, ns);
    const cats = tier.body?.categories || [];
    const n = cats.reduce((s, c) => s + (c.recipes?.length || 0), 0);
    console.log(`skill-tier ${t.id} (${t.name})`, tier.status, `min ${tier.body?.minimum_skill_level} max ${tier.body?.maximum_skill_level}`, `${cats.length} categories, ${n} recipes`);
    const first = cats.flatMap(c => c.recipes || []).slice(0, 2);
    for (const rc of first) { const r = await get(`/data/wow/recipe/${rc.id}`, ns); console.log(" recipe", rc.id, r.status, short(r.body)); }
  }
  // Known classic recipe spell ids for Leatherworking (Embossed Leather Gloves 3756, Fine Leather Belt 3763)
  for (const id of [3756, 3763]) { const r = await get(`/data/wow/recipe/${id}`, ns); console.log("recipe by spell id", id, r.status, short(r.body)); }
}
