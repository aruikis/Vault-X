// Standing suite for the v1.139.0 fixes (Nov 30, 2026 morning
// failure — diagnosis: diag/1137-morning-zero-diagnosis-2026-11-30.md).
// Runs the real bridge against a fully mocked backend, one fresh
// bridge import per simulated app session, localStorage shared
// across sessions exactly as on the device.
//
//   E1  Two agreeing EMPTY items walks must NOT adopt the empty
//       set (1.137.0's shrink guard adopted it: Lego $0, every
//       set's progression zero, server data intact). The durable
//       set keeps serving, no candidate is recorded, and a
//       reject-empty outcome lands in the events ring.
//   E2  First load with NO durable but prior device traces (a
//       shrink candidate): an empty first load retries once and is
//       NEVER persisted; the next open against a healthy server
//       recovers in full. Control E2b: a true fresh install (no
//       traces) still starts empty and persists the empty set —
//       new collectors are unaffected.
//   E3  Identity hardening: (a) a failed profile-by-auth fetch
//       falls back to the registry list's auth-linked row — no new
//       code is minted; (b) minting is REFUSED when an identity was
//       ever stored for the auth id (seen marker) but the profile
//       cannot be loaded; (c) a different owner resolving on the
//       device does NOT sweep the real owner's durable cache.
//   K1  A smaller refresh that drops a WHOLE KIND (all game rows)
//       is a load failure, never a removal — rejected on both
//       walks, durable untouched.
//   P1  The two-agreeing-walks rule still works for what it exists
//       for: a PARTIAL shrink is a candidate on walk 1 and adopted
//       on the agreeing walk 2 (genuine removals still land).
//   R2  A larger refresh adopts immediately.
//   U   Unit pins for the guard helpers via __VX_LOAD_GUARD__.
import fs from "node:fs";

const BRIDGE = new URL("./vaultx-bridge.js", import.meta.url);

// ---- localStorage stub (rebuilt per store) -----------------------------------
let store = new Map();
function installStore() {
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    key: (i) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
}
installStore();

// ---- fixtures ------------------------------------------------------------------
const OWNER_AUTH_ID = "e2405ad4-1736-47b7-85f2-f4f897ce49d0";
const OWNER_CODE = "MC-XFU8-Z5WD";
const OTHER_AUTH_ID = "f1111111-2222-3333-4444-555555555555";
const OTHER_CODE = "MC-OTHER1";
const TK = "access" + "_token";
const RK = "refresh" + "_token";

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function jwtFor(authId) {
  return b64url({ alg: "none", typ: "JWT" }) + "."
    + b64url({ sub: authId, email: "fix1139@example.test" }) + ".sig";
}
function setSession(authId) {
  const o = {};
  o[TK] = jwtFor(authId);
  o[RK] = "refresh-" + authId;
  o.expires_at = Math.floor(Date.now() / 1000) + 3600;
  store.set("vx_sb_session", JSON.stringify(o));
}

const ownerProfile = { id: "p0", collector_id: OWNER_CODE, username: "ARuikis", trust_score: 0,
  created_at: "2026-11-03T01:08:30.041067+00:00", auth_user_id: OWNER_AUTH_ID,
  prefs: { theme: "rainbow", gridCols: 2, shareCollection: true } };
const jarvisProfile = { id: "p1", collector_id: "MC-JARVIS", username: "Jarvis (Test)", trust_score: 0,
  created_at: "2026-11-10T00:00:00.000Z", auth_user_id: null, prefs: {} };
const otherProfile = { id: "p2", collector_id: OTHER_CODE, username: "Other Tester", trust_score: 0,
  created_at: "2026-11-25T00:00:00.000Z", auth_user_id: OTHER_AUTH_ID, prefs: {} };
let profilesFixture = [ownerProfile, jarvisProfile];

