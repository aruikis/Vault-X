// Regression harness for the 1.136.0 on-device failures (Nov 27, 2026).
// DIAGNOSIS ONLY — runs the real bridge against a fully mocked backend.
//
// Scenario A — Anthony's exact repro (Home -> Profile -> Home):
//   The device holds a GOOD durable cache (items + prices, Lego rows
//   included). Cold open serves it: total is correct. The server then
//   answers the background refreshes with count-consistent SMALLER
//   sets (its own count header matches the smaller set, so the
//   v1.136.0 completeness check cannot see anything wrong):
//     - prices without the Lego price rows (the case 1.136.0 DID
//       guard: union merge + priceMap fallback), and
//     - items without the 4 Lego ITEM rows (never guarded: the items
//       refresh replaces the durable set wholesale).
//   The next getFinance recompute (what returning to Home triggers,
//   because the refresh landing drops the handler result cache) must
//   still show the Lego value. On the shipped 1.136.0 code it does
//   not: legoQty and legoValue both go to 0 — the total drops by
//   exactly the Lego value, matching Anthony's $8,159 -> $6,618.
//
// Scenario B — rejection poisoning (the "library/collection broken"
// mechanism): on a device with NO durable cache, a prices load that
// rejects (v1.136.0's new completeness throw) leaves the rejected
// promise cached in loadDurable, so every later prices consumer
// keeps failing for the whole session even after the server
// recovers.
import fs from "node:fs";

// ---- localStorage stub (shared across "cold opens") -------------------------
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  key: (i) => [...store.keys()][i] ?? null,
  get length() { return store.size; },
};

// ---- fixture ------------------------------------------------------------------
const OWNER_AUTH_ID = "e2405ad4-1736-47b7-85f2-f4f897ce49d0";
const OWNER_CODE = "MC-XFU8-Z5WD";

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function jwtFor(authId) {
  return b64url({ alg: "none", typ: "JWT" }) + "."
    + b64url({ sub: authId, email: "navrepro@example.test" }) + ".sig";
}
function setSession(authId) {
  store.set("vx_sb_session", JSON.stringify({
    access_token: jwtFor(authId), refresh_token: "refresh-" + authId,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  }));
}

const profiles = [
  { id: "p0", collector_id: OWNER_CODE, username: "ARuikis", trust_score: 0,
    created_at: "2026-11-03T01:08:30.041067+00:00", auth_user_id: OWNER_AUTH_ID,
    photo_url: "https://example.test/anthony.jpg",
    prefs: { theme: "rainbow", gridCols: 2, shareCollection: true } },
];

// Owned items: 10 cards (qty 2 each) + the 4 Lego sets (qty 1 each).
const itemsFull = [];
for (let i = 0; i < 10; i++) {
  const n = String(i + 1).padStart(4, "0");
  itemsFull.push({
    id: i + 1, owner_collector_id: OWNER_CODE,
    item_key: "card:1:" + n + ":Regular",
    display_name: "Fixture Card " + n, qty: 2, kind: "card",
    meta: { uid: "1:" + n, finish: "Regular", rarity: "Common", set: "The First Chapter", number: n },
    unit_paid: 1, created_at: "2026-11-01T00:00:00Z",
  });
}
const LEGO_VALUES = [100, 200, 300, 400];
const LEGO_TOTAL = LEGO_VALUES.reduce((a, b) => a + b, 0); // 1000
for (let i = 0; i < 4; i++) {
  itemsFull.push({
    id: 100 + i, owner_collector_id: OWNER_CODE,
    item_key: "game:lego:" + (1001 + i),
    display_name: "Fixture Lego " + (1001 + i), qty: 1, kind: "game",
    meta: { game: "lego", gameCardId: 1001 + i, sealed: false },
    unit_paid: 50, created_at: "2026-11-01T00:00:00Z",
  });
}
// The smaller, count-consistent items set: the 4 Lego item rows are gone.
const itemsSmall = itemsFull.filter((r) => r.kind !== "game");

