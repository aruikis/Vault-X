// Price-load integrity harness (v1.136.0): verifies the fix for the
// portfolio total drop on resume against a fully mocked Supabase
// backend — no live data is touched.
//
//   1. COMPLETENESS (self-heal): a prices page that comes back
//      truncated ONCE (200 with fewer rows than the count=exact
//      total promises) must not silently pass — the paginator
//      re-walks serially and the load resolves with the FULL set,
//      Lego tail rows included.
//   2. CACHE GUARD + FALLBACK (the resume scenario): the device
//      holds a good persisted prices set; the server then serves a
//      count-consistent SMALLER set with the Lego rows missing.
//      After the background refresh lands, fresh card values win,
//      but the Lego value must NOT drop to $0 and the persisted set
//      must still contain the Lego rows.
//   3. COMPLETENESS (hard failure): a load that is short on every
//      attempt must REJECT ("incomplete paginated load") instead of
//      resolving with a truncated set.
//   4. SETTINGS UPDATE CONTROL: in the Play flavor the bridge's
//      hideUpdateControl hides the "Check for Update" row and its
//      status lines, and leaves everything else alone.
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
    + b64url({ sub: authId, email: "prices@example.test" }) + ".sig";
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
    prefs: { theme: "rainbow", gridCols: 2, shareCollection: true } },
];