function cardRow(i, owner) {
  const n = String(i).padStart(4, "0");
  return { id: 1000 + i, owner_collector_id: owner || OWNER_CODE,
    item_key: "card:1:" + n + ":Regular", display_name: "Fixture Card " + n,
    qty: 2, kind: "card",
    meta: { uid: "1:" + n, finish: "Regular", rarity: "Common", set: "The First Chapter", number: n },
    unit_paid: 1, created_at: "2026-11-01T00:00:00Z" };
}
const LEGO_VALUES = [100, 200, 300, 400];
const itemsFull = [];
for (let i = 1; i <= 10; i++) itemsFull.push(cardRow(i));
for (let i = 0; i < 4; i++) {
  itemsFull.push({ id: 200 + i, owner_collector_id: OWNER_CODE,
    item_key: "game:lego:" + (1001 + i), display_name: "Fixture Lego " + (1001 + i),
    qty: 1, kind: "game", meta: { game: "lego", gameCardId: 1001 + i, sealed: false },
    unit_paid: 50, created_at: "2026-11-01T00:00:00Z" });
}
itemsFull.push({ id: 300, owner_collector_id: OWNER_CODE, item_key: "comic:batman-136",
  display_name: "Batman #136", qty: 1, kind: "comic", meta: {}, unit_paid: 100,
  created_at: "2026-11-01T00:00:00Z" });
for (let i = 0; i < 2; i++) {
  itemsFull.push({ id: 400 + i, owner_collector_id: OWNER_CODE,
    item_key: "sealed:pack:" + (i + 1), display_name: "Fixture Pack " + (i + 1),
    qty: 1, kind: "sealed", meta: { set: "The First Chapter" }, unit_paid: 10,
    created_at: "2026-11-01T00:00:00Z" });
}
// FULL_ROWS = 17, FULL_COPIES = 10*2 + 4 + 1 + 2 = 27.
const FULL_ROWS = itemsFull.length;
const FULL_COPIES = itemsFull.reduce((a, r) => a + r.qty, 0);

const pricesFull = itemsFull.map((r) => ({
  item_key: r.item_key, kind: r.kind, display_name: r.display_name,
  unit_value: r.kind === "game" ? LEGO_VALUES[Number(r.item_key.split(":").pop()) - 1001]
    : r.kind === "comic" ? 100 : r.kind === "sealed" ? 50 : 2,
  jpy_value: null, source_label: "fixture", tcgplayer_id: null }));
const historyFull = [{ collector_id: OWNER_CODE, day: "2026-11-29", label: "Nov 29",
  value: 4648.72, paid: 1000, cards: 9853, source: "fixture" }];

let itemsServer = itemsFull;      // what the mocked server answers for items
let profileFetchDown = false;     // E3a: the by-auth profiles query 500s