// Full prices table: 2,500 rows, Lego rows at the tail (item_key order).
function buildPrices(cardValue, includeLego) {
  const rows = [];
  for (let i = 0; i < 10; i++) {
    rows.push({ item_key: itemsFull[i].item_key, kind: "card", display_name: itemsFull[i].display_name,
      unit_value: cardValue, jpy_value: null, source_label: "fixture", tcgplayer_id: null });
  }
  for (let i = 0; i < 2486; i++) {
    rows.push({ item_key: "card:9:" + (9000 + i) + ":Regular", kind: "card",
      display_name: "Unowned " + i, unit_value: 5, jpy_value: null, source_label: "fixture", tcgplayer_id: null });
  }
  if (includeLego) {
    for (let i = 0; i < 4; i++) {
      rows.push({ item_key: "game:lego:" + (1001 + i), kind: "game",
        display_name: "Fixture Lego " + (1001 + i), unit_value: LEGO_VALUES[i],
        jpy_value: null, source_label: "fixture", tcgplayer_id: null });
    }
  }
  rows.sort((a, b) => (a.item_key < b.item_key ? -1 : a.item_key > b.item_key ? 1 : 0));
  return rows;
}
const pricesFull = buildPrices(2, true);   // 2,500 rows, cards $2
const pricesSmall = buildPrices(3, false); // 2,496 rows, cards $3, NO Lego rows

// ---- mock backend ---------------------------------------------------------------
let itemsMode = "full";   // full | small
let pricesMode = "full";  // full | small | alwaysShort

function applyFilters(rows, params) {
  let out = rows.slice();
  for (const [k, v] of params.entries()) {
    if (v.startsWith("eq.")) {
      const want = decodeURIComponent(v.slice(3));
      out = out.filter((r) => String(r[k]) === want);
    } else if (v.startsWith("in.(")) {
      const set = v.slice(4, -1).split(",");
      out = out.filter((r) => set.includes(String(r[k])));
    }
  }
  const order = params.get("order");
  if (order) {
    const cols = order.split(",").map((s) => s.split(".")[0]);
    out.sort((a, b) => {
      for (const c of cols) {
        if (a[c] < b[c]) return -1;
        if (a[c] > b[c]) return 1;
      }
      return 0;
    });
  }
  return out;
}

function paged(rows, params, init, totalOverride, sliceOverride) {
  const total = totalOverride != null ? totalOverride : rows.length;
  const off = Number(params.get("offset") || 0);
  const lim = Number(params.get("limit") || 0);
  let slice = sliceOverride != null ? sliceOverride : rows.slice(off);
  if (sliceOverride == null && lim) slice = slice.slice(0, lim);
  const headers = { "content-type": "application/json" };
  const prefer = (init && init.headers && (init.headers.Prefer || init.headers.prefer)) || "";
  if (String(prefer).includes("count=exact")) {
    headers["content-range"] = slice.length
      ? off + "-" + (off + slice.length - 1) + "/" + total : "*/" + total;
  }
  return new Response(JSON.stringify(slice), { status: 200, headers });
}

function pricesResponse(params, init) {
  const off = Number(params.get("offset") || 0);
  if (pricesMode === "small") return paged(applyFilters(pricesSmall, params), params, init);
  const rows = applyFilters(pricesFull, params);
  if (pricesMode === "alwaysShort" && off >= 1000) {
    return paged(rows, params, init, rows.length, rows.slice(off, off + 500));
  }
  return paged(rows, params, init);
}

