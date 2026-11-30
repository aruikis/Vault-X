// Standing suite for the v1.138.0 fixes (Anthony's 1.137.0 acceptance,
// Nov 30, 2026). Runs the real bridge against a fully mocked backend.
//
//   1. SLAB ART — listAllGradedSlabs / getGradedSlab must serve the
//      bundled comic FRONT COVER (cover-<id>.jpg) for all 8 slabs,
//      never Anthony's reference slab photos (slab-<id>.jpg), and
//      imageSource must never be "user".
//   2. SECTION INTROS — getSectionIntros reads the device-local
//      store; setSectionIntroHidden (missing entirely through
//      1.137.0 — the broken Sealed Hide button) writes it, returns
//      { ok: true }, persists to localStorage, and rejects unknown
//      sections.
//   3. ADMIN REFRESH — after a server-side deletion, a second
//      getAdminStats / getRegistryMembers call must show real-time
//      data WITHOUT any cache clearing by hand (through 1.137.0 the
//      roster was served from the forever-cached loaders + the
//      5-minute result cache until the app was force-closed).
//   4. BACK TRAP — __VX_BACK_TRAP__.shouldArm arms exactly on
//      entering a collection sub-view from a different app entry,
//      once per chain, and never for overlay replaces / fresh opens.
import fs from "node:fs";

// ---- localStorage stub -------------------------------------------------------
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  key: (i) => [...store.keys()][i] ?? null,
  get length() { return store.size; },
};

// ---- fixtures ------------------------------------------------------------------
const OWNER_AUTH_ID = "e2405ad4-1736-47b7-85f2-f4f897ce49d0";
const OWNER_CODE = "MC-XFU8-Z5WD";
const CHEESE_CODE = "MC-CHEESE1";

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function jwtFor(authId) {
  return b64url({ alg: "none", typ: "JWT" }) + "."
    + b64url({ sub: authId, email: "fix1138@example.test" }) + ".sig";
}
store.set("vx_sb_session", JSON.stringify({
  access_token: jwtFor(OWNER_AUTH_ID), refresh_token: "refresh-" + OWNER_AUTH_ID,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
}));

let profilesFixture = [
  { id: "p0", collector_id: OWNER_CODE, username: "ARuikis", trust_score: 0,
    created_at: "2026-11-03T01:08:30.041067+00:00", auth_user_id: OWNER_AUTH_ID,
    prefs: { theme: "rainbow", gridCols: 2, shareCollection: true } },
  { id: "p1", collector_id: "MC-JARVIS", username: "Jarvis (Test)", trust_score: 0,
    created_at: "2026-11-10T00:00:00.000Z", auth_user_id: null, prefs: {} },
  { id: "p2", collector_id: CHEESE_CODE, username: "cheesemonger", trust_score: 0,
    created_at: "2026-11-23T00:00:00.000Z", auth_user_id: null, prefs: {} },
];

let itemsFixture = [
  { id: 1, owner_collector_id: OWNER_CODE, item_key: "card:1:0001:Regular",
    display_name: "Fixture Card 0001", qty: 2, kind: "card",
    meta: { uid: "1:0001", finish: "Regular", rarity: "Common", set: "The First Chapter", number: "0001" },
    unit_paid: 1, created_at: "2026-11-01T00:00:00Z" },
  { id: 2, owner_collector_id: OWNER_CODE, item_key: "comic:batman-136",
    display_name: "Batman #136", qty: 1, kind: "comic",
    meta: {}, unit_paid: 100, created_at: "2026-11-01T00:00:00Z" },
  { id: 3, owner_collector_id: CHEESE_CODE, item_key: "card:1:0002:Regular",
    display_name: "Cheese Card 0002", qty: 5, kind: "card",
    meta: { uid: "1:0002", finish: "Regular", rarity: "Common", set: "The First Chapter", number: "0002" },
    unit_paid: 1, created_at: "2026-11-23T00:00:00Z" },
];