// ---- mock backend ---------------------------------------------------------------
function applyFilters(rows, params) {
  let out = rows.slice();
  for (const [k, v] of params.entries()) {
    if (["select", "order", "limit", "offset"].includes(k)) continue;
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
function paged(rows, params, init) {
  const total = rows.length;
  const off = Number(params.get("offset") || 0);
  const lim = Number(params.get("limit") || 0);
  let slice = rows.slice(off);
  if (lim) slice = slice.slice(0, lim);
  const headers = { "content-type": "application/json" };
  const prefer = (init && init.headers && (init.headers.Prefer || init.headers.prefer)) || "";
  if (String(prefer).includes("count=exact")) {
    headers["content-range"] = slice.length
      ? off + "-" + (off + slice.length - 1) + "/" + total : "*/" + total;
  }
  return new Response(JSON.stringify(slice), { status: 200, headers });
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
    const authId = String(body[RK] || "").replace("refresh-", "");
    const o = {};
    o[TK] = jwtFor(authId);
    o[RK] = "refresh-" + authId;
    o.expires_at = Math.floor(Date.now() / 1000) + 3600;
    return Promise.resolve(new Response(JSON.stringify(o),
      { status: 200, headers: { "content-type": "application/json" } }));
  }
  if (init && init.method && init.method !== "GET") {
    return Promise.resolve(new Response("[]", { status: 201, headers: { "content-type": "application/json" } }));
  }
  if (table === "profiles") {
    if (profileFetchDown && u.includes("auth_user_id=eq.")) {
      return Promise.resolve(new Response("boom", { status: 500 }));
    }
    return Promise.resolve(paged(applyFilters(profilesFixture, parsed.searchParams), parsed.searchParams, init));
  }
  if (table === "collection_items") {
    return Promise.resolve(paged(applyFilters(itemsServer, parsed.searchParams), parsed.searchParams, init));
  }
  if (table === "vx_item_prices") {
    return Promise.resolve(paged(applyFilters(pricesFull, parsed.searchParams), parsed.searchParams, init));
  }
  if (table === "vx_finance_history") {
    return Promise.resolve(paged(applyFilters(historyFull, parsed.searchParams), parsed.searchParams, init));
  }
  return Promise.resolve(new Response("[]", { status: 200, headers: { "content-type": "application/json" } }));
};

// ---- session plumbing -------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let inst = 0;
async function freshBridge() {
  inst++;
  const p = new URL("./vaultx-bridge-inst1139-" + inst + ".mjs", import.meta.url);
  fs.copyFileSync(BRIDGE, p);
  await import(p.pathname);
  return globalThis.__VX_DISPATCH__;
}
const itemsKey = "vx_dcache_v1:" + OWNER_CODE + ":items";
const shrinkKey = itemsKey + ":shrink";
const eventsKey = itemsKey + ":events";
const durableItems = (key) => {
  const raw = store.get(key || itemsKey);
  return raw ? JSON.parse(raw).rows.length : null;
};
const events = () => {
  const raw = store.get(eventsKey);
  return raw ? JSON.parse(raw) : [];
};
const hasEvent = (outcome) => events().some((e) => e.outcome === outcome);

// ---- checks ---------------------------------------------------------------------
let pass = 0, fail = 0;
function chk(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? "PASS" : "FAIL") + "  " + name + "  got=" + JSON.stringify(got) + (ok ? "" : "  want=" + JSON.stringify(want)));
  ok ? pass++ : fail++;
}

// == S0: healthy first load ---------------------------------------------------------
setSession(OWNER_AUTH_ID);
let d = await freshBridge();
let bs = await d("getBackupStatus", {});
chk("S0 backup: full item count", bs.localItems, FULL_ROWS);
chk("S0 backup: full copy count", bs.localCopies, FULL_COPIES);
let fin = await d("getFinance", {});
chk("S0 finance: snapshot value intact", fin.value, 4648.72);
chk("S0 finance: lego value from items", fin.legoValue, 1000);
chk("S0 durable: full set persisted", durableItems(), FULL_ROWS);
chk("S0 events: first-load adoption recorded", hasEvent("adopt"), true);

// == E1: two agreeing EMPTY walks must NOT adopt =====================================
itemsServer = [];
d = await freshBridge();
fin = await d("getFinance", {});
chk("E1 walk1: first paint still full (durable)", fin.legoValue, 1000);
await sleep(300);
chk("E1 walk1: durable NOT wiped", durableItems(), FULL_ROWS);
chk("E1 walk1: no shrink candidate recorded for empty", store.get(shrinkKey) ?? null, null);
chk("E1 walk1: reject-empty event recorded", hasEvent("reject-empty"), true);
d = await freshBridge();
fin = await d("getFinance", {});
await sleep(300);
chk("E1 walk2: durable STILL full after the agreeing empty walk", durableItems(), FULL_ROWS);
bs = await d("getBackupStatus", {});
chk("E1 walk2: backup count still full", bs.localItems, FULL_ROWS);
fin = await d("getFinance", {});
chk("E1 walk2: lego value still full", fin.legoValue, 1000);
const binder = await d("getBinder", {});
chk("E1 walk2: binder progression NOT zeroed", binder.totals.ownedQty > 0, true);

// == E3-recovery: server healthy again ==============================================
itemsServer = itemsFull;
d = await freshBridge();
fin = await d("getFinance", {});
await sleep(300);
chk("E3-recovery: durable full after healthy refresh", durableItems(), FULL_ROWS);
chk("E3-recovery: lego value full", fin.legoValue, 1000);

