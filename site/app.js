(function () {
  const D = window.GAME_DATA, E = window.Engine, fmt = E.fmt;
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const STORE = "forever-goldmaker:v1";
  const NODE_STORE = "forever-goldmaker:noDE";
  const loadNoDE = () => { try { return JSON.parse(localStorage.getItem(NODE_STORE)) || []; } catch { return []; } };

  let base = "data/", houses = [], names = {}, itemInfo = {}, apiRecipes = null, priceCache = {}, lastResult = null;

  // ---------- data loading ----------
  async function getJSON(url) {
    const r = await fetch(url, { cache: "no-cache" });
    if (!r.ok) throw new Error(url + " " + r.status);
    return r.json();
  }

  async function loadIndex() {
    let idx;
    try { idx = await getJSON(base + "houses.json"); }
    catch { base = "demo/"; idx = await getJSON(base + "houses.json"); $("demoBanner").hidden = false; }
    houses = idx.houses.filter(h => h.listings > 0);
    try { names = await getJSON(base + "item-names.json"); } catch { names = {}; }
    try { itemInfo = await getJSON(base + "item-info.json"); } catch { itemInfo = {}; }
    try { apiRecipes = await getJSON(base + "recipes-api.json"); } catch { apiRecipes = null; }
    renderHouseOptions();
    setFreshness(idx.updated);
    const hc = document.getElementById("houseCount"); if (hc) hc.textContent = houses.length;
  }

  // Friendly ruleset names per house group: shared labels from config.js, then this browser's own labels.
  const RULESETS = ["Normal", "PvP", "RP", "RP-PvP"];
  const LABEL_STORE = "forever-goldmaker:group-labels";
  const localLabels = () => { try { return JSON.parse(localStorage.getItem(LABEL_STORE)) || {}; } catch { return {}; } };
  const groupLabel = g => (window.HOUSE_GROUP_LABELS || {})[g] || localLabels()[g] || null;
  const houseName = h => `${h.faction} · ${groupLabel(h.group) || "Unlabeled (group " + h.group + ")"}`;

  const FACTION_ORDER = { Alliance: 0, Horde: 1, Blackwater: 2 };

  function renderHouseOptions() {
    const sel = $("house"), keep = sel.value;
    houses.sort((a, b) => a.group - b.group || (FACTION_ORDER[a.faction] ?? 9) - (FACTION_ORDER[b.faction] ?? 9) || a.id - b.id);
    sel.innerHTML = houses.map(h =>
      `<option value="${h.id}">${esc(houseName(h))} (${h.listings.toLocaleString()} listings)</option>`
    ).join("");
    if (keep && houses.some(h => String(h.id) === keep)) sel.value = keep;
    renderRealmType();
  }

  // Lets the user name the selected house's group right under the dropdown (saved in this browser).
  function renderRealmType() {
    const h = houses.find(x => String(x.id) === $("house").value);
    const field = $("realmTypeField");
    if (!h || (window.HOUSE_GROUP_LABELS || {})[h.group]) { field.hidden = true; return; }
    field.hidden = false;
    const cur = groupLabel(h.group) || "";
    $("realmType").innerHTML = `<option value="">Not sure (group ${h.group})</option>`
      + RULESETS.map(n => `<option ${n === cur ? "selected" : ""}>${n}</option>`).join("");
  }

  function setGroupLabel(group, value) {
    const labels = localLabels();
    if (value) labels[group] = value; else delete labels[group];
    try { localStorage.setItem(LABEL_STORE, JSON.stringify(labels)); } catch {}
    renderHouseOptions();
  }

  async function prices(houseId) {
    if (!priceCache[houseId]) priceCache[houseId] = await getJSON(`${base}prices-${houseId}.json`);
    return priceCache[houseId];
  }

  function setFreshness(iso) {
    const mins = Math.round((Date.now() - new Date(iso)) / 60000);
    const stale = mins > 120;
    const ago = mins < 60 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
    $("freshness").innerHTML = `<span class="dot ${stale ? "stale" : ""}" aria-hidden="true"></span><span><span class="long">Prices </span>updated ${ago}</span>`;
  }

  // ---------- inputs ----------
  function renderProfInputs(state) {
    $("profs").innerHTML = Object.entries(D.professions).map(([key, p]) => {
      const on = state.professions[key] != null;
      const lvl = on ? state.professions[key] : 1;
      return `<label class="prof ${on ? "" : "off"}" data-prof="${key}">
        <input type="checkbox" ${on ? "checked" : ""} aria-label="${p.name}">
        <span>${p.name}<span class="kind">${p.kind}${p.secondary ? " · secondary" : ""}</span></span>
        <input type="number" min="1" max="300" value="${lvl}" aria-label="${p.name} skill">
      </label>`;
    }).join("");
    $("profs").querySelectorAll(".prof").forEach(row => {
      const cb = row.querySelector("input[type=checkbox]");
      const num = row.querySelector("input[type=number]");
      cb.addEventListener("change", () => row.classList.toggle("off", !cb.checked));
      num.addEventListener("input", () => { if (!cb.checked) { cb.checked = true; row.classList.remove("off"); } });
    });
  }

  function readState() {
    const professions = {};
    $("profs").querySelectorAll(".prof").forEach(row => {
      if (row.querySelector("input[type=checkbox]").checked) {
        professions[row.dataset.prof] = clamp(+row.querySelector("input[type=number]").value || 1, 1, 300);
      }
    });
    return {
      house: +$("house").value,
      faction: $("faction").value,
      altDE: $("altDE").checked,
      charLevel: clamp(+$("charLevel").value || 60, 1, 60),
      gold: Math.max(0, +$("budget").value || 0),
      professions
    };
  }

  function applyState(s) {
    if (s.house && houses.some(h => h.id === s.house)) $("house").value = s.house;
    renderRealmType();
    $("faction").value = s.faction || "";
    $("altDE").checked = !!s.altDE;
    $("charLevel").value = s.charLevel ?? 60;
    $("budget").value = s.gold ?? 100;
    renderProfInputs(s);
  }

  function stateFromHash() {
    if (!location.hash.includes("p=")) return null;
    const q = new URLSearchParams(location.hash.slice(1));
    const professions = {};
    (q.get("p") || "").split(",").filter(Boolean).forEach(pair => {
      const [k, v] = pair.split(":"); if (D.professions[k]) professions[k] = +v || 1;
    });
    return { house: +q.get("h") || null, faction: q.get("f") || "", altDE: q.get("de") === "1", charLevel: +q.get("lvl") || 60, gold: +q.get("g") || 0, professions };
  }

  function shareLink(s) {
    const p = Object.entries(s.professions).map(([k, v]) => `${k}:${v}`).join(",");
    return `${location.origin}${location.pathname}#h=${s.house}&f=${s.faction}&de=${s.altDE ? 1 : 0}&lvl=${s.charLevel}&g=${s.gold}&p=${p}`;
  }

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  // ---------- results ----------
  async function run() {
    const s = readState();
    try { localStorage.setItem(STORE, JSON.stringify(s)); } catch {}
    const p = await prices(s.house);
    const house = houses.find(h => h.id === s.house);
    const faction = s.faction || (house && house.faction !== "Blackwater" ? house.faction : null);
    const res = E.recommend(D, {
      professions: s.professions, charLevel: s.charLevel, faction, budget: s.gold * 10000, prices: p, names, itemInfo, noDE: loadNoDE(), apiRecipes, canDisenchant: s.altDE || s.professions.enchanting != null
    });
    lastResult = res;
    $("plan").innerHTML = res.plan.map(x => `<li>${esc(x)}</li>`).join("");
    renderCraft(res.crafts, s);
    salesState = { known: res.salesKnown, hours: res.salesHours };
    renderGather(res.gather, s);
    renderFarms(res.farms, faction);
    renderFlips(res.flips);
    renderDisenchant(res.disenchant, res.crafts, s);
    $("nCraft").textContent = res.crafts.filter(c => !c.slowSeller).length;
    $("nGather").textContent = res.gather.unlocked.length;
    $("nFarms").textContent = res.farms.list.length + res.farms.arbitrage.length;
    $("nFlips").textContent = res.flips.length;
    labelTables();
    $("nDe").textContent = res.disenchant.length + res.crafts.filter(c => c.outlet === "disenchant").length;
  }

  // On a phone each row becomes a card: give every cell its column name to show beside the figure.
  function labelTables() {
    document.querySelectorAll(".tab table").forEach(t => {
      const heads = [...t.querySelectorAll("thead th")].map(th => th.textContent.trim());
      t.querySelectorAll("tbody tr").forEach(tr => [...tr.children].forEach((td, i) => { if (i) td.dataset.label = heads[i] || ""; }));
    });
  }

  const links = arr => `<span class="links">${arr.map(l => `<a href="${l.url}" target="_blank" rel="noopener">${esc(l.label)}</a>`).join("")}</span>`;
  const warnTags = ws => ws.map(w => `<span class="tag warn">${esc(w)}</span>`).join("");
  const table = (head, rows) => `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;

  const salesNote = n => n == null ? "" : n === 0 ? "no sales seen" : `sells ~${n < 10 ? n : Math.round(n)}/day`;
  let salesState = { known: false, hours: 0 };

  function renderCraft(list, s) {
    const el = $("tab-craft");
    const crafting = Object.keys(s.professions).filter(k => D.professions[k] && D.professions[k].kind === "crafting" || k === "mining");
    if (!crafting.length) { el.innerHTML = `<p class="empty">Tick a crafting profession (or Mining for smelting) to see what's profitable to make.</p>`; return; }
    if (!list.length) { el.innerHTML = `<p class="empty">Nothing in your recipe list is profitable on this auction house right now (10%+ margin after the AH cut).</p>`; return; }
    const main = list.filter(c => !c.slowSeller), slow = list.filter(c => c.slowSeller);
    const head = `<th>Make</th><th class="num">Mats cost</th><th class="num">Sells for</th><th class="num">Profit each</th><th class="num">Suggested batch</th><th class="num">Batch profit</th>`;
    const row = c => `<tr>
        <td><span class="name">${esc(c.name)}${c.makesQty > 1 ? ` ×${c.makesQty}` : ""}</span>
          <span class="meta">${esc(D.professions[c.prof].name)}${c.skill != null ? ` ${c.skill}` : ""} · ${c.reagents.map(r => `${r.qty}× ${esc(r.name)}${r.source === "vendor" ? " (vendor)" : ""}`).join(", ")}</span>
          ${c.outlet === "disenchant" ? `<span class="tag own">Disenchant it (beats selling${c.sellRevenue != null ? ` at ${fmt(c.sellRevenue)}` : ""})</span>` : ""}${c.deHint ? `<span class="tag">${esc(c.deHint)}</span>` : ""}${c.gatherable.length ? `<span class="tag own">You can gather: ${esc(c.gatherable.join(", "))}</span>` : ""}${warnTags(c.warnings)}</td>
        <td class="num">${fmt(c.cost)}</td>
        <td class="num">${fmt(c.revenue)}<span class="meta">${c.outlet === "disenchant" ? "as mats" : c.sellsPerDay != null ? salesNote(c.sellsPerDay) : `${c.listed.toLocaleString()} listed`}</span></td>
        <td class="num good">${fmt(c.profit)}<span class="meta">${Math.round(c.margin * 100)}%</span></td>
        <td class="num">${c.batch ? c.batch : c.needGold ? `<span class="bad">need ${fmt(c.needGold)}</span>` : "—"}</td>
        <td class="num good">${c.batch ? fmt(c.batchProfit) : "—"}</td>
      </tr>`;
    el.innerHTML = (main.length ? table(head, main.map(row).join("")) : `<p class="empty">Nothing profitable here sells at least once a day right now.</p>`)
      + (slow.length ? `<details class="slow"><summary>${slow.length} more that rarely sell (under 1 a day)</summary>${table(head, slow.map(row).join(""))}</details>` : "")
      + `<p class="muted small">Profit is after the 5% AH cut, buying mats at market price. "Sells for" uses what the item actually sold for between scans when we've seen it sell, otherwise its cheapest listings. ${salesState.known
          ? `Suggested batch is about two days of sales (from ${salesState.hours} hours of scans in the last week), capped by your gold.`
          : `Sales data is still collecting (${salesState.hours} of 12 hours needed), so batches are capped by how much is listed for now.`} If you gather a mat yourself, that's still its real cost: you could have sold it raw.</p>`;
  }

  function renderGather(g, s) {
    const el = $("tab-gather");
    const gathering = Object.keys(s.professions).filter(k => D.professions[k].kind === "gathering");
    if (!gathering.length) { el.innerHTML = `<p class="empty">Tick Herbalism, Mining, Skinning or Fishing to see what's worth farming. No gathering profession? Check <em>Raw farming</em>.</p>`; return; }
    const row = x => `<tr>
      <td><span class="name">${esc(x.name)}</span><span class="meta">${esc(D.professions[x.prof].name)} ${x.skill}${x.unlocked ? "" : ` · need ${x.skillGap} more skill`}</span>
        <span class="meta">${x.parts.map(p => `${p.avg}× ${esc(p.name)} @ ${p.unit == null ? "no data" : fmt(p.unit)}`).join(" · ")}</span>${warnTags(x.warnings)}</td>
      <td>${esc(x.zones.join(", "))}${x.note ? `<span class="meta">${esc(x.note)}</span>` : ""}</td>
      <td class="num ${x.valuePerGather ? "good" : "muted"}">${x.valuePerGather ? fmt(x.valuePerGather) : "no data"}${x.sellsPerDay != null ? `<span class="meta">${salesNote(x.sellsPerDay)}</span>` : ""}</td>
      <td>${links(x.links)}</td></tr>`;
    const head = `<th>Farm</th><th>Best zones</th><th class="num">Value per gather</th><th>Maps &amp; routes</th>`;
    el.innerHTML = (g.unlocked.length ? table(head, g.unlocked.map(row).join("")) : `<p class="empty">No sources unlocked yet at your skill.</p>`)
      + (g.nextUp.length ? `<h3 class="subhead">Worth leveling toward</h3>` + table(head, g.nextUp.map(row).join("")) : "")
      + `<p class="muted small">Value per gather = average yield × market price, after the AH cut. Yields are estimates; Forever adds rare "scarce" materials on top. Wowhead's item page shows where it's gathered; GatherMate2 records nodes as you go.</p>`;
  }

  function renderFarms(f, faction) {
    const el = $("tab-farms");
    const part = p => `${esc(p.name)} ${p.rare ? `(${+(p.avg * 100).toFixed(1)}% chance)` : `×${p.avg}`} @ ${p.unit == null ? "no data" : fmt(p.unit)}${p.how && p.how !== "AH" ? ` <em>(${esc(p.how)})</em>` : ""}`;
    let html = "";
    if (f.list.length) {
      html += table(`<th>Farm</th><th>Where</th><th class="num">Value per</th><th>Maps &amp; routes</th>`,
        f.list.map(x => `<tr><td><span class="name">${esc(x.name)}</span>
            <span class="meta">Level ${x.minLevel}+${x.faction ? ` · ${esc(x.faction)} only` : ""} · ${x.parts.map(part).join(" · ")}</span>
            ${x.jackpots.map(j => `<span class="tag own">Jackpot: ${esc(j.name)} ${fmt(j.unit)}</span>`).join("")}
            ${x.note ? `<span class="meta">${esc(x.note)}</span>` : ""}${warnTags(x.warnings)}</td>
          <td>${esc(x.zones.join(", "))}</td>
          <td class="num ${x.valuePerUnit ? "good" : "muted"}">${x.valuePerUnit ? fmt(x.valuePerUnit) : "no data"}<span class="meta">per ${esc(x.unit)}</span></td>
          <td>${links(x.links)}</td></tr>`).join(""));
    } else html += `<p class="empty">No raw farms for your level yet.</p>`;
    if (f.arbitrage.length) {
      html += `<h3 class="subhead">Turn-in arbitrage</h3>` + table(`<th>Turn-in</th><th class="num">Buy inputs</th><th class="num">Sell reward</th><th class="num">Profit</th>`,
        f.arbitrage.map(a => `<tr><td><span class="name">${esc(a.name)}</span><span class="meta">${esc(a.inputs.join(" + "))} → ${esc(a.outputs.join(" + "))} · ${esc(a.npc)}</span>${warnTags(a.warnings)}</td>
          <td class="num">${fmt(a.cost)}</td><td class="num">${fmt(a.revenue)}</td><td class="num good">${fmt(a.profit)}</td></tr>`).join(""));
    }
    html += `<p class="muted small">No profession needed. Each item is valued at its best outlet after fees: the AH, an NPC turn-in, or a vendor. Rare drops are counted at their odds, so a 1% chance at a 7g item adds 7s per attempt.${faction ? ` Showing ${esc(faction)} farms.` : " Pick your faction to hide farms you can't do."}</p>`;
    el.innerHTML = html;
    el.querySelectorAll("[data-node]").forEach(a => a.addEventListener("click", e => {
      e.preventDefault();
      const list = loadNoDE(); list.push(+a.dataset.node);
      try { localStorage.setItem(NODE_STORE, JSON.stringify([...new Set(list)])); } catch {}
      run();
    }));
    const reset = el.querySelector("#resetNoDE");
    if (reset) reset.addEventListener("click", e => { e.preventDefault(); try { localStorage.removeItem(NODE_STORE); } catch {} run(); });
  }

  const QUALITY_NAME = { 2: "Green", 3: "Blue", 4: "Purple" };
  function renderDisenchant(list, crafts, s) {
    const el = $("tab-de");
    const ench = s.professions.enchanting;
    const deParts = parts => parts.map(p => `${+p.avg.toFixed(3)}× ${esc(p.name)} @ ${p.unit == null ? "no data" : fmt(p.unit)}`).join(" · ");
    const canDE = ench != null || s.altDE;
    let html = canDE ? "" : `<p class="muted small">Tick Enchanting, or "I have an alt or friend who can disenchant", to count disenchanting as a way to sell your crafts. The list below still shows gear to buy for an enchanter.</p>`;
    if (list.length) {
      html += `<h3 class="subhead" style="margin-top:0">Buy &amp; disenchant</h3>` + table(
        `<th>Item</th><th class="num">Buy at</th><th class="num">Expected mats</th><th class="num">Profit each</th>`,
        list.map(d => `<tr><td><span class="name">${esc(d.name)}</span>
            <span class="meta">${QUALITY_NAME[d.quality]} · item level ${d.ilvl} · ${d.listed} listed</span>
            <span class="meta">${deParts(d.parts)}</span>
            ${d.affordable ? "" : `<span class="tag warn">Over your gold</span>`}
            <span class="links"><a href="https://www.wowhead.com/forever/item=${d.itemId}" target="_blank" rel="noopener">Wowhead</a>
            <a href="#" data-node="${d.itemId}" title="Hide this item if the game won't let you disenchant it">Can't disenchant?</a></span></td>
          <td class="num">${fmt(d.buyAt)}</td><td class="num">${fmt(d.deValue)}</td>
          <td class="num good">${fmt(d.profit)}<span class="meta">${Math.round(d.margin * 100)}%</span></td></tr>`).join(""));
    } else html += `<p class="empty">No gear on this auction house is cheaper than its disenchant value right now. Item details fill in over the first few hourly updates.</p>`;
    const craftDE = crafts.filter(c => c.outlet === "disenchant" || c.deHint)
      .sort((x, y) => (y.deRevenue - y.cost) - (x.deRevenue - x.cost));
    if (craftDE.length) {
      html += `<h3 class="subhead">Craft &amp; disenchant</h3>
        <p class="muted small">Make it with your crafting profession, mail it to your enchanter, disenchant it and sell the mats. Ranked by profit per craft.</p>` +
        table(`<th>Make</th><th class="num">Mats cost</th><th class="num">Disenchant value</th><th class="num">Profit each</th><th class="num">Batch</th>`,
        craftDE.map(c => {
          const profit = c.deRevenue - c.cost;
          const batch = c.cost > 0 ? Math.min(40, Math.floor(s.gold * 10000 / c.cost)) : 40;
          return `<tr><td><span class="name">${esc(c.name)}</span>
            <span class="meta">${esc(D.professions[c.prof].name)}${c.skill != null ? ` ${c.skill}` : ""} · ${c.reagents.map(r => `${r.qty}× ${esc(r.name)}${r.source === "vendor" ? " (vendor)" : ""}`).join(", ")}</span>
            ${c.de ? `<span class="meta">${QUALITY_NAME[c.de.quality] || ""} · item level ${c.de.ilvl} · ${deParts(c.de.parts)}</span>` : ""}
            ${c.sellRevenue != null ? `<span class="tag">Sells for ${fmt(c.sellRevenue)} on the AH</span>` : `<span class="tag">Not listed on the AH</span>`}${c.deHint ? `<span class="tag warn">${esc(c.deHint)}</span>` : ""}${warnTags(c.warnings)}</td>
            <td class="num">${fmt(c.cost)}</td><td class="num">${fmt(c.deRevenue)}</td>
            <td class="num good">${fmt(profit)}<span class="meta">${c.cost ? Math.round(profit / c.cost * 100) + "%" : ""}</span></td>
            <td class="num">${batch || `<span class="bad">need ${fmt(c.cost)}</span>`}</td></tr>`;
        }).join(""));
    } else if (canDE) html += `<p class="empty">None of your crafts are worth more disenchanted than their mats cost right now.</p>`;
    const hidden = loadNoDE();
    if (hidden.length) html += `<p class="muted small">${hidden.length} item(s) marked as not disenchantable in this browser. <a href="#" id="resetNoDE">Show them again</a></p>`;
    html += `<p class="muted small">Recipes imported from Blizzard don't say what skill they need, so check you know a pattern before buying mats. Any Enchanting skill can disenchant anything in Forever. Expected value uses the classic disenchant odds (greens: mostly dust for armor, mostly essence for weapons, 5% shard; blues: a shard; purples: Nexus Crystals), with each mat at its best outlet after the AH cut. Gear prices are the cheapest listing of that item, so random-suffix versions ("of the Monkey") are grouped together. Odds are from the original game and not yet confirmed for Forever.</p>`;
    el.innerHTML = html;
    el.querySelectorAll("[data-node]").forEach(a => a.addEventListener("click", e => {
      e.preventDefault();
      const list = loadNoDE(); list.push(+a.dataset.node);
      try { localStorage.setItem(NODE_STORE, JSON.stringify([...new Set(list)])); } catch {}
      run();
    }));
    const reset = el.querySelector("#resetNoDE");
    if (reset) reset.addEventListener("click", e => { e.preventDefault(); try { localStorage.removeItem(NODE_STORE); } catch {} run(); });
  }

  function renderFlips(list) {
    const el = $("tab-flips");
    if (!salesState.known) { el.innerHTML = `<p class="empty">Flips need real sales, not just listings. Sales data is still collecting: ${salesState.hours} of 12 hours of back-to-back scans so far.</p>`; return; }
    if (!list.length) { el.innerHTML = `<p class="empty">No flips right now. A flip needs an item listed 30%+ below what it has actually been selling for, that sells at least once a day, and that you can afford.</p>`; return; }
    el.innerHTML = table(`<th>Item</th><th class="num">Cheapest now</th><th class="num">Has sold for</th><th class="num">Sold per day</th><th class="num">Profit each</th><th class="num">Buy up to</th>`,
      list.map(f => `<tr><td><span class="name">${esc(f.name)}</span><span class="meta">${f.listed.toLocaleString()} listed · ${f.soldUnits.toLocaleString()} seen selling this week</span>
          <span class="links"><a href="https://www.wowhead.com/forever/item=${f.itemId}" target="_blank" rel="noopener">Wowhead</a></span></td>
        <td class="num">${fmt(f.buyAt)}<span class="meta">${Math.round(f.discount * 100)}% under</span></td>
        <td class="num">${fmt(f.soldAt)}</td>
        <td class="num">${f.perDay < 10 ? f.perDay : Math.round(f.perDay)}<span class="meta">buy ~${f.canSell} max</span></td>
        <td class="num good">${fmt(f.unitProfit)}</td><td class="num">${fmt(f.maxBuy)}</td></tr>`).join(""))
      + `<p class="muted small">"Has sold for" is the average price of listings we saw sell between scans in the last week, not what's posted. Buy only listings at or below "Buy up to", and no more than about two days of sales. Prices are up to an hour old, so someone may beat you to it.</p>`;
  }

  // ---------- auction house finder ----------
  function parseMoney(str) {
    const s = String(str).toLowerCase();
    let total = 0, hit = false;
    for (const [re, mult] of [[/(\d+(?:\.\d+)?)\s*g/, 10000], [/(\d+)\s*s/, 100], [/(\d+)\s*c/, 1]]) {
      const m = s.match(re); if (m) { total += parseFloat(m[1]) * mult; hit = true; }
    }
    if (!hit && /^\s*\d+(\.\d+)?\s*$/.test(s)) total = parseFloat(s) * 10000; // bare number = gold
    return Math.round(total);
  }

  function setupFinder() {
    const common = [2447, 765, 785, 2450, 3356, 3821, 8838, 13463, 2770, 2771, 2772, 3858, 10620, 2318, 4234, 2589, 4306, 4338, 14047];
    $("finderItem").innerHTML = common.map(id => `<option value="${id}">${esc(D.items[id].name)}</option>`).join("");
    $("finderGo").addEventListener("click", async () => {
      const id = $("finderItem").value, seen = parseMoney($("finderPrice").value);
      if (!seen) { $("finderOut").innerHTML = `<li>Enter a price like 1g 20s.</li>`; return; }
      const rows = [];
      for (const h of houses) {
        try {
          const p = (await prices(h.id)).items[id];
          if (p) rows.push({ h, diff: Math.abs(p[0] - seen) / seen, min: p[0] });
        } catch {}
      }
      rows.sort((a, b) => a.diff - b.diff);
      $("finderOut").innerHTML = rows.slice(0, 3).map(r => {
        const cur = groupLabel(r.h.group) || "";
        const locked = (window.HOUSE_GROUP_LABELS || {})[r.h.group];
        return `<li><a href="#" data-house="${r.h.id}">${esc(houseName(r.h))}</a>: cheapest ${fmt(r.min)}
          ${locked ? "" : `<label class="small muted">This is
            <select data-group="${r.h.group}"><option value="">(pick realm type)</option>${RULESETS.map(n => `<option ${n === cur ? "selected" : ""}>${n}</option>`).join("")}</select></label>`}</li>`;
      }).join("") || `<li>No house lists that item right now.</li>`;
      $("finderOut").querySelectorAll("a").forEach(a => a.addEventListener("click", e => {
        e.preventDefault(); $("house").value = a.dataset.house; run();
      }));
      $("finderOut").querySelectorAll("select[data-group]").forEach(sel => sel.addEventListener("change", () => {
        setGroupLabel(sel.dataset.group, sel.value);
        $("finderOut").querySelectorAll("a").forEach(a => { a.textContent = houseName(houses.find(h => h.id == a.dataset.house)); });
      }));
    });
  }

  // ---------- boot ----------
  async function boot() {
    try { await loadIndex(); }
    catch (e) { $("plan").innerHTML = `<li class="bad">Couldn't load auction data (${esc(e.message)}).</li>`; return; }
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(STORE)); } catch {}
    const initial = stateFromHash() || saved || { house: window.DEFAULT_HOUSE_ID, charLevel: 60, gold: 100, professions: { herbalism: 150, alchemy: 150 } };
    applyState(initial);
    setupFinder();

    document.querySelectorAll(".tabs button").forEach(b => b.addEventListener("click", () => {
      document.querySelectorAll(".tabs button").forEach(x => x.classList.toggle("active", x === b));
      document.querySelectorAll(".tab").forEach(t => t.hidden = t.id !== "tab-" + b.dataset.tab);
    }));
    $("go").addEventListener("click", run);
    $("house").addEventListener("change", () => { renderRealmType(); run(); });
    $("realmType").addEventListener("change", () => {
      const h = houses.find(x => String(x.id) === $("house").value);
      if (h) setGroupLabel(h.group, $("realmType").value);
    });
    $("share").addEventListener("click", async () => {
      const link = shareLink(readState());
      try { await navigator.clipboard.writeText(link); $("shareMsg").textContent = "Link copied. Send it to a friend, or bookmark it."; }
      catch { $("shareMsg").textContent = link; }
    });
    run();
  }
  boot();
})();