globalThis.fetch = (url, init) => {
  const u = String(url);
  if (u.includes("vaultx-catalog.json")) {
    return Promise.resolve(new Response(fs.readFileSync(new URL("./catalog.json", import.meta.url), "utf8"),
      { status: 200, headers: { "content-type": "application/json" } }));
  }
  if (u.includes("vaultx-artmap.json")) {
    return Promise.resolve(new Response(fs.readFileSync(new URL("./vaultx-artmap.json", import.meta.url), "utf8"),
      { status: 200, headers: { "content-type": "application/json" } }));
  }
  const parsed = new URL(u);
  const table = parsed.pathname.split("/").pop();
  if (parsed.pathname.includes("/auth/v1/token")) {
    const body = JSON.parse(init.body);
    const authId = String(body.refresh_token || "").replace("refresh-", "");
    return Promise.resolve(new Response(JSON.stringify({
      access_token: jwtFor(authId), refresh_token: "refresh-" + authId,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    }), { status: 200, headers: { "content-type": "application/json" } }));
  }
  if (table === "profiles") {
    return Promise.resolve(paged(applyFilters(profiles, parsed.searchParams), parsed.searchParams, init));
  }
  if (table === "collection_items") {
    const src = itemsMode === "small" ? itemsSmall : itemsFull;
    return Promise.resolve(paged(applyFilters(src, parsed.searchParams), parsed.searchParams, init));
  }
  if (table === "vx_item_prices") {
    return new Promise((resolve) => setTimeout(resolve, 5))
      .then(() => pricesResponse(parsed.searchParams, init));
  }
  return Promise.resolve(new Response("[]", { status: 200, headers: { "content-type": "application/json" } }));
};

// ---- checks ---------------------------------------------------------------------
let pass = 0, fail = 0;
function chk(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? "PASS" : "FAIL") + "  " + name + "  got=" + JSON.stringify(got) + (ok ? "" : "  want=" + JSON.stringify(want)));
  ok ? pass++ : fail++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function freshBridge(n) {
  const p = "./vaultx-bridge-inst" + n + ".mjs";
  fs.copyFileSync(new URL("./vaultx-bridge.js", import.meta.url), new URL(p, import.meta.url));
  await import(p);
  return globalThis.__VX_DISPATCH__;
}

function seedDurable() {
  store.set("vx_dcache_v1:" + OWNER_CODE + ":items",
    JSON.stringify({ t: Date.now(), rows: itemsFull }));
  store.set("vx_dcache_v1:" + OWNER_CODE + ":prices",
    JSON.stringify({ t: Date.now(), rows: pricesFull }));
}

// == Scenario A: Home -> Profile -> Home with a count-consistent short ITEMS refresh
seedDurable();
setSession(OWNER_AUTH_ID);
itemsMode = "small";   // server now answers items WITHOUT the Lego item rows
pricesMode = "small";  // ...and prices without the Lego price rows (the guarded case)
let d = await freshBridge(31);
const finA1 = await d("getFinance", {});
chk("A cold open: binder value from durable", finA1.binderValue, 40);
chk("A cold open: Lego value correct", finA1.legoValue, LEGO_TOTAL);
chk("A cold open: Lego qty correct", finA1.legoQty, 4);
// Wait for the background refreshes to land (fresh card price $3 proves it).
let landed = null;
for (let i = 0; i < 60; i++) {
  await sleep(100);
  const f = await d("getFinance", {});
  if (f.binderValue === 60) { landed = f; break; }
}
chk("A: background refresh landed (fresh card values)", landed && landed.binderValue, 60);
await sleep(300);
// The "return to Home" recompute: the refresh landing dropped the
// handler result cache, so this is a fresh computation.
const finA2 = await d("getFinance", {});
chk("A after refresh: Lego qty still 4", finA2.legoQty, 4);
chk("A after refresh: Lego value still $" + LEGO_TOTAL + " (Anthony: drops to $0)", finA2.legoValue, LEGO_TOTAL);
const durableItems = JSON.parse(store.get("vx_dcache_v1:" + OWNER_CODE + ":items")).rows;
chk("A: durable items still contain the Lego rows",
  durableItems.filter((r) => r.kind === "game").length, 4);

// == Scenario B: a rejected first load poisons the whole session ================
store.clear();
setSession(OWNER_AUTH_ID);
itemsMode = "full";
pricesMode = "alwaysShort";
d = await freshBridge(32);
let errB1 = null;
try { await d("getFinance", {}); } catch (e) { errB1 = String(e && e.message || e); }
chk("B: truncated load rejects", errB1 != null && errB1.includes("incomplete paginated load"), true);
pricesMode = "full"; // server recovers
let finB2 = null, errB2 = null;
try { finB2 = await d("getFinance", {}); } catch (e) { errB2 = String(e && e.message || e); }
chk("B: after server recovery, getFinance works again",
  finB2 ? finB2.legoValue : "REJECTED: " + errB2, LEGO_TOTAL);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