// == K1: whole-kind disappearance is a load failure ===================================
itemsServer = itemsFull.filter((r) => r.kind !== "game");
d = await freshBridge();
await d("getFinance", {});
await sleep(300);
chk("K1 walk1: durable NOT shrunk by whole-kind loss", durableItems(), FULL_ROWS);
chk("K1 walk1: reject-kind-loss event names the kind",
  events().some((e) => e.outcome === "reject-kind-loss" && e.kind === "game"), true);
d = await freshBridge();
await d("getFinance", {});
await sleep(300);
chk("K1 walk2: agreeing kind-loss walk still rejected", durableItems(), FULL_ROWS);
chk("K1: no shrink candidate left behind", store.get(shrinkKey) ?? null, null);
itemsServer = itemsFull;

// == P1: partial shrink — candidate on walk 1, adopted on agreeing walk 2 ============
const partial = itemsFull.filter((r) => r.item_key !== "card:1:0009:Regular" && r.item_key !== "card:1:0010:Regular");
itemsServer = partial;
d = await freshBridge();
await d("getFinance", {});
await sleep(300);
chk("P1 walk1: durable still full (candidate only)", durableItems(), FULL_ROWS);
chk("P1 walk1: shrink candidate recorded", typeof store.get(shrinkKey), "string");
d = await freshBridge();
await d("getFinance", {});
await sleep(300);
chk("P1 walk2: agreeing partial shrink ADOPTED (genuine removal)", durableItems(), partial.length);
bs = await d("getBackupStatus", {});
chk("P1 walk2: backup count matches the removal", bs.localItems, partial.length);
chk("P1 walk2: adopt-shrink-confirmed event recorded", hasEvent("adopt-shrink-confirmed"), true);

// == R2: larger refresh adopts immediately ============================================
const plus = partial.concat([cardRow(11)]);
itemsServer = plus;
d = await freshBridge();
await d("getFinance", {});
await sleep(300);
chk("R2: larger refresh adopted in one walk", durableItems(), plus.length);
itemsServer = itemsFull;

// == E2: first load empty WITH prior traces — never persisted =========================
store = new Map(); installStore();
store.set(shrinkKey, "0:45h"); // the exact candidate signature the diagnosis found
setSession(OWNER_AUTH_ID);
itemsServer = [];
d = await freshBridge();
bs = await d("getBackupStatus", {});
chk("E2: empty served for this session", bs.localItems, 0);
chk("E2: empty set NEVER persisted", store.has(itemsKey), false);
chk("E2: empty-retry event recorded", hasEvent("empty-retry"), true);
chk("E2: empty-kept-out event recorded", hasEvent("empty-kept-out"), true);
itemsServer = itemsFull;
d = await freshBridge();
bs = await d("getBackupStatus", {});
chk("E2 recovery: next open loads the full set", bs.localItems, FULL_ROWS);
chk("E2 recovery: full set persisted", durableItems(), FULL_ROWS);

// == E2b: true fresh install — empty is legitimate =====================================
store = new Map(); installStore();
setSession(OWNER_AUTH_ID);
itemsServer = [];
d = await freshBridge();
bs = await d("getBackupStatus", {});
chk("E2b: new collector starts empty", bs.localItems, 0);
chk("E2b: empty first load persisted as before (no traces)", durableItems(), 0);
itemsServer = itemsFull;

// == E3a: profile fetch fails — registry-list recovery, no mint ========================
store = new Map(); installStore();
setSession(OWNER_AUTH_ID);
profileFetchDown = true;
d = await freshBridge();
const members = await d("getRegistryMembers", {});
chk("E3a: identity recovered from the registry list", members.myCollectorCode, OWNER_CODE);
bs = await d("getBackupStatus", {});
chk("E3a: full collection served under the real code", bs.localItems, FULL_ROWS);
const idMap = JSON.parse(store.get("vx_identity_v1") || "{}");
chk("E3a: NO new code minted for the auth id", idMap[OWNER_AUTH_ID] === undefined, true);
profileFetchDown = false;