// The 8 slabs, cert-matched to the bridge's COMIC_SLAB_ART map.
const SLAB_DEFS = [
  ["aliens-1", "0969448092", "Aliens #1"],
  ["batman-136", "2765929003", "Batman #136"],
  ["deadpool-wolverine-3", "4654697025", "Deadpool & Wolverine: WWIII #3"],
  ["mandalorian-4", "4299854012", "Star Wars: The Mandalorian #4"],
  ["venom-31-2021", "4508151021", "Venom #31 (2021)"],
  ["venom-31-2024", "4468576022", "Venom #31 (2024)"],
  ["wolverine-154", "3996202002", "Wolverine #154"],
  ["wolverine-21", "4647611024", "Wolverine #21"],
];
const slabsFixture = SLAB_DEFS.map(([id, cert, name], i) => ({
  id: "s" + (i + 1), collector_id: OWNER_CODE, item_key: "comic:" + id,
  display_name: name + " — CGC 9.8", company: "CGC", cert, grade: "9.8",
  paid: 100, qty: 1, created_at: "2026-11-0" + (i + 1) + "T00:00:00Z",
}));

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
  const off = Number(params.get("offset") || 0);
  const lim = Number(params.get("limit") || 0);
  let slice = rows.slice(off);
  if (lim) slice = slice.slice(0, lim);
  const headers = { "content-type": "application/json" };
  const prefer = (init && init.headers && (init.headers.Prefer || init.headers.prefer)) || "";
  if (String(prefer).includes("count=exact")) {
    headers["content-range"] = slice.length
      ? off + "-" + (off + slice.length - 1) + "/" + rows.length : "*/" + rows.length;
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
    const authId = String(body.refresh_token || "").replace("refresh-", "");
    return Promise.resolve(new Response(JSON.stringify({
      access_token: jwtFor(authId), refresh_token: "refresh-" + authId,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    }), { status: 200, headers: { "content-type": "application/json" } }));
  }
  if (table === "profiles") {
    return Promise.resolve(paged(applyFilters(profilesFixture, parsed.searchParams), parsed.searchParams, init));
  }
  if (table === "collection_items") {
    return Promise.resolve(paged(applyFilters(itemsFixture, parsed.searchParams), parsed.searchParams, init));
  }
  if (table === "vx_graded_slabs") {
    return Promise.resolve(paged(applyFilters(slabsFixture, parsed.searchParams), parsed.searchParams, init));
  }
  if (table === "vx_finance_history" && parsed.searchParams.get("limit") === "1" && !parsed.searchParams.has("order")) {
    return Promise.resolve(new Response(JSON.stringify([{ collector_id: OWNER_CODE }]),
      { status: 200, headers: { "content-type": "application/json" } }));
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

fs.copyFileSync(new URL("./vaultx-bridge.js", import.meta.url), new URL("./vaultx-bridge-inst1138.mjs", import.meta.url));
await import("./vaultx-bridge-inst1138.mjs");
const d = globalThis.__VX_DISPATCH__;

// == 1. Slab art: covers everywhere, reference photos nowhere =====================
const all = await d("listAllGradedSlabs", {});
chk("slabs: all 8 served", all.slabs.length, 8);
chk("slabs: every imageUrl is the comic front cover",
  all.slabs.every((s) => typeof s.imageUrl === "string" && s.imageUrl.includes("/cover-")), true);
chk("slabs: no slab photo served anywhere",
  all.slabs.every((s) => !String(s.imageUrl).includes("slab-") && !String(s.cardImageUrl).includes("slab-")), true);
chk("slabs: imageSource is never \"user\"",
  all.slabs.every((s) => s.imageSource === null), true);
chk("slabs: card art is the cover too",
  all.slabs.every((s) => s.cardImageUrl === s.imageUrl), true);
const one = await d("getGradedSlab", { id: "s2" });
chk("slab detail: imageUrl is the Batman #136 cover",
  one.slab.imageUrl.includes("/cover-batman-136-"), true);
chk("slab detail: imageSource null", one.slab.imageSource, null);
chk("slab detail: card image is the cover",
  one.card.imageUrl.includes("/cover-batman-136-"), true);
const byCert = await d("findGradedSlabByCert", { company: "CGC", cert: "2765929003" });
chk("cert lookup: imageUrl is the cover",
  byCert.existing.slab.imageUrl.includes("/cover-batman-136-"), true);

// == 2. Section intros: the Sealed Hide write path ================================
const intros0 = await d("getSectionIntros", {});
chk("intros: defaults all visible",
  [intros0.sealedIntroHidden, intros0.socialIntroHidden, intros0.homeIntroHidden], [false, false, false]);
const hideRes = await d("setSectionIntroHidden", { section: "sealed", hidden: true });
chk("intros: hide returns the server's ok shape", hideRes, { ok: true });
const intros1 = await d("getSectionIntros", {});
chk("intros: sealed now hidden, others untouched",
  [intros1.sealedIntroHidden, intros1.socialIntroHidden, intros1.homeIntroHidden], [true, false, false]);
chk("intros: persisted to localStorage",
  JSON.parse(store.get("vx_section_intros") || "{}").sealed, true);
await d("setSectionIntroHidden", { section: "sealed", hidden: false });
const intros2 = await d("getSectionIntros", {});
chk("intros: unhide round-trips", intros2.sealedIntroHidden, false);
let badErr = null;
try { await d("setSectionIntroHidden", { section: "nope", hidden: true }); } catch (e) { badErr = String(e && e.message || e); }
chk("intros: unknown section rejected", badErr != null && badErr.includes("Unknown section"), true);

// == 3. Admin refresh: real-time roster ===========================================
const stats1 = await d("getAdminStats", {});
chk("admin: roster starts at 3 users", stats1.users.total, 3);
chk("admin: cheesemonger present before deletion",
  stats1.users.roster.some((r) => r.username === "cheesemonger"), true);
// Server-side deletion happens (another session / the block install).
profilesFixture = profilesFixture.filter((p) => p.collector_id !== CHEESE_CODE);
itemsFixture = itemsFixture.filter((r) => r.owner_collector_id !== CHEESE_CODE);
const stats2 = await d("getAdminStats", {});
chk("admin: refresh shows the deletion with no app restart", stats2.users.total, 2);
chk("admin: cheesemonger gone from the refreshed roster",
  stats2.users.roster.some((r) => r.username === "cheesemonger"), false);
const members = await d("getRegistryMembers", {});
chk("registry members: refresh is real-time too",
  members.members.map((m) => m.username).sort(), ["ARuikis", "Jarvis (Test)"]);

// == 4. Back trap arming rule =======================================================
const trap = globalThis.__VX_BACK_TRAP__;
chk("backtrap: exposed for the harness", !!trap, true);
chk("backtrap: binder -> sealed arms", trap.shouldArm({ mcView: "binder" }, { mcView: "sealed" }, false), true);
chk("backtrap: profile window -> sealed arms",
  trap.shouldArm({ mcView: "home", lorcanaOwnProfile: true }, { mcView: "sealed" }, false), true);
chk("backtrap: home -> comics arms", trap.shouldArm({ mcView: "home" }, { mcView: "comics" }, false), true);
chk("backtrap: same-view replace does not arm", trap.shouldArm({ mcView: "sealed" }, { mcView: "sealed" }, false), false);
chk("backtrap: non-sub-view target does not arm", trap.shouldArm({ mcView: "binder" }, { mcView: "home" }, false), false);
chk("backtrap: fresh open (no previous entry) does not arm", trap.shouldArm(null, { mcView: "sealed" }, false), false);
chk("backtrap: bare entry does not arm", trap.shouldArm({}, { mcView: "sealed" }, false), false);
chk("backtrap: already armed does not stack", trap.shouldArm({ mcView: "binder" }, { mcView: "sealed" }, true), false);
chk("backtrap: sealed is a trapped view", trap.views.sealed, 1);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