// Owned items: 10 cards (qty 2 each) + the 4 Lego sets (qty 1 each).
const items = [];
for (let i = 0; i < 10; i++) {
  const n = String(i + 1).padStart(4, "0");
  items.push({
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
  items.push({
    id: 100 + i, owner_collector_id: OWNER_CODE,
    item_key: "game:lego:" + (1001 + i),
    display_name: "Fixture Lego " + (1001 + i), qty: 1, kind: "game",
    meta: { game: "lego", gameCardId: 1001 + i, sealed: false },
    unit_paid: 50, created_at: "2026-11-01T00:00:00Z",
  });
}

// Full prices table: 2,500 rows. Owned cards first, 2,486 unowned
// fillers, and the 4 Lego rows at the very TAIL (item_key order —
// "game:..." sorts after "card:...", exactly like the real table).
function buildPrices(cardValue, includeLego) {
  const rows = [];
  for (let i = 0; i < 10; i++) {
    rows.push({ item_key: items[i].item_key, kind: "card", display_name: items[i].display_name,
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
let pricesFull = buildPrices(2, true);   // 2,500 rows, cards $2
let pricesSmall = buildPrices(3, false); // 2,496 rows, cards $3, NO Lego rows

// ---- mock backend ---------------------------------------------------------------
let pricesMode = "full"; // full | truncateOnce | alwaysShort | small
let truncatedOnce = false;
const pricesOffsets = [];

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
  pricesOffsets.push(off);
  if (pricesMode === "small") {
    return paged(applyFilters(pricesSmall, params), params, init);
  }
  const rows = applyFilters(pricesFull, params);
  if (pricesMode === "truncateOnce" && off === 1000 && !truncatedOnce) {
    truncatedOnce = true;
    // 200 OK, true total in the header, but only half the page.
    return paged(rows, params, init, rows.length, rows.slice(1000, 1500));
  }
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
    return Promise.resolve(paged(applyFilters(items, parsed.searchParams), parsed.searchParams, init));
  }
  if (table === "vx_item_prices") {
    return new Promise((resolve) => setTimeout(resolve, 5))
      .then(() => pricesResponse(parsed.searchParams, init));
  }
  // vx_finance_history canary + every other vx_* table: empty.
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

// == Instance 1: one truncated page — the load must self-heal =====================
pricesMode = "truncateOnce";
setSession(OWNER_AUTH_ID);
let d = await freshBridge(21);
const fin1 = await d("getFinance", {});
chk("truncated page: binder value complete", fin1.binderValue, 40);
chk("truncated page: Lego value complete (tail rows survived)", fin1.legoValue, LEGO_TOTAL);
chk("truncated page: paginator re-walked from page 0",
  pricesOffsets.filter((o) => o === 0).length >= 2, true);
chk("durable prices persisted (full set)",
  JSON.parse(store.get("vx_dcache_v1:" + OWNER_CODE + ":prices")).rows.length, 2500);

// == Instance 2: resume scenario — smaller consistent load cannot zero the Lego ==
pricesMode = "small";
d = await freshBridge(22);
const fin2a = await d("getFinance", {});
chk("resume: cold open serves last-known Lego value", fin2a.legoValue, LEGO_TOTAL);
let fin2b = null;
for (let i = 0; i < 50; i++) {
  await sleep(100);
  const f = await d("getFinance", {});
  if (f.binderValue === 60) { fin2b = f; break; } // fresh card values ($3) landed
}
chk("resume: background refresh landed fresh card values", fin2b && fin2b.binderValue, 60);
chk("resume: Lego value did NOT drop to $0 after refresh", fin2b && fin2b.legoValue, LEGO_TOTAL);
chk("resume: Lego quantity intact after refresh", fin2b && fin2b.legoQty, 4);
const durablePrices = JSON.parse(store.get("vx_dcache_v1:" + OWNER_CODE + ":prices")).rows;
chk("resume: persisted prices still contain the Lego rows",
  durablePrices.filter((r) => r.item_key.indexOf("game:lego:") === 0).length, 4);
const legoOwned = await d("getGameOwnedItems", { game: "lego" });
chk("resume: Lego shelf items all priced (no silent $0)",
  legoOwned.items.map((it) => it.price), LEGO_VALUES);

// == Instance 3: short on every attempt — the load must FAIL, not pass ============
store.clear();
setSession(OWNER_AUTH_ID);
pricesMode = "alwaysShort";
d = await freshBridge(23);
let shortErr = null;
try {
  await d("getFinance", {});
} catch (e) {
  shortErr = String(e && e.message || e);
}
chk("persistent truncation: load rejects instead of passing short",
  shortErr != null && shortErr.includes("incomplete paginated load"), true);
chk("persistent truncation: nothing persisted to the durable cache",
  store.has("vx_dcache_v1:" + OWNER_CODE + ":prices"), false);

// == Instance 4: Settings "Check for Update" control hidden (Play flavor) ========
class El {
  constructor(tag, text) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.style = {};
    this.attrs = {};
    this._text = text || "";
  }
  append(c) { c.parentElement = this; this.children.push(c); return c; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  querySelectorAll(sel) {
    const tags = sel.split(",").map((s) => s.trim().toUpperCase());
    const out = [];
    const walk = (e) => { for (const c of e.children) { if (tags.includes(c.tagName)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
}
const root = new El("div");
const section = root.append(new El("section"));
const box = section.append(new El("div"));
const row = box.append(new El("div"));
const checkBtn = row.append(new El("button", "Check for Update"));
row.append(new El("button", "i"));
const statusLine = box.append(new El("p", "You’re up to date — Version 1.135.0 is the latest."));
statusLine.attrs.role = "status";
const stampLine = box.append(new El("p", "Went live Nov 25, 2026, 9:41 AM CT"));
const otherBox = root.append(new El("div"));
const otherRow = otherBox.append(new El("div"));
otherRow.append(new El("button", "Save changes"));
globalThis.document = {
  body: root,
  querySelectorAll: (sel) => root.querySelectorAll(sel),
};
d = await freshBridge(24);
chk("play flavor: updater disabled in config", globalThis.__VX_CONFIG__.updaterEnabled, false);
chk("hideUpdateControl exposed for harness", typeof globalThis.__VX_HIDE_UPDATE_CONTROL__, "function");
row.style.display = ""; statusLine.style.display = "";
globalThis.__VX_HIDE_UPDATE_CONTROL__();
chk("settings: Check for Update row hidden", row.style.display, "none");
chk("settings: up-to-date status line hidden", statusLine.style.display, "none");
chk("settings: go-live stamp line left visible", stampLine.style.display === "none", false);
chk("settings: unrelated button left visible", otherRow.style.display === "none", false);
delete globalThis.document;

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