// == E3b: mint refused when an identity was stored before ==============================
store = new Map(); installStore();
setSession(OWNER_AUTH_ID);
store.set("vx_identity_v1:seen:" + OWNER_AUTH_ID, "1");
profilesFixture = [Object.assign({}, ownerProfile, { auth_user_id: null }), jarvisProfile];
d = await freshBridge();
let mintErr = null;
try { await d("getBackupStatus", {}); } catch (e) { mintErr = String(e && e.message || e); }
chk("E3b: load fails instead of minting a second identity",
  mintErr != null && mintErr.includes("could not load your profile"), true);
profilesFixture = [ownerProfile, jarvisProfile];

// == E3c: a hiccup-shaped resolution (different code, EMPTY walks) does NOT
//    sweep the real owner's durable — the diagnosis's candidate 2 ==============
store = new Map(); installStore();
setSession(OWNER_AUTH_ID);
d = await freshBridge();
bs = await d("getBackupStatus", {});
chk("E3c setup: owner collection loaded", bs.localItems, FULL_ROWS);
profilesFixture = [ownerProfile, jarvisProfile, otherProfile];
itemsServer = itemsFull; // the other code owns nothing: its walks are empty
setSession(OTHER_AUTH_ID);
d = await freshBridge();
bs = await d("getBackupStatus", {});
chk("E3c: the hiccup owner loads empty", bs.localItems, 0);
chk("E3c: real owner's durable SURVIVES the sweep", durableItems(), FULL_ROWS);
setSession(OWNER_AUTH_ID);
d = await freshBridge();
bs = await d("getBackupStatus", {});
chk("E3c: owner session still serves the full set", bs.localItems, FULL_ROWS);
profilesFixture = [ownerProfile, jarvisProfile];
itemsServer = itemsFull;

// == E3e: a GENUINE second user (successful non-empty load) supersedes the
//    old owner's cache — the diagnosis's stated lapse of the protection ======
store = new Map(); installStore();
setSession(OWNER_AUTH_ID);
d = await freshBridge();
bs = await d("getBackupStatus", {});
chk("E3e setup: owner collection loaded", bs.localItems, FULL_ROWS);
profilesFixture = [ownerProfile, jarvisProfile, otherProfile];
itemsServer = itemsFull.concat([cardRow(21, OTHER_CODE), cardRow(22, OTHER_CODE)]);
setSession(OTHER_AUTH_ID);
d = await freshBridge();
bs = await d("getBackupStatus", {});
chk("E3e: the genuine second user loads their own items", bs.localItems, 2);
chk("E3e: old owner's cache superseded after the real load", store.has(itemsKey), false);
setSession(OWNER_AUTH_ID);
d = await freshBridge();
bs = await d("getBackupStatus", {});
chk("E3e: owner re-downloads the full set (nothing lost)", bs.localItems, FULL_ROWS);
profilesFixture = [ownerProfile, jarvisProfile];
itemsServer = itemsFull;

// == U: guard helper unit pins ==========================================================
const g = globalThis.__VX_LOAD_GUARD__;
chk("U: dropsWholeKind names the lost kind",
  g.dropsWholeKind(itemsFull.filter((r) => r.kind !== "game"), itemsFull), "game");
chk("U: dropsWholeKind null when all kinds present",
  g.dropsWholeKind(itemsFull.slice(0, 5), itemsFull.filter((r) => r.kind === "card")), null);
chk("U: dropsWholeKind on empty fresh set", g.dropsWholeKind([], itemsFull), "card");
chk("U: kindCounts tallies the full set",
  g.kindCounts(itemsFull), { card: 10, game: 4, comic: 1, sealed: 2 });
chk("U: ownerEverNonEmpty remembers the owner", g.ownerEverNonEmpty(OWNER_CODE), true);
chk("U: identityWasStored false for an unseen auth id",
  g.identityWasStored("00000000-0000-0000-0000-000000000000"), false);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
