/* Vault X standalone (APK) data bridge — SHADOW MODE.
 *
 * The Vault X client talks to its backend by POSTing {action, args} to
 * "./actions" via globalThis.fetch (see @hatch/space-sdk client). Inside the
 * APK there is no Muse artifact server, so this script — loaded BEFORE the
 * app bundle — intercepts those POSTs and answers the core read actions
 * directly from the Supabase data layer (Shadow Vault project):
 *   collection_items (ownership mirror), profiles, vx_item_prices,
 *   vx_finance_history, vx_decks, vx_watchlist, vx_price_alerts,
 *   vx_graded_slabs.
 *
 * SHADOW MODE RULES (deliberate, see APK-BUILD-REPORT.md):
 *  - Reads come from Supabase, which the live Muse app keeps in sync
 *    (getbackupstatus inSync). The Muse app remains the writer of record.
 *  - Real data writes are REFUSED with a clear error so the standalone build
 *    can never desync the live app's backup status.
 *  - Fire-and-forget telemetry actions are acknowledged as no-ops.
 *  - Binder group economics (pages/totals/cost-to-complete) come from a
 *    verified live snapshot bundled at build time (catalog constants);
 *    owned/missing counts are computed live from Supabase ownership.
 *  - v1.130.2 FIX: the client sends camelCase action names (getBinder,
 *    getSection, ...) exactly as defined in server/src/actions.ts, while
 *    v1.130.0/1.130.1 keyed this file's handlers all-lowercase and looked
 *    them up CASE-SENSITIVELY — every camelCase read fell through to the
 *    "not available yet" refusal (Anthony's binder screenshot, Nov 16).
 *    dispatch() now lowercases the incoming action before lookup, and the
 *    handler table covers every read the Supabase layer can honestly
 *    serve. The old parity harness never caught it because it called the
 *    dispatchers with the bridge's own lowercase names.
 *  - The card catalog index is the verified 2026-11-16 snapshot bundled at
 *    build time (the full catalog lives only in the Muse DB today).
 *  - Artwork URLs / ink colors are not in the Supabase layer yet, so binder
 *    cards render with the app's missing-artwork placeholder in this build.
 *  - post-1.130.8 FIX (binder blank page, Anthony on-device 2026-11-16):
 *    getSealed served setName:null for the 47 sealed items Anthony does
 *    not own (only owned rows carry meta.set). The client's binder set
 *    page filters sealed items with i.setName.toLowerCase() — unguarded,
 *    and the client has no error boundary — so the first null threw
 *    during render and unmounted the whole app: EVERY main-set page
 *    (Hyperia City included) opened to a blank dark screen, in both the
 *    TCG Universe path and his own collection binder (same view). The
 *    live server contract is setName: z.string() on every item. The
 *    bridge now derives every sealed item's set name — see
 *    sealedSetName() below.
 *  - v1.130.10 (GOOGLE PLAY variant, shell 1140): three changes.
 *    (1) The in-app sideload updater is disabled by the baked
 *    BUILD_FLAVOR/UPDATER_ENABLED switch — Play forbids self-install,
 *    the Play manifest drops REQUEST_INSTALL_PACKAGES, and Play
 *    handles updates; window.__vxCheckUpdates stays defined and
 *    honestly answers "no update" so the Settings control keeps
 *    working. (2) Artwork from the Play asset packs: cardImage and
 *    getGameImageProxy now serve the bundled pack copies via
 *    vaultx-artmap.json (generated from the artwork bundle
 *    manifest), and getGameOwnedItems returns the live server's
 *    { items: [...] } shape — the bridge previously keyed the list
 *    by game name, which no client consumer reads (every call site
 *    reads .items), so the owned shelves (Library Funko/Lego
 *    entries included) rendered empty — with per-item imageUrl
 *    pointing at pack art when bundled. Unbundled items keep the
 *    streaming/placeholder behavior. (3) Home tile arrangement:
 *    setCollectionOrder / setCollectionHidden are now served as
 *    DEVICE-LOCAL display prefs (localStorage) and
 *    getCollectionVisibility serves them back — previously the
 *    setters were refused as shadow writes and the getter served
 *    constants, so Anthony's rearranged Home tiles reverted on
 *    every reopen. Display-only state, no collection data; the
 *    live profile copy remains the Muse app's.
 *  - LAUNCH-PREP FIXES (Anthony on-device, Play 1.130.11, Nov 20, 2026):
 *    (1) ADMIN NUMBERS: the bridge had NO getAdminStats /
 *    getAdminStatsSnapshot handlers, so both Admin queries were
 *    refused and the dashboard could only show "The numbers
 *    couldn't be loaded just now". Both are now served, computed
 *    live from the same Supabase registry tables the live server
 *    reads (profiles, collection_items, connections, trust_events)
 *    plus this device's mirrored deal/ticket documents — see
 *    buildAdminStats(). (2) MAIL DELETE: deleteInboxItem was
 *    likewise unimplemented, so the Inbox trash tap failed
 *    silently and the message stayed. Deletions are now recorded
 *    device-locally (localStorage, same pattern as the Home tile
 *    prefs) and getInbox filters them with the live server's
 *    rule: an item stays out until activity newer than the
 *    deletion lands. (3) LOGIN BOUNCE: every concurrent first
 *    data call opened its OWN sign-in overlay; signing in closed
 *    the top one and revealed the next — the "accepted, then
 *    bounced back to login" loop (the session itself persisted,
 *    which is why a relaunch opened signed-in). The prompt and
 *    the access probe are now single-flight: one overlay, one
 *    canary read, shared by every waiting call. (4) SIGN-UP +
 *    FORGOT PASSWORD: the sign-in overlay gains a Create account
 *    mode (Supabase Auth sign-up) and a Forgot password link that
 *    sends the Supabase recovery email with its redirect set to
 *    the published reset page,
 *    https://aruikis.github.io/vault-x-reset/.
 *  - v1.133.0 IDENTITY FIX (Nov 20, 2026): the hard-coded owner
 *    collector code is GONE. The bridge now resolves the signed-in
 *    Supabase Auth user to their own profiles row (by
 *    profiles.auth_user_id) and serves THAT collector's data; a new
 *    user starts with an empty collection and registers through the
 *    app's own Welcome flow (registerCollector /
 *    syncCollectorRegistry are real handlers now, not no-ops).
 *    Admin stats are withheld from non-owners exactly as the live
 *    server withholds them. Settings gains a Sign Out control via
 *    window.__vxSignOut (see the sign-out block below), which
 *    clears the local session so the next open lands on the
 *    sign-in screen.
 *  - v1.134.0 LOAD-SPEED FIX (Nov 23, 2026): performance only — no
 *    data, schema, or display changes. (1) The two big paginated
 *    loaders (collection_items, vx_item_prices) fetch their
 *    remaining 1,000-row pages in parallel (bounded, count-driven)
 *    instead of strictly one at a time. (2) Those loaders persist
 *    their rows per-owner on device: a cold open renders the
 *    last-known collection immediately and refreshes in the
 *    background (stale-while-revalidate); the cache is cleared on
 *    sign-out and swept on owner change, so a shared install still
 *    starts empty and no profile ever sees another's rows.
 *    (3) The Supabase Auth token refresh is single-flighted, so an
 *    expired token costs one round trip per session, not one per
 *    concurrent data call.
 *  - v1.135.0 COLD FOIL POCKET FIX (Nov 23, 2026): getSection used to
 *    serve every printing as ONE pocket labeled "Regular" with all
 *    finishes merged, so the Cold Foil half of every set never
 *    rendered (The First Chapter showed 216 pockets instead of 420,
 *    Hyperia City 242 instead of 446) and there was nowhere in the
 *    set view to record a foil as a foil. getSection now expands
 *    printings into pockets exactly like the live server
 *    (pocketsOfBridge mirrors server pocketsOf): ordinary base-set
 *    cards get a Regular pocket and a Cold Foil pocket side by
 *    side, each counted on its own; single-finish printings (Epic /
 *    Enchanted / Iconic chase cards, the thirteen foil-only
 *    Illumineer's Quest reprints, puzzle inserts, and printings
 *    owned in one finish family only) keep exactly one pocket in
 *    their real finish — no phantom pockets. The new
 *    adjustPocketCount handler is the finish-aware write path
 *    behind the pocket steppers: it maps the pocket to its finish
 *    server-side (same rules as the live server), writes the
 *    owner's collection_items row for that finish, and returns the
 *    pocket's new count and the card's new total. It bypasses the
 *    handler-result cache in dispatch — a delta write must execute
 *    every time it is asked for, never serve a cached result.
 *  - v1.136.0 PRICE-LOAD INTEGRITY + SETTINGS CLEANUP (Nov 26, 2026):
 *    (1) The portfolio total could drop by exactly the Lego value
 *    after the app sat in the background: a prices load that came
 *    back short at the tail (the game rows sort last) counted those
 *    rows as $0, and a short load saved into the durable cache made
 *    the wrong total stick. Three layers now guard it: (a) the
 *    paginator validates the assembled rows against the server's
 *    own count=exact total — a short load is re-walked serially
 *    once, and if it is still short the load FAILS instead of
 *    silently passing; (b) the durable prices cache can no longer
 *    be poisoned — a background refresh merges over the persisted
 *    rows by item_key (fresh values win, rows are never dropped),
 *    so the persisted set only ever gains or updates rows; (c)
 *    priceMap falls back to the last-known persisted row for any
 *    item a fresh load is missing, so game items keep their value
 *    instead of silently zeroing out. (2) The Settings "Check for
 *    Update" button is removed in the Play build: it belonged to
 *    the sideload/web update flow and could never find anything in
 *    a Play install (Play delivers updates). The shared web bundle
 *    keeps the control for the web app, where it works; the Play
 *    bridge hides the control's row and its status lines in the
 *    Settings About section (see hideUpdateControl below). The
 *    sideload flavor keeps the button.
 *  - v1.137.0 ITEMS-LOAD INTEGRITY + SESSION RECOVERY (Nov 28, 2026):
 *    1.136.0 guarded the PRICES loader only, and Anthony's on-device
 *    acceptance (Nov 27, 2026) failed: Profile -> Home dropped the
 *    total by exactly the Lego value again. The ITEMS loader had
 *    the identical hole: getFinance computes the Lego value from
 *    the items rows themselves, so a count-consistent short items
 *    refresh (its own count header matching the smaller set — the
 *    paginator's completeness check cannot see it) wiped the Lego
 *    item rows out of the durable cache and Lego counted $0. The
 *    items refresh now obeys the two-agreeing-walks rule: a refresh
 *    that comes back SMALLER than the durable set is never adopted
 *    or persisted on a single walk — it is recorded as a shrink
 *    candidate, and only when a later refresh (a separate walk, in
 *    a later session) returns the identical smaller set is it
 *    treated as a real removal and adopted. Until then the durable
 *    rows keep serving. (A plain union-by-key was rejected for
 *    items: it would resurrect cards legitimately removed on
 *    another device. Explicit on-device writes stay authoritative
 *    — refreshAfterItemWrite re-persists the mutated set directly.)
 *    (2) SESSION POISONING: 1.136.0's completeness throw landed on
 *    loaders that cached a REJECTED promise forever — one truncated
 *    load made Library, Collection and Profile fail for the whole
 *    session until the app was killed. No loader caches a rejection
 *    anymore: load() and loadDurable()'s first-load path clear
 *    their cache entry when the promise rejects, so the next call
 *    retries fresh and the app recovers on its own when the server
 *    does. The completeness throw itself stays — a short load must
 *    never silently pass. The regression harness for both failures
 *    (parity-nav-regression.mjs) is now a standing suite.
 *
 * v1.138.0 — SIX FIXES FROM ANTHONY'S 1.137.0 ACCEPTANCE (Nov 30, 2026):
 *    (1) SLAB ART: slabShape() served Anthony's own slab photos
 *    (bundled slab-<id>.jpg, imageSource "user"). Those photos were
 *    sent to Jarvis as REFERENCE ONLY — the top strip of each slab,
 *    never meant as show art. slabShape now serves the bundled comic
 *    FRONT COVER art (cover-<id>.jpg) with imageSource null, so the
 *    Library shelf, the slab detail page and the cert lookup all
 *    show the cover, and his photos appear nowhere in the app.
 *    (2) SETTINGS VERSION LABEL: the label is the web bundle's own
 *    APP_VERSION (its embedded build marker, frozen at the 1.133.0
 *    bundle build), NOT this bridge's version — repacks never touch
 *    the bundle, so the label read "1.133" on 1.137.0. Fixed in the
 *    repack pipeline (repack-play-1149.py rewrites the bundle's one
 *    build-marker string to the shipping version; the changelog
 *    history keys are untouched) and in client source for the next
 *    bundle build. This bridge's __VX_CONFIG__ was already correct.
 *    (3) ADMIN REFRESH: getAdminStats / getAdminStatsSnapshot (and
 *    the other registry list reads) were served from TWO caches —
 *    the dispatcher's 5-minute result cache AND load()'s
 *    forever-cached profiles/allitems promises — so the in-app
 *    refresh button and pull-down could never show a deletion
 *    (cheesemonger lingered until Anthony force-closed the app).
 *    Those actions now bypass the result cache entirely and force
 *    the registry loaders fresh on every call (FRESH_REGISTRY_ACTIONS).
 *    (4) SEALED HIDE: the bridge had NO setSectionIntroHidden handler
 *    at all — the client's Hide tap hit the unknown-action refusal,
 *    hence "cannot confirm the result. Reload to check." The three
 *    section-intro flags are device-local display prefs (same
 *    standing as the Home-tile visibility store): getSectionIntros
 *    now reads a localStorage store and setSectionIntroHidden
 *    writes it and returns the live server's { ok: true } shape, so
 *    Hide confirms in place. (5) BACK FROM SEALED: section switches
 *    REPLACE the single history entry (the client's three-back
 *    rule), so Back from a collection sub-screen reached from
 *    another section had no in-app entry beneath it and exited the
 *    app. A bridge back trap (below, __VX_BACK_TRAP__) arms on
 *    entering a collection sub-view: it pushes a copy of the entry
 *    being left, so one Back lands back on the previous screen,
 *    whose own popstate handling restores it. (6) Baseball brand
 *    pills spacing is a client-source edit (sports.tsx) — it cannot
 *    ride a bridge repack and awaits the next bundle rebuild; see
 *    BUILD-1149-REPORT.md. New standing suite: parity-1138.mjs.
 *
 * v1.139.0 — EMPTY-LOAD GUARD + IDENTITY HARDENING (Nov 30, 2026):
 *    1.137.0's acceptance passed at night and failed by morning:
 *    Anthony opened the app to a $6,618.72 total (exactly the Lego
 *    value gone) and every Lorcana set's progression at zero, while
 *    the server held his full 4,123 items / 10,030 copies. The
 *    diagnosis (diag/1137-morning-zero-diagnosis-2026-11-30.md)
 *    proved the adoption mechanism was 1.137.0's own items shrink
 *    guard: an EMPTY items result trivially "agrees with itself,"
 *    so two count-consistent empty walks satisfied the
 *    two-agreeing-walks rule and the guard ADOPTED and PERSISTED
 *    the empty set — legoValue $0, binder progression 0. The
 *    no-durable first-load path was worse: it adopted an empty
 *    first load in a single walk, unguarded. Fixes, all in
 *    loadDurable / the durable layer:
 *    (1) EMPTY IS NEVER ADOPTABLE as a shrink: a refresh that
 *    returns 0 items rows while the durable set is non-empty is a
 *    failed load — the durable rows keep serving, no shrink
 *    candidate is recorded, nothing is persisted. (A legitimately
 *    empty collection is a fresh-install state, not a shrink
 *    target.)
 *    (2) WHOLE-KIND DISAPPEARANCE IS A LOAD FAILURE, never a
 *    removal: a smaller refresh that drops a whole kind
 *    (card/game/comic/sealed) to zero while the durable set has
 *    that kind is rejected the same way. Real removals are partial
 *    and per-item; the two-agreeing-walks rule still adopts them.
 *    (3) THE FIRST LOAD IS GUARDED TOO: a first load that returns
 *    empty while this owner has prior traces on the device (a
 *    shrink candidate, a load-event history, or a remembered
 *    non-empty collection) retries once after a delay and is NEVER
 *    persisted empty; with no traces (a true fresh install) an
 *    empty first load behaves exactly as before. Every load
 *    outcome (adopt / candidate / confirmed shrink / rejected
 *    empty / rejected kind-loss / error, with row counts) is
 *    recorded in a per-owner events ring
 *    (vx_dcache_v1:<owner>:items:events) so a recurrence is
 *    diagnosable from data, not guesswork.
 *    (4) IDENTITY HARDENING: fetchProfileByAuth swallows errors to
 *    null, and on that null ensureIdentity could fall through to
 *    minting a NEW collector code — whose items walk is
 *    legitimately, count-consistently empty — and durableSweep
 *    then deleted the real owner's durable rows. Now: a null
 *    profile fetch first falls back to the same-breath registry
 *    list (the auth-linked row, if it is there, IS the profile);
 *    minting is refused outright when a local identity was EVER
 *    stored for that auth id (a per-auth seen marker survives
 *    partial storage loss) — the load fails with a clear error
 *    instead; owners that have ever resolved on this device with
 *    a non-empty collection are remembered (vx_dcache_owners_v1)
 *    and the identity-resolution sweep never deletes their
 *    durable entries. That protection lapses only under the
 *    diagnosis's own rule — once a DIFFERENT owner completes a
 *    successful non-empty items load on this device, their real
 *    load supersedes the old cache (durableSweepLoaded) — which
 *    a hiccup, whose walks are empty by construction, can never
 *    do; sign-out's explicit durableClearOwner is unchanged.
 *    Key isolation is unchanged: a different owner never READS
 *    another owner's durable rows.
 *    New standing suite: parity-1139.mjs (scenarios E1/E2/E3 plus
 *    the partial-shrink, whole-kind-loss and genuine-removal
 *    controls). The baseball brand-pill spacing remains a
 *    client-source edit awaiting the next bundle rebuild — it
 *    cannot ride a bridge repack (see BUILD-1150-REPORT.md).
 */
(function () {
  "use strict";
  var SB = "https://iilsbousebrgkmsimucq.supabase.co";
  var KEY = "sb_publishable_Qi1YZXJNCbiDSTs0pn3fQA_MKai5qNX"; // publishable by design; RLS is the protection layer
  var REST = SB + "/rest/v1/";

  // ---- v1.133.0: PER-USER IDENTITY (the Erik fix, Nov 20, 2026) -----------
  // Through 1.132.0 this bridge carried ONE hard-coded collector code
  // and served that collector's identity, collection, decks, inbox and
  // documents to WHOEVER opened the app — Erik installed from the
  // tester link and the app opened as ARuikis with Anthony's
  // collection. There is no default owner anymore. OWNER below is a
  // mutable binding that ensureIdentity() sets, per signed-in user,
  // BEFORE any handler runs (dispatch gates on it):
  //   - the Supabase Auth session identifies the user (JWT `sub`);
  //   - their profiles row is found by profiles.auth_user_id (the
  //     owner's row was linked to his Auth account in the Nov 17,
  //     2026 lockdown, so Anthony still lands on his own collection);
  //   - a signed-in user with no registry row yet gets a fresh,
  //     device-bound collector code and an EMPTY collection, and the
  //     Welcome registration flow (registerCollector below) writes
  //     their row into the registry under that code.
  // ROOT_CODE (the app owner's code, for Admin gating and the "root"
  // verified badge) is likewise resolved from the registry at run
  // time — the earliest-registered profile that carries an
  // auth_user_id link — never a baked-in constant.
  var OWNER = null; // == ME.code once identity resolves
  var ME = null; // {code, username, prefs, registered, authId, isOwner}
  var ROOT_CODE = null;
  var identityFlight = null;

  // ---- v1.130.6: build identity + update manifest -------------------------
  // BUILD_VERSION_CODE is baked at build time by the repack pipeline and
  // MUST equal the APK's manifest versionCode. The updater compares it
  // against the published manifest (apk/latest.json in the public
  // aruikis/Vault-X repo, served via raw.githubusercontent.com).
  var BUILD_VERSION_CODE = 1140;
  var BUILD_VERSION_NAME = "1.130.10";
  var UPDATE_MANIFEST_URL = "https://raw.githubusercontent.com/aruikis/Vault-X/main/apk/latest.json";
  // Build flavor, baked per build by the repack pipeline (same
  // mechanism as BUILD_VERSION_CODE): "play" = the Google Play
  // variant (this build); "sideload" = the direct-download APK line.
  // The Play variant must never offer a sideload update: Play policy
  // forbids self-install, the Play manifest carries no
  // REQUEST_INSTALL_PACKAGES, and Play delivers updates itself.
  // UPDATER_ENABLED is the one switch; the sideload flavor keeps
  // the updater exactly as it has worked since v1.130.6.
  var BUILD_FLAVOR = "play";
  var UPDATER_ENABLED = BUILD_FLAVOR !== "play";

  // ---- Binder group snapshot (verified live getbinder, 2026-11-16) -------
  // Static catalog constants per group; owned/missing are recomputed live.
  var BINDER_GROUPS = [{"costToComplete":3790.42,"key":"set:1","kind":"set","label":"Set 1","name":"The First Chapter","pages":35,"total":420,"unpricedMissing":0},{"costToComplete":1173.22,"key":"set:2","kind":"set","label":"Set 2","name":"Rise of the Floodborn","pages":35,"total":420,"unpricedMissing":0},{"costToComplete":1268.49,"key":"set:3","kind":"set","label":"Set 3","name":"Into the Inklands","pages":37,"total":435,"unpricedMissing":3},{"costToComplete":1270.76,"key":"set:4","kind":"set","label":"Set 4","name":"Ursula's Return","pages":36,"total":429,"unpricedMissing":0},{"costToComplete":1420.98,"key":"set:5","kind":"set","label":"Set 5","name":"Shimmering Skies","pages":36,"total":427,"unpricedMissing":0},{"costToComplete":1189.78,"key":"set:6","kind":"set","label":"Set 6","name":"Azurite Sea","pages":36,"total":426,"unpricedMissing":0},{"costToComplete":2385.65,"key":"set:7","kind":"set","label":"Set 7","name":"Archazia's Island","pages":36,"total":428,"unpricedMissing":0},{"costToComplete":3231.14,"key":"set:8","kind":"set","label":"Set 8","name":"Reign of Jafar","pages":36,"total":428,"unpricedMissing":0},{"costToComplete":15409.47,"key":"set:9","kind":"set","label":"Set 9","name":"Fabled","pages":38,"total":448,"unpricedMissing":0},{"costToComplete":6105.49,"key":"set:10","kind":"set","label":"Set 10","name":"Whispers in the Well","pages":38,"total":446,"unpricedMissing":0},{"costToComplete":6991.58,"key":"set:11","kind":"set","label":"Set 11","name":"Winterspell","pages":38,"total":447,"unpricedMissing":0},{"costToComplete":6943.73,"key":"set:12","kind":"set","label":"Set 12","name":"Wilds Unknown","pages":38,"total":447,"unpricedMissing":0},{"costToComplete":5870.66,"key":"set:13","kind":"set","label":"Set 13","name":"Attack of the Vine!","pages":38,"total":454,"unpricedMissing":0},{"costToComplete":5264.37,"key":"set:14","kind":"set","label":"Set 14","name":"Hyperia City","pages":38,"total":446,"unpricedMissing":0},{"costToComplete":1.17,"key":"puzzle:1","kind":"puzzle","label":"Puzzle","name":"The First Chapter","pages":1,"total":5,"unpricedMissing":0},{"costToComplete":0.32,"key":"puzzle:2","kind":"puzzle","label":"Puzzle","name":"Rise of the Floodborn","pages":1,"total":5,"unpricedMissing":1},{"costToComplete":2.19,"key":"puzzle:4","kind":"puzzle","label":"Puzzle","name":"Ursula's Return","pages":1,"total":10,"unpricedMissing":0},{"costToComplete":0,"key":"puzzle:5","kind":"puzzle","label":"Puzzle","name":"Shimmering Skies","pages":1,"total":5,"unpricedMissing":5},{"costToComplete":2.12,"key":"puzzle:6","kind":"puzzle","label":"Puzzle","name":"Azurite Sea","pages":1,"total":10,"unpricedMissing":0},{"costToComplete":0.25,"key":"puzzle:7","kind":"puzzle","label":"Puzzle","name":"Archazia's Island","pages":2,"total":21,"unpricedMissing":19},{"costToComplete":12.34,"key":"puzzle:8","kind":"puzzle","label":"Puzzle","name":"Reign of Jafar","pages":2,"total":20,"unpricedMissing":1},{"costToComplete":4.84,"key":"puzzle:9","kind":"puzzle","label":"Puzzle","name":"Fabled","pages":1,"total":10,"unpricedMissing":0},{"costToComplete":0,"key":"puzzle:10","kind":"puzzle","label":"Puzzle","name":"Whispers in the Well","pages":2,"total":19,"unpricedMissing":19},{"costToComplete":4.49,"key":"puzzle:11","kind":"puzzle","label":"Puzzle","name":"Winterspell","pages":2,"total":19,"unpricedMissing":0},{"costToComplete":1.43,"key":"puzzle:12","kind":"puzzle","label":"Puzzle","name":"Wilds Unknown","pages":1,"total":10,"unpricedMissing":0},{"costToComplete":1.67,"key":"puzzle:13","kind":"puzzle","label":"Puzzle","name":"Attack of the Vine!","pages":1,"total":10,"unpricedMissing":0},{"costToComplete":0.12,"key":"puzzle:14","kind":"puzzle","label":"Puzzle","name":"Hyperia City","pages":1,"total":12,"unpricedMissing":0},{"costToComplete":12062.49,"key":"promo:P1","kind":"promo","label":"P1","name":"Promo Set 1","pages":4,"total":39,"unpricedMissing":0},{"costToComplete":505.86,"key":"promo:P2","kind":"promo","label":"P2","name":"Promo Set 2","pages":4,"total":38,"unpricedMissing":0},{"costToComplete":2962.75,"key":"promo:P3","kind":"promo","label":"P3","name":"Promo Set 3","pages":5,"total":59,"unpricedMissing":2},{"costToComplete":0,"key":"promo:P4","kind":"promo","label":"P4","name":"Promo Set 4","pages":1,"total":9,"unpricedMissing":1},{"costToComplete":21.38,"key":"promo:PD1","kind":"promo","label":"PD1","name":"PD1 Promos","pages":2,"total":19,"unpricedMissing":3},{"costToComplete":752.74,"key":"promo:D23","kind":"promo","label":"D23","name":"D23 Collection","pages":2,"total":16,"unpricedMissing":4},{"costToComplete":7704.92,"key":"promo:C1","kind":"promo","label":"C1","name":"Lorcana Challenge","pages":1,"total":11,"unpricedMissing":2},{"costToComplete":6735.1,"key":"promo:C2","kind":"promo","label":"C2","name":"Lorcana Challenge Year 3","pages":2,"total":21,"unpricedMissing":10},{"costToComplete":474.45,"key":"promo:CC1","kind":"promo","label":"CC1","name":"Curator's Collection: Heroines","pages":1,"total":6,"unpricedMissing":0},{"costToComplete":129.16,"key":"promo:DIS","kind":"promo","label":"DIS","name":"EPCOT Festival of the Arts","pages":2,"total":14,"unpricedMissing":11},{"costToComplete":0,"key":"promo:RPH","kind":"promo","label":"RPH","name":"Ravensburger Play Hub","pages":1,"total":7,"unpricedMissing":2},{"costToComplete":0,"key":"promo:C3","kind":"promo","label":"C3","name":"Challenge Series 3","pages":2,"total":17,"unpricedMissing":17},{"costToComplete":228.96,"key":"promo:CC2","kind":"promo","label":"CC2","name":"Curator's Collection: Beauty and the Beast","pages":1,"total":6,"unpricedMissing":1},{"costToComplete":0,"key":"puzzle:Q3","kind":"puzzle","label":"Puzzle","name":"Illumineer's Quest: The Great Hunny Rescue","pages":1,"total":2,"unpricedMissing":0},{"costToComplete":0,"key":"encounter:Q3","kind":"puzzle","label":"Encounters","name":"Illumineer's Quest: The Great Hunny Rescue","pages":1,"total":6,"unpricedMissing":6},{"costToComplete":0,"key":"puzzle:Q1","kind":"puzzle","label":"Puzzle","name":"Illumineer's Quest: Deep Trouble","pages":1,"total":1,"unpricedMissing":0},{"costToComplete":0,"key":"puzzle:Q2","kind":"puzzle","label":"Puzzle","name":"Illumineer's Quest: Palace Heist","pages":1,"total":1,"unpricedMissing":0},{"costToComplete":0,"key":"promo:P5","kind":"promo","label":"P5","name":"Promo Set 5","pages":1,"total":1,"unpricedMissing":1},{"costToComplete":0,"key":"quest:Q1","kind":"quest","label":"Quest Q1","name":"Illumineer's Quest: Deep Trouble","pages":3,"total":31,"unpricedMissing":0},{"costToComplete":0,"key":"quest:Q2","kind":"quest","label":"Quest Q2","name":"Illumineer's Quest: Palace Heist","pages":3,"total":35,"unpricedMissing":0},{"costToComplete":0,"key":"quest:Q3","kind":"quest","label":"Quest Q3","name":"Illumineer's Quest: The Great Hunny Rescue","pages":4,"total":38,"unpricedMissing":0}];
  var SET_NAMES = {1:"The First Chapter",2:"Rise of the Floodborn",3:"Into the Inklands",4:"Ursula's Return",5:"Shimmering Skies",6:"Azurite Sea",7:"Archazia's Island",8:"Reign of Jafar",9:"Fabled",10:"Whispers in the Well",11:"Winterspell",12:"Wilds Unknown",13:"Attack of the Vine!",14:"Hyperia City"};

  // ---- Supabase helpers ----------------------------------------------------
  function sb(path) {
    return fetch(REST + path, { headers: { apikey: KEY, Authorization: "Bearer " + KEY } })
      .then(function (r) { if (!r.ok) throw new Error("Supabase " + r.status + " on " + path); return r.json(); });
  }
  // --- Supabase Auth fallback for vx_* tables -------------------------------
  // Before the lockdown SQL runs, vx_* tables answer the publishable key.
  // After it runs, anon reads return empty/401 and the bridge signs in with
  // Supabase Auth (session kept in localStorage) and retries with the JWT.
  // Canary: vx_finance_history is known to hold the owner's rows, so an
  // empty anon read means the lockdown is in effect.
  var authSession = null;
  try { authSession = JSON.parse(localStorage.getItem("vx_sb_session") || "null"); } catch (e) {}
  function saveSession(s) {
    authSession = s;
    try { if (s) localStorage.setItem("vx_sb_session", JSON.stringify(s)); else localStorage.removeItem("vx_sb_session"); } catch (e) {}
  }
  function authTokenValid() {
    return authSession && authSession.access_token && authSession.expires_at && Date.now() / 1000 < authSession.expires_at - 30;
  }
  function gotrue(body, grant) {
    return fetch(SB + "/auth/v1/token?grant_type=" + grant, {
      method: "POST", headers: { apikey: KEY, "content-type": "application/json" }, body: JSON.stringify(body)
    }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error_description || j.msg || "sign-in failed"); return j; }); })
      .then(function (j) {
        var s = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Math.floor(Date.now() / 1000) + (j.expires_in || 3600) };
        saveSession(s); return s;
      });
  }
  // ---- Sign-in / sign-up / password recovery (launch build) --------------
  // The published password-reset page (built and verified live Nov 20,
  // 2026; also the Supabase project's Site URL). Recovery emails must
  // land THERE, never on Supabase's localhost default.
  var RESET_URL = "https://aruikis.github.io/vault-x-reset/";
  // GoTrue endpoints other than the token grant (sign-up, recovery).
  function goauth(path, body) {
    return fetch(SB + "/auth/v1/" + path, {
      method: "POST", headers: { apikey: KEY, "content-type": "application/json" }, body: JSON.stringify(body || {})
    }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error_description || j.msg || j.error || "request failed"); return j; }); });
  }
  function sessionFromToken(j) {
    var s = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Math.floor(Date.now() / 1000) + (j.expires_in || 3600) };
    saveSession(s); return s;
  }
  // SINGLE-FLIGHT (login-bounce fix, Nov 20, 2026): the app fires many
  // data calls at once on open; before this, EACH one that found the
  // data locked opened its own sign-in overlay. Signing in closed the
  // top overlay and revealed the next one underneath — it looked
  // exactly like the login had been accepted and then bounced back
  // to the sign-in page, while the session itself had in fact
  // persisted (a relaunch opened signed-in). Now every waiting call
  // shares ONE prompt promise and ONE overlay.
  var signInFlight = null;
  function promptSignIn() {
    if (signInFlight) return signInFlight;
    signInFlight = new Promise(function (resolve, reject) {
      if (typeof document === "undefined") { reject(new Error("Vault X data is locked — sign in required (open the APK to sign in).")); return; }
      var mode = "signin"; // 'signin' | 'signup'
      var wrap = document.createElement("div");
      wrap.style.cssText = "position:fixed;inset:0;background:rgba(4,6,12,.92);z-index:99999;display:flex;align-items:center;justify-content:center;font-family:system-ui";
      wrap.innerHTML = '<form style="background:#101623;border:1px solid #b08d57;border-radius:14px;padding:22px;width:min(320px,86vw);color:#e8e2d4">'
        + '<div class="vxtitle" style="font-size:17px;margin-bottom:6px">Vault X — sign in</div>'
        + '<div class="vxsub" style="font-size:12.5px;opacity:.75;margin-bottom:14px">Your collection data is locked to your account. Sign in once on this device.</div>'
        + '<input name="email" type="email" placeholder="Email" autocomplete="username" style="width:100%;box-sizing:border-box;margin-bottom:8px;padding:10px;border-radius:8px;border:1px solid #39415a;background:#0a0f1c;color:#fff">'
        + '<input name="password" type="password" placeholder="Password" autocomplete="current-password" style="width:100%;box-sizing:border-box;margin-bottom:8px;padding:10px;border-radius:8px;border:1px solid #39415a;background:#0a0f1c;color:#fff">'
        + '<input name="confirm" type="password" placeholder="Confirm password" autocomplete="new-password" style="width:100%;box-sizing:border-box;margin-bottom:12px;padding:10px;border-radius:8px;border:1px solid #39415a;background:#0a0f1c;color:#fff;display:none">'
        + '<div class="vxerr" style="color:#e08a8a;font-size:12px;min-height:14px;margin-bottom:4px"></div>'
        + '<div class="vxmsg" style="color:#9fd8a8;font-size:12px;min-height:14px;margin-bottom:8px"></div>'
        + '<button class="vxgo" style="width:100%;padding:11px;border:0;border-radius:8px;background:#b08d57;color:#12100a;font-weight:600">Sign in</button>'
        + '<div style="display:flex;justify-content:space-between;margin-top:12px">'
        + '<button type="button" class="vxforgot" style="background:none;border:0;color:#c9a86a;font-size:12.5px;padding:4px 0;text-decoration:underline">Forgot password?</button>'
        + '<button type="button" class="vxswap" style="background:none;border:0;color:#c9a86a;font-size:12.5px;padding:4px 0;text-decoration:underline">Create account</button>'
        + '</div></form>';
      document.body.appendChild(wrap);
      var form = wrap.querySelector("form");
      var errEl = wrap.querySelector(".vxerr");
      var msgEl = wrap.querySelector(".vxmsg");
      var confirmEl = wrap.querySelector('input[name="confirm"]');
      function setMode(m) {
        mode = m;
        errEl.textContent = ""; msgEl.textContent = "";
        wrap.querySelector(".vxtitle").textContent = m === "signup" ? "Vault X — create account" : "Vault X — sign in";
        wrap.querySelector(".vxsub").textContent = m === "signup"
          ? "Create your Vault X account with an email and a password. You will pick your collector username inside the app."
          : "Your collection data is locked to your account. Sign in once on this device.";
        wrap.querySelector('input[name="password"]').setAttribute("autocomplete", m === "signup" ? "new-password" : "current-password");
        confirmEl.style.display = m === "signup" ? "block" : "none";
        wrap.querySelector(".vxgo").textContent = m === "signup" ? "Create account" : "Sign in";
        wrap.querySelector(".vxswap").textContent = m === "signup" ? "Already have an account? Sign in" : "Create account";
        wrap.querySelector(".vxforgot").style.display = m === "signup" ? "none" : "block";
      }
      function done(s) {
        wrap.remove(); cache = {}; resultCache = {}; vxMode = null; authFlight = null;
        ME = null; identityFlight = null; OWNER = null; ROOT_CODE = null;
        resolve(s);
      }
      wrap.querySelector(".vxswap").addEventListener("click", function () {
        setMode(mode === "signup" ? "signin" : "signup");
      });
      wrap.querySelector(".vxforgot").addEventListener("click", function () {
        var email = String(new FormData(form).get("email") || "").trim();
        errEl.textContent = ""; msgEl.textContent = "";
        if (!email) { errEl.textContent = "Enter your email above first, then tap Forgot password."; return; }
        goauth("recover?redirect_to=" + encodeURIComponent(RESET_URL), { email: email })
          .then(function () { msgEl.textContent = "Password reset email sent — check your inbox and follow its link to set a new password."; })
          .catch(function (err) { errEl.textContent = String(err.message || err); });
      });
      form.addEventListener("submit", function (ev) {
        ev.preventDefault();
        var fd = new FormData(ev.target);
        var email = String(fd.get("email") || "").trim();
        var password = String(fd.get("password") || "");
        errEl.textContent = ""; msgEl.textContent = "";
        if (mode === "signup") {
          if (password.length < 6) { errEl.textContent = "Use a password of at least 6 characters."; return; }
          if (password !== String(fd.get("confirm") || "")) { errEl.textContent = "The two passwords don't match."; return; }
          goauth("signup", { email: email, password: password })
            .then(function (j) {
              if (j && j.access_token) { done(sessionFromToken(j)); return; }
              // Email confirmation is on: the account exists but no
              // session was issued. Say so plainly and return the
              // form to sign-in mode — never fake a sign-in.
              setMode("signin");
              msgEl.textContent = "Account created — tap the confirmation link in your email, then sign in here.";
            })
            .catch(function (err) { errEl.textContent = String(err.message || err); });
          return;
        }
        gotrue({ email: email, password: password }, "password")
          .then(function (s) { done(s); })
          .catch(function (err) { errEl.textContent = String(err.message || err); });
      });
    }).then(function (s) { signInFlight = null; return s; }, function (e) { signInFlight = null; throw e; });
    return signInFlight;
  }
  // v1.134.0: single-flight the token refresh. Before, EVERY data
  // call that arrived with an expired token fired its own gotrue
  // refresh (Supabase rotates refresh tokens, so parallel refreshes
  // could also race each other); now all callers share one flight.
  var authFlight = null;
  function ensureAuth() {
    if (authTokenValid()) return Promise.resolve(authSession);
    if (authFlight) return authFlight;
    var start = (authSession && authSession.refresh_token)
      ? gotrue({ refresh_token: authSession.refresh_token }, "refresh_token").catch(function () { return promptSignIn(); })
      : promptSignIn();
    authFlight = start.then(function (s) { authFlight = null; return s; },
      function (e) { authFlight = null; throw e; });
    return authFlight;
  }
  var vxMode = null; // 'anon' | 'auth'
  // Single-flight here too: concurrent first calls share ONE canary
  // read (and therefore one sign-in prompt) instead of racing.
  var vxAccessFlight = null;
  function vxAccess() {
    if (vxMode) return Promise.resolve(vxMode);
    if (vxAccessFlight) return vxAccessFlight;
    vxAccessFlight = sb("vx_finance_history?select=collector_id&limit=1").then(function (rows) {
      if (rows && rows.length > 0) { vxMode = "anon"; return vxMode; }
      return ensureAuth().then(function () { vxMode = "auth"; return vxMode; });
    }).catch(function () {
      return ensureAuth().then(function () { vxMode = "auth"; return vxMode; });
    }).then(function (m) { vxAccessFlight = null; return m; }, function (e) { vxAccessFlight = null; throw e; });
    return vxAccessFlight;
  }
  function sbVX(path) {
    return vxAccess().then(function (mode) {
      var bearer = mode === "auth" && authSession ? authSession.access_token : KEY;
      return fetch(REST + path, { headers: { apikey: KEY, Authorization: "Bearer " + bearer } })
        .then(function (r) { if (!r.ok) throw new Error("Supabase " + r.status + " on " + path); return r.json(); });
    });
  }
  // ---- v1.134.0: parallel pagination --------------------------------------
  // The two big loaders (collection_items, vx_item_prices) used to
  // fetch their 1,000-row pages strictly one at a time — 5 serial
  // round trips each, chained end to end on every cold open. Now the
  // first page is requested with Prefer: count=exact; PostgREST's
  // content-range header then gives the exact row total, and the
  // remaining pages are fetched concurrently (bounded, 4 at a time)
  // and reassembled in page order. Every paginated path carries a
  // deterministic order= (see the NOTE on sbAll), so page N holds
  // the same rows no matter when it is fetched — the row set and its
  // order are identical to the serial version, proven by the
  // parity-perf harness. If the count header is missing (older
  // PostgREST, a mock, a proxy that strips it), the loader falls
  // back to the original serial walk, unchanged.
  var PAGE_SIZE = 1000, PAGE_CONCURRENCY = 4;
  function parseRangeTotal(headers) {
    try {
      var cr = headers && headers.get ? headers.get("content-range") : null;
      if (!cr) return null;
      var total = parseInt(String(cr).split("/")[1], 10);
      return isFinite(total) ? total : null;
    } catch (e) { return null; }
  }
  // pageFn(offset) -> Promise<{rows, total|null}>.
  // v1.136.0 COMPLETENESS CHECK: whenever the server reported a
  // count=exact total, the assembled rows are validated against it
  // before the load is allowed to resolve. The old code trusted any
  // 200 response: a page that came back truncated (or a first page
  // short against its own count) silently ended the load, and the
  // missing tail rows — the game prices sort last — were then
  // treated as $0 and persisted. Now a short assembly triggers ONE
  // full serial re-walk; if that is still short of the count the
  // server itself reported, the load REJECTS, so callers keep their
  // last-known rows instead of a silently truncated set. When no
  // count header exists (older PostgREST, proxies), behavior is
  // exactly the pre-1.136.0 serial walk.
  function paginateAll(pageFn) {
    function serialFrom(firstRows, startPage, expected) {
      var out = firstRows, page = startPage;
      function next() {
        return pageFn(page * PAGE_SIZE).then(function (res) {
          if (res.total != null && (expected == null || res.total > expected)) expected = res.total;
          out = out.concat(res.rows);
          if (res.rows.length === PAGE_SIZE) { page++; return next(); }
          return { rows: out, expected: expected };
        });
      }
      return next();
    }
    var retried = false;
    function finish(rows, expected) {
      if (expected == null || rows.length >= expected) return rows;
      if (!retried) {
        retried = true;
        return attemptSerial();
      }
      throw new Error("incomplete paginated load: got " + rows.length + " of " + expected + " rows");
    }
    function attemptSerial() {
      return pageFn(0).then(function (first) {
        if (first.rows.length < PAGE_SIZE) return finish(first.rows, first.total);
        return serialFrom(first.rows, 1, first.total).then(function (r) {
          return finish(r.rows, r.expected);
        });
      });
    }
    return pageFn(0).then(function (first) {
      var total = first.total;
      if (first.rows.length < PAGE_SIZE) {
        // A first page short against its own reported count is a
        // truncated load, not the end of the table — keep walking.
        if (total == null || first.rows.length >= total) return first.rows;
        return serialFrom(first.rows, 1, total).then(function (r) {
          return finish(r.rows, r.expected);
        });
      }
      if (total == null || total <= first.rows.length) {
        return serialFrom(first.rows, 1, total).then(function (r) {
          return finish(r.rows, r.expected);
        });
      }
      var pages = Math.ceil(total / PAGE_SIZE);
      var results = [first.rows];
      var nextPage = 1;
      function wave() {
        if (nextPage >= pages) return Promise.resolve();
        var batch = [];
        while (nextPage < pages && batch.length < PAGE_CONCURRENCY) {
          batch.push(nextPage); nextPage++;
        }
        return Promise.all(batch.map(function (p) {
          return pageFn(p * PAGE_SIZE).then(function (res) { results[p] = res.rows; });
        })).then(wave);
      }
      return wave().then(function () {
        var out = [];
        results.forEach(function (rows) { out = out.concat(rows); });
        // The count was a snapshot: if the final page came back full,
        // rows may have been added after it was taken — keep walking
        // serially until a short page, exactly like the old loader.
        if (results[pages - 1] && results[pages - 1].length === PAGE_SIZE) {
          return serialFrom(out, pages, total).then(function (r) {
            return finish(r.rows, r.expected);
          });
        }
        return finish(out, total);
      });
    });
  }
  function sbVXCounted(path) {
    return vxAccess().then(function (mode) {
      var bearer = mode === "auth" && authSession ? authSession.access_token : KEY;
      return fetch(REST + path, { headers: { apikey: KEY, Authorization: "Bearer " + bearer, Prefer: "count=exact" } })
        .then(function (r) {
          if (!r.ok) throw new Error("Supabase " + r.status + " on " + path);
          var total = parseRangeTotal(r.headers);
          return r.json().then(function (rows) { return { rows: rows, total: total }; });
        });
    });
  }
  function sbVXAll(path) {
    var sep = path.indexOf("?") >= 0 ? "&" : "?";
    return paginateAll(function (offset) {
      return sbVXCounted(path + sep + "limit=" + PAGE_SIZE + "&offset=" + offset);
    });
  }
  function sbCounted(path) {
    return fetch(REST + path, { headers: { apikey: KEY, Authorization: "Bearer " + KEY, Prefer: "count=exact" } })
      .then(function (r) {
        if (!r.ok) throw new Error("Supabase " + r.status + " on " + path);
        var total = parseRangeTotal(r.headers);
        return r.json().then(function (rows) { return { rows: rows, total: total }; });
      });
  }
  function sbAll(path) { // paginate past the 1000-row PostgREST cap.
    // NOTE: every paginated path MUST carry a deterministic order= —
    // offset pagination over an unordered PostgREST result can return
    // duplicate rows and skip others between pages (v1.130.2 harness
    // caught copies inflating 9,886 -> 10,645 on an unordered re-run).
    var sep = path.indexOf("?") >= 0 ? "&" : "?";
    return paginateAll(function (offset) {
      return sbCounted(path + sep + "limit=" + PAGE_SIZE + "&offset=" + offset);
    });
  }

  // ---- Identity resolution (v1.133.0) -------------------------------------
  // Collector codes + invite codes use the live server's exact
  // algorithms (server/src/actions.ts: newCollectorCode,
  // inviteCodeForCollector), so a code minted here is
  // indistinguishable from one the server mints.
  var CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  function newCollectorCode() {
    var bytes = new Uint8Array(8);
    var c = (typeof window !== "undefined" && window.crypto)
      || (typeof globalThis !== "undefined" && globalThis.crypto);
    if (c && c.getRandomValues) c.getRandomValues(bytes);
    else for (var k = 0; k < 8; k++) bytes[k] = Math.floor(Math.random() * 256);
    var chars = [];
    for (var i = 0; i < 8; i++) chars.push(CODE_ALPHABET.charAt(bytes[i] % CODE_ALPHABET.length));
    return "MC-" + chars.slice(0, 4).join("") + "-" + chars.slice(4).join("");
  }
  function inviteCodeForCollector(collectorCode) {
    var hash = 0x811c9dc5;
    var seed = "vaultx-invite:" + collectorCode;
    for (var i = 0; i < seed.length; i++) {
      hash ^= seed.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    var out = "", h = hash >>> 0;
    for (var j = 0; j < 6; j++) {
      out += CODE_ALPHABET.charAt(h % CODE_ALPHABET.length);
      h = ((Math.imul(h ^ (h >>> 13), 0x01000193) >>> 0) ^ (j + 1)) >>> 0;
    }
    return "VX-" + out;
  }
  // The signed-in user's Auth id: the `sub` claim of the session JWT.
  function authUserId() {
    try {
      var t = authSession && authSession.access_token;
      if (!t) return null;
      var parts = String(t).split(".");
      if (parts.length < 2) return null;
      var b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      while (b64.length % 4) b64 += "=";
      var json = decodeURIComponent(atob(b64).split("").map(function (c) {
        return "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2);
      }).join(""));
      var payload = JSON.parse(json);
      return payload.sub || null;
    } catch (e) { return null; }
  }
  // Device-bound identity for a signed-in user who has no registry
  // row yet: their minted code (+ username once they register) is
  // kept per Auth id, so a different person signing in on the same
  // device never inherits it.
  var IDENTITY_KEY = "vx_identity_v1";
  function readLocalIdentities() {
    try {
      var v = JSON.parse(localStorage.getItem(IDENTITY_KEY) || "{}");
      return v && typeof v === "object" ? v : {};
    } catch (e) { return {}; }
  }
  function saveLocalIdentity(authId, entry) {
    try {
      var all = readLocalIdentities();
      all[authId] = entry;
      localStorage.setItem(IDENTITY_KEY, JSON.stringify(all));
      // v1.139.0: a per-auth "seen" marker, stored separately from
      // the identity map so it survives the map itself being lost
      // (partial storage eviction). ensureIdentity refuses to mint
      // a second code for an auth id this device has seen before.
      localStorage.setItem(IDENTITY_KEY + ":seen:" + authId, "1");
    } catch (e) { /* in-memory only */ }
  }
  // v1.139.0: has a local identity EVER been stored for this auth
  // id on this device? True when the identity map still holds the
  // entry, or when the seen marker survives even if the map entry
  // was lost.
  function identityWasStored(authId) {
    try {
      if (localStorage.getItem(IDENTITY_KEY + ":seen:" + authId)) return true;
      return !!readLocalIdentities()[authId];
    } catch (e) { return false; }
  }
  // Welcome-completion flags, per Auth id: set when THIS device's
  // bridge registration created the profile, cleared by
  // completeWelcome. A profile that already lives in the registry
  // (Anthony's) never owes the Welcome flow on a new build.
  var WELCOME_KEY = "vx_welcome_pending";
  function welcomePending(authId) {
    try { return !!JSON.parse(localStorage.getItem(WELCOME_KEY) || "{}")[authId]; }
    catch (e) { return false; }
  }
  function setWelcomePending(authId, on) {
    try {
      var all = JSON.parse(localStorage.getItem(WELCOME_KEY) || "{}");
      if (on) all[authId] = 1; else delete all[authId];
      localStorage.setItem(WELCOME_KEY, JSON.stringify(all));
    } catch (e) { /* in-memory only */ }
  }
  // The app owner, resolved from the registry: the earliest-created
  // profile carrying an auth_user_id link. (The owner's row was
  // linked during the Nov 17, 2026 Auth lockdown; test rows carry
  // no link, and later registrants are created later.)
  function computeRootCode(profs) {
    var linked = (profs || []).filter(function (r) { return r.auth_user_id; });
    linked.sort(function (a, b) { return String(a.created_at).localeCompare(String(b.created_at)); });
    return linked.length ? linked[0].collector_id : null;
  }
  function fetchProfileByAuth(authId) {
    return sbVX("profiles?auth_user_id=eq." + encodeURIComponent(authId) + "&select=collector_id,username,trust_score,created_at,auth_user_id,prefs")
      .then(function (rows) { return rows && rows[0] ? rows[0] : null; })
      .catch(function () { return null; });
  }
  // Write my registry row (registration / sync). INSERT ONLY: a row
  // that already exists on the server is never overwritten — an
  // upsert would reset the owner's saved prefs and trust score
  // every time the client's auto-sync fires. Resolves true when the
  // row is on the server afterwards.
  function publishMyProfile(code, username, authId) {
    return sb("profiles?collector_id=eq." + encodeURIComponent(code) + "&select=collector_id")
      .then(function (rows) {
        if (rows && rows.length) return true;
        return fetch(REST + "profiles", {
          method: "POST",
          headers: { apikey: KEY, Authorization: "Bearer " + (authSession ? authSession.access_token : KEY),
            "content-type": "application/json", Prefer: "return=representation" },
          body: JSON.stringify({ collector_id: code, username: username, auth_user_id: authId, trust_score: 0, prefs: {} })
        }).then(function (r) { return r.ok; }).catch(function () { return false; });
      }).catch(function () { return false; });
  }
  function ensureIdentity() {
    if (ME) return Promise.resolve(ME);
    if (identityFlight) return identityFlight;
    identityFlight = ensureAuth().then(function () {
      var authId = authUserId();
      if (!authId) throw new Error("Vault X could not read the signed-in account — sign in again.");
      return Promise.all([fetchProfileByAuth(authId), allProfiles()]).then(function (res) {
        var row = res[0];
        // v1.139.0 IDENTITY HARDENING: fetchProfileByAuth swallows
        // errors to null. If it came back null but the registry
        // list fetched in the same breath contains this auth id's
        // linked row, that row IS the profile — falling through
        // would mint a brand-new collector code (whose collection
        // is legitimately empty) for a user who already has one.
        if (!row) {
          row = (res[1] || []).filter(function (p) { return p.auth_user_id === authId; })[0] || null;
        }
        ROOT_CODE = computeRootCode(res[1]);
        var local = readLocalIdentities()[authId] || null;
        var code, username = null, prefs = {};
        if (row) {
          code = row.collector_id; username = row.username; prefs = row.prefs || {};
        } else if (local && local.code) {
          code = local.code; username = local.username || null;
          // A registration that never reached the registry (RLS or a
          // dropped connection) retries its publish in the
          // background whenever the username is known.
          if (username) {
            publishMyProfile(code, username, authId).then(function (ok) {
              if (ok && ME && ME.code === code) ME.registered = true;
            });
          }
        } else {
          // v1.139.0: never mint a second code for an auth id this
          // device has EVER stored an identity for. Reaching here
          // with a seen marker means the profile fetch failed AND
          // the local entry was lost — minting would manufacture a
          // new, empty identity and (via the sweep) endanger the
          // real owner's durable cache. Fail the load instead; the
          // next open retries with the real identity.
          if (identityWasStored(authId)) {
            throw new Error("Vault X could not load your profile just now — check your connection and reopen the app.");
          }
          code = newCollectorCode();
          saveLocalIdentity(authId, { code: code, username: null });
        }
        OWNER = code;
        ME = { code: code, username: username, prefs: prefs,
          registered: !!row, authId: authId,
          isOwner: !!ROOT_CODE && code === ROOT_CODE };
        // v1.139.0: remember that this owner has resolved on this
        // device (durableSweep protects remembered owners below).
        ownerEverMark(code, false);
        // v1.134.0: a different owner resolving on this device sweeps
        // the previous owner's durable loader cache (owner change).
        durableSweep(code);
        if (typeof globalThis !== "undefined" && globalThis.__VX_CONFIG__) globalThis.__VX_CONFIG__.owner = code;
        return ME;
      });
    }).then(function (m) { identityFlight = null; return m; },
      function (e) { identityFlight = null; throw e; });
    return identityFlight;
  }

  var cache = {};
  // v1.137.0: never cache a REJECTED promise. 1.136.0's completeness
  // throw made this fatal: a load that rejected once (a transiently
  // truncated page walk) stayed cached, so every later call re-threw
  // the same error for the rest of the session — Library, Collection
  // and Profile all dead until the app was killed. Now a rejection
  // clears its own cache entry, so the next call retries fresh and
  // the screens recover on their own when the server does.
  function load(name, fn) {
    if (!cache[name]) {
      var p = fn();
      p.then(null, function () { if (cache[name] === p) cache[name] = null; });
      cache[name] = p;
    }
    return cache[name];
  }
  // ---- v1.134.0: durable per-owner cache (stale-while-revalidate) --------
  // The loaders' caches above are in-memory only, so every cold open
  // re-ran the full download chain before anything rendered. The two
  // big loaders (items, prices) now also persist their rows in
  // localStorage, keyed by OWNER: a cold open serves the last-known
  // rows immediately and refreshes them in the background; when the
  // refresh lands it replaces the in-memory rows, re-persists, and
  // drops the handler-result cache so the next call recomputes from
  // fresh data. Isolation rules (testers share devices):
  //  - keys carry the owner code; a different owner NEVER reads them;
  //  - sign-out removes the signing-out owner's entries (doSignOut);
  //  - ensureIdentity sweeps any entry that is not the resolved
  //    owner's (owner change on a shared device);
  //  - a fresh install has no entries and loads from the network,
  //    exactly as before — a shared install still starts empty.
  // Persistence is best-effort: quota or storage errors fall back to
  // the in-memory behavior, never to an error the user can see.
  var DURABLE_PREFIX = "vx_dcache_v1:";
  function durableKey(owner, name) { return DURABLE_PREFIX + owner + ":" + name; }
  function durableGet(owner, name) {
    try {
      var raw = localStorage.getItem(durableKey(owner, name));
      if (!raw) return null;
      var ent = JSON.parse(raw);
      return ent && Array.isArray(ent.rows) ? ent.rows : null;
    } catch (e) { return null; }
  }
  function durableSet(owner, name, rows) {
    try { localStorage.setItem(durableKey(owner, name), JSON.stringify({ t: Date.now(), rows: rows })); }
    catch (e) { /* quota/private mode: in-memory cache still applies */ }
  }
  function durableClearOwner(owner) {
    if (!owner) return;
    try {
      localStorage.removeItem(durableKey(owner, "items"));
      localStorage.removeItem(durableKey(owner, "prices"));
      localStorage.removeItem(durableKey(owner, "items") + ":shrink");
      localStorage.removeItem(durableKey(owner, "prices") + ":shrink");
      localStorage.removeItem(durableKey(owner, "items") + ":events");
      localStorage.removeItem(durableKey(owner, "prices") + ":events");
    } catch (e) {}
  }
  function durableSweep(keepOwner) {
    try {
      var drop = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf(DURABLE_PREFIX) === 0
          && k.indexOf(DURABLE_PREFIX + keepOwner + ":") !== 0) drop.push(k);
      }
      drop.forEach(function (k) {
        // v1.139.0: an owner that has EVER resolved on this device
        // with a non-empty collection keeps its durable entries at
        // identity-resolution time — an identity hiccup resolving a
        // different code here must not be able to delete the real
        // owner's cache (the Nov 30 diagnosis, candidate 2). The
        // entries stay keyed to that owner and are never READ by
        // another owner's session, so isolation is unchanged. The
        // protection lapses only under the diagnosis's own rule:
        // once a DIFFERENT owner completes a successful non-empty
        // items load on this device (durableSweepLoaded below) —
        // something a hiccup, whose walks are empty by
        // construction, can never do — or on the protected owner's
        // own explicit sign-out (durableClearOwner).
        var m = /^vx_dcache_v1:([^:]+):/.exec(k);
        if (m && ownerEverNonEmpty(m[1])) return;
        localStorage.removeItem(k);
      });
    } catch (e) {}
  }
  // v1.139.0: post-load sweep. Called when `owner` completes a
  // successful NON-EMPTY items load (an adoption in loadDurable, a
  // first load, or an on-device write): every OTHER owner's durable
  // entries are removed, protected or not. This is the 1.134.0
  // owner-change hygiene, deferred to the moment the diagnosis
  // allows it — a genuine second user with a real collection
  // supersedes the previous owner's cache; an identity hiccup
  // (empty walks only) never reaches this call.
  function durableSweepLoaded(owner) {
    try {
      var drop = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf(DURABLE_PREFIX) === 0
          && k.indexOf(DURABLE_PREFIX + owner + ":") !== 0) drop.push(k);
      }
      drop.forEach(function (k) { localStorage.removeItem(k); });
    } catch (e) {}
  }
  // ---- v1.139.0: remembered owners + load-outcome events -----------------
  // OWNERS registry: which collector codes have ever resolved on
  // this device, and whether any of them ever held a non-empty
  // collection here. Written on identity resolution (resolved) and
  // whenever a non-empty items set is adopted / written (nonEmpty).
  var OWNERS_KEY = "vx_dcache_owners_v1";
  function ownersEverGet() {
    try {
      var v = JSON.parse(localStorage.getItem(OWNERS_KEY) || "{}");
      return v && typeof v === "object" ? v : {};
    } catch (e) { return {}; }
  }
  function ownerEverMark(code, nonEmpty) {
    if (!code) return;
    try {
      var all = ownersEverGet();
      var ent = all[code] || {};
      if (!ent.first) ent.first = Date.now();
      if (nonEmpty) ent.nonEmpty = 1;
      all[code] = ent;
      localStorage.setItem(OWNERS_KEY, JSON.stringify(all));
    } catch (e) { /* best-effort, like all durable state */ }
  }
  function ownerEverNonEmpty(code) {
    var ent = ownersEverGet()[code];
    return !!(ent && ent.nonEmpty);
  }
  function ownerEverResolved(code) { return !!ownersEverGet()[code]; }
  // EVENTS ring: the last 20 load outcomes per owner+loader, in the
  // durable store (vx_dcache_v1:<owner>:<name>:events), each
  // { t, mode, outcome, rows?, durable?, kind?, sig? }. Written on
  // every adoption, candidate, rejection and error in loadDurable,
  // so the next empty-collection report can be diagnosed from data.
  function durableEventsKey(owner, name) { return durableKey(owner, name) + ":events"; }
  function durableEventsGet(owner, name) {
    try {
      var raw = localStorage.getItem(durableEventsKey(owner, name));
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }
  function durableEvent(owner, name, ev) {
    if (!owner) return;
    try {
      var arr = durableEventsGet(owner, name);
      ev.t = Date.now();
      arr.push(ev);
      if (arr.length > 20) arr = arr.slice(arr.length - 20);
      localStorage.setItem(durableEventsKey(owner, name), JSON.stringify(arr));
    } catch (e) { /* best-effort */ }
  }
  // Row-kind tallies, for the whole-kind disappearance check.
  function kindCounts(rows) {
    var m = {};
    (rows || []).forEach(function (r) { m[r.kind] = (m[r.kind] || 0) + 1; });
    return m;
  }
  // The kind that `fresh` dropped to zero while `base` has it, or
  // null. Whole-kind loss in a single walk is a load-failure
  // signature (a truncated or wrongly-filtered read), never a
  // removal pattern — real removals are partial and per-item.
  function dropsWholeKind(fresh, base) {
    var f = kindCounts(fresh), b = kindCounts(base);
    for (var k in b) { if (b[k] > 0 && !f[k]) return k; }
    return null;
  }
  // v1.137.0: shrink candidates for the items guard in loadDurable.
  // A smaller refresh is believed only when a LATER refresh returns
  // the identical set; the candidate is the set's signature (row
  // count + a hash of its sorted item_keys), persisted per owner so
  // it survives the app being closed between the two walks.
  function rowsSignature(rows) {
    var keys = rows.map(function (r) { return r.item_key; }).sort();
    var h = 5381;
    var s = keys.join("\n");
    for (var i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return rows.length + ":" + h.toString(36);
  }
  function durableShrinkKey(owner, name) { return durableKey(owner, name) + ":shrink"; }
  function durableShrinkGet(owner, name) {
    try { return localStorage.getItem(durableShrinkKey(owner, name)); } catch (e) { return null; }
  }
  function durableShrinkSet(owner, name, sig) {
    try { localStorage.setItem(durableShrinkKey(owner, name), sig); } catch (e) {}
  }
  function durableShrinkClear(owner, name) {
    try { localStorage.removeItem(durableShrinkKey(owner, name)); } catch (e) {}
  }
  // Union of two price-row sets by item_key; rows from `fresh` win.
  // Sorted by item_key, matching the prices loader's own order.
  function unionPriceRows(base, fresh) {
    var byKey = {}, out = [];
    (base || []).forEach(function (r) { byKey[r.item_key] = r; });
    (fresh || []).forEach(function (r) { byKey[r.item_key] = r; });
    Object.keys(byKey).sort().forEach(function (k) { out.push(byKey[k]); });
    return out;
  }
  var durableRefreshing = {};
  function loadDurable(name, fetchFn) {
    if (cache[name]) return cache[name];
    var owner = OWNER;
    var stale = owner ? durableGet(owner, name) : null;
    if (stale) {
      // v1.139.0: serving a non-empty durable items set is itself
      // proof this owner has held a non-empty collection on this
      // device — remember it (protects the durable in the sweep).
      if (name === "items" && stale.length) ownerEverMark(owner, true);
      cache[name] = Promise.resolve(stale);
      if (!durableRefreshing[name]) {
        durableRefreshing[name] = true;
        // v1.137.0: a refresh that will be ADOPTED also clears the
        // loader's cached promise on rejection — same rule as
        // load() below: a rejected load must never poison the
        // session. (Today this only matters on the no-durable path;
        // the stale path's refresh promise is never cached.)
        var adopt = function (rows) {
          durableSet(owner, name, rows);
          if (name === "items" && rows.length) {
            ownerEverMark(owner, true);
            durableSweepLoaded(owner); // a real load supersedes other owners' caches
          }
          cache[name] = Promise.resolve(rows);
          resultCache = {}; // next handler call recomputes from fresh rows
        };
        fetchFn().then(function (rows) {
          // v1.136.0 CACHE GUARD (prices only): a background refresh
          // merges OVER the persisted rows instead of replacing
          // them, so a short load can never poison the durable
          // cache by dropping rows — the persisted prices set only
          // ever gains or updates rows, it never loses them to a
          // truncated refresh. (The paginator's completeness check
          // already rejects most short loads; this is the second
          // wall, for a load that is short in a way its own count
          // cannot reveal.) Price VALUES still update normally —
          // fresh rows win per item_key.
          if (name === "prices") {
            var merged = unionPriceRows(stale, rows);
            durableEvent(owner, name, { mode: "refresh", outcome: "adopt", rows: merged.length });
            adopt(merged);
            return;
          }
          // v1.139.0 GUARD 1 — EMPTY IS NEVER ADOPTABLE. 1.137.0's
          // two-agreeing-walks rule (below) has one fatal shape: an
          // empty result trivially agrees with itself, so two
          // count-consistent empty walks "confirmed" each other and
          // the guard adopted and persisted the empty set (Nov 30,
          // 2026: total down exactly the Lego value, every set's
          // progression at zero, server data intact). An empty
          // refresh against a non-empty durable set is a FAILED
          // LOAD: the durable rows keep serving, no shrink
          // candidate is recorded, nothing is persisted — and any
          // candidate left over from an earlier partial shrink is
          // cleared, since it was measured against a walk sequence
          // that has now proven unreliable.
          if (!rows.length && stale.length) {
            durableShrinkClear(owner, name);
            durableEvent(owner, name, { mode: "refresh", outcome: "reject-empty", rows: 0, durable: stale.length });
            return;
          }
          // v1.139.0 GUARD 2 — WHOLE-KIND DISAPPEARANCE IS A LOAD
          // FAILURE, never a removal. A smaller refresh that drops
          // a whole kind (card/game/comic/sealed) to zero while the
          // durable set has that kind is rejected outright: real
          // removals are partial and per-item, and a walk that lost
          // an entire kind is a truncated or wrongly-filtered read
          // (e.g. the walk ran under the wrong owner filter).
          var lostKind = dropsWholeKind(rows, stale);
          if (lostKind && rows.length < stale.length) {
            durableShrinkClear(owner, name);
            durableEvent(owner, name, { mode: "refresh", outcome: "reject-kind-loss", kind: lostKind, rows: rows.length, durable: stale.length });
            return;
          }
          // v1.137.0 ITEMS GUARD — the two-agreeing-walks rule.
          // 1.136.0 left the items loader unguarded: a refresh that
          // came back count-consistently SMALLER (its own count
          // header matching the smaller set, so the paginator's
          // completeness check cannot see anything wrong) replaced
          // the durable items wholesale — and since getFinance
          // computes the game values from the items rows themselves,
          // the wiped tail rows (the Lego sets) counted $0 and the
          // Home total dropped by exactly their value. A smaller
          // items set is now adopted ONLY when two full walks in
          // SEPARATE refresh cycles agree on it exactly (same size
          // AND same item_key set): the first smaller walk is
          // recorded as a shrink candidate and the durable rows
          // keep serving; a later refresh that returns the identical
          // smaller set confirms it and adopts it. Real removals (a
          // card deleted on another device) persist across opens
          // and are adopted on the confirming refresh; a one-off
          // short read never is. Same-size-or-larger refreshes
          // adopt immediately and clear any candidate. A plain
          // union-by-key was rejected for items: it would resurrect
          // cards legitimately removed elsewhere. Explicit on-device
          // writes are unaffected — refreshAfterItemWrite
          // re-persists the mutated set directly and stays
          // authoritative (and clears the candidate: the durable
          // baseline it writes is the new truth).
          if (rows.length >= stale.length) {
            durableShrinkClear(owner, name);
            durableEvent(owner, name, { mode: "refresh", outcome: "adopt", rows: rows.length });
            adopt(rows);
            return;
          }
          var sig = rowsSignature(rows);
          if (durableShrinkGet(owner, name) === sig) {
            durableShrinkClear(owner, name);
            durableEvent(owner, name, { mode: "refresh", outcome: "adopt-shrink-confirmed", rows: rows.length, sig: sig });
            adopt(rows);
          } else {
            durableShrinkSet(owner, name, sig);
            durableEvent(owner, name, { mode: "refresh", outcome: "shrink-candidate", rows: rows.length, durable: stale.length, sig: sig });
          }
        }, function () {
          durableEvent(owner, name, { mode: "refresh", outcome: "error", durable: stale.length });
          /* keep serving the stale rows this session */
        })
          .then(function () { durableRefreshing[name] = false; });
      }
      return cache[name];
    }
    // ---- First load (no durable rows to serve) --------------------
    // v1.139.0 GUARD 3: this path used to adopt whatever the first
    // walk returned — including an empty set, in a single walk, with
    // no guard at all (the diagnosis's E2). It is now guarded the
    // same way WHENEVER this owner has prior traces on the device
    // (a shrink candidate, a load-event history, or a remembered
    // non-empty collection): an empty first load retries once after
    // a delay, and if it is still empty the empty set is served for
    // this session only and NEVER persisted — the next open tries
    // the network again instead of cementing the wipe. With NO
    // traces (a true fresh install, or a genuinely new collector)
    // an empty first load is legitimate and behaves as before.
    var hasTrace = !!(owner && (durableShrinkGet(owner, name)
      || durableEventsGet(owner, name).length
      || (name === "items" && ownerEverNonEmpty(owner))));
    var persistFirst = function (rows, viaRetry) {
      durableSet(owner, name, rows);
      if (name === "items" && rows.length) {
        ownerEverMark(owner, true);
        durableSweepLoaded(owner); // a real load supersedes other owners' caches
      }
      durableEvent(owner, name, { mode: "first", outcome: viaRetry ? "adopt-after-retry" : "adopt", rows: rows.length });
      return rows;
    };
    var firstEmpty = function () {
      durableEvent(owner, name, { mode: "first", outcome: "empty-retry", rows: 0 });
      return new Promise(function (res) { setTimeout(res, 400); }).then(function () {
        return fetchFn().then(function (rows) {
          if (!rows.length) {
            durableEvent(owner, name, { mode: "first", outcome: "empty-kept-out", rows: 0 });
            return rows; // served this session, never persisted
          }
          return persistFirst(rows, true);
        });
      });
    };
    // v1.137.0: one automatic retry (short delay) before a first-load
    // failure surfaces, and NEVER cache the rejection — the 1.136.0
    // session-poisoning fix. A transient truncation becomes a
    // retryable error; when the server recovers, the next call loads
    // fresh instead of re-throwing a cached rejection all session.
    var p = fetchFn().then(function (rows) {
      if (owner && name === "items" && !rows.length && hasTrace) return firstEmpty();
      if (owner) return persistFirst(rows, false);
      return rows;
    }, function () {
      return new Promise(function (res) { setTimeout(res, 400); }).then(function () {
        return fetchFn().then(function (rows) {
          if (owner && name === "items" && !rows.length && hasTrace) {
            durableEvent(owner, name, { mode: "first", outcome: "empty-kept-out", rows: 0 });
            return rows;
          }
          if (owner) return persistFirst(rows, true);
          return rows;
        });
      });
    });
    p.then(null, function () { if (cache[name] === p) cache[name] = null; });
    cache[name] = p;
    return p;
  }
  function items() { return loadDurable("items", function () { return sbAll("collection_items?owner_collector_id=eq." + OWNER + "&kind=in.(card,sealed,comic,game)&select=item_key,display_name,qty,kind,meta,unit_paid,created_at&order=item_key.asc,id.asc"); }); }
  function prices() { return loadDurable("prices", function () { return sbVXAll("vx_item_prices?select=item_key,kind,display_name,unit_value,jpy_value,source_label,tcgplayer_id&order=item_key.asc"); }); }
  function profile() { return load("profile", function () { return sb("profiles?collector_id=eq." + OWNER).then(function (r) { return r[0]; }); }); }
  function allProfiles() { return load("profiles", function () { return sb("profiles?select=collector_id,username,trust_score,created_at,auth_user_id,prefs&order=created_at"); }); }
  function catalog() {
    return load("catalog", function () {
      var url = (typeof location !== "undefined" ? "./vaultx-catalog.json" : "vaultx-catalog.json");
      return fetch(url).then(function (r) { return r.json(); });
    });
  }

  // ---- Play asset-pack artwork (v1.130.10) --------------------------------
  // vaultx-artmap.json is generated at build time from the artwork
  // bundle manifest (artwork-pack/manifest.json): every item that has
  // a bundled file, keyed the way the handlers need it. The files
  // ship in the Play install-time asset packs under
  // assets/public/vxart/<file>, so "./vxart/..." resolves through the
  // same local server as the app bundle. Anything NOT in the map was
  // not bundled (most Funko photos, dead-source items) and keeps the
  // old behavior: the client's remote/streaming URL where it has one,
  // the placeholder where it doesn't.
  function artmap() {
    return load("artmap", function () {
      var url = (typeof location !== "undefined" ? "./vaultx-artmap.json" : "vaultx-artmap.json");
      return fetch(url).then(function (r) { return r.json(); })
        .catch(function () { return { lorcana: {}, games: {}, blobs: {} }; });
    });
  }
  function artUrl(file) { return file ? "./vxart/" + file : null; }
  // The stored same-origin copy of a game card's photo (what the live
  // server's getGameImageProxy saved) is keyed "game-img/<id>-<hash>".
  function gameBlobFile(am, id) {
    var prefix = "game-img/" + id + "-";
    var keys = Object.keys(am.blobs || {});
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf(prefix) === 0) return am.blobs[keys[i]];
    }
    return null;
  }
  function gameArtFile(am, id) {
    return (am.games && am.games[String(id)]) || gameBlobFile(am, id);
  }
  function priceMap() {
    return prices().then(function (rows) {
      // v1.136.0 FALLBACK: the map is built over the last-known
      // persisted prices, with the freshly loaded rows on top. An
      // owned item whose price row is missing from the fresh load
      // (the Lego tail rows in the resume bug) keeps its last-known
      // value instead of silently counting as $0 in every total
      // built from this map (getFinance, getGameOwnedItems, ...).
      var base = OWNER ? durableGet(OWNER, "prices") : null;
      var merged = base ? unionPriceRows(base, rows) : rows;
      var m = {}; merged.forEach(function (p) { m[p.item_key] = p; }); return m;
    });
  }
  function round2(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }

  // uid of a catalog entry / ownership row: item_key = "card:<uid>:<finish>"
  function uidOf(itemKey) {
    var s = itemKey.slice(5); // strip "card:"
    return s.slice(0, s.lastIndexOf(":"));
  }
  function groupOfEntry(e) {
    if (e.grp === "set") return "set:" + e.uid.split(":")[0];
    if (e.grp === "promo") return "promo:" + e.family;
    if (e.grp === "puzzle") return "puzzle:" + e.uid.split(":")[1];
    if (e.grp === "quest") return "quest:" + e.uid.split(":")[0];
    return e.grp;
  }

  // ---- Shared lookups for the v1.130.2 client-contract handlers -------------
  // The bundled catalog IS the server's cards table in id order (verified:
  // deck cardIds 3271/2021/3072 == catalog index+1 for their uids), so a
  // server cardId resolves to catalog[cardId-1] and back.
  function catalogMaps() {
    return load("catalogmaps", function () {
      return catalog().then(function (entries) {
        var byUid = {}, byId = {}, posInGroup = {}, groupCount = {};
        entries.forEach(function (e, i) {
          var rec = { e: e, id: i + 1 };
          byUid[e.uid] = rec; byId[i + 1] = rec;
          var g = groupOfEntry(e);
          groupCount[g] = groupCount[g] || 0;
          posInGroup[e.uid] = groupCount[g]++;
        });
        return { entries: entries, byUid: byUid, byId: byId, posInGroup: posInGroup };
      });
    });
  }
  function groupInfo(groupKey) {
    for (var i = 0; i < BINDER_GROUPS.length; i++) {
      if (BINDER_GROUPS[i].key === groupKey) return { name: BINDER_GROUPS[i].name, label: BINDER_GROUPS[i].label };
    }
    return { name: groupKey, label: "" };
  }
  // Ownership aggregated per catalog uid: pocket finishes, joined-scene
  // finishes (kept separate, exactly like the server), rarity, paid/unit.
  function ownership() {
    return load("ownership", function () {
      return items().then(function (rows) {
        var byUid = {};
        rows.forEach(function (r) {
          if (r.kind !== "card") return;
          var uid = r.meta && r.meta.uid ? r.meta.uid : uidOf(r.item_key);
          var o = byUid[uid] = byUid[uid] || { finishes: {}, sceneFinishes: {}, paid: {}, rarity: null, qty: 0 };
          if (r.meta && r.meta.rarity && !o.rarity) o.rarity = r.meta.rarity;
          if (r.item_key.indexOf("__scene__") >= 0) {
            var sfin = (r.meta && r.meta.finish) || r.item_key.split("__scene__")[1] || "Regular";
            o.sceneFinishes[sfin] = (o.sceneFinishes[sfin] || 0) + r.qty;
          } else {
            var fin = (r.meta && r.meta.finish) || r.item_key.slice(5 + uid.length + 1);
            o.finishes[fin] = (o.finishes[fin] || 0) + r.qty;
            if (o.paid[fin] == null && r.unit_paid != null) o.paid[fin] = r.unit_paid;
            o.qty += r.qty;
          }
        });
        return byUid;
      });
    });
  }
  // Every finish a printing is known to exist in, from price rows ∪ ownership.
  // Values are the vx_item_prices row for that finish, or null when the finish
  // is only known from ownership.
  function finishesByUid() {
    return load("finishesbyuid", function () {
      return Promise.all([prices(), ownership()]).then(function (res) {
        var m = {};
        res[0].forEach(function (p) {
          if (p.item_key.indexOf("card:") !== 0 || p.item_key.indexOf("__scene__") >= 0) return;
          var uid = uidOf(p.item_key);
          var fin = p.item_key.slice(5 + uid.length + 1);
          (m[uid] = m[uid] || {})[fin] = p;
        });
        Object.keys(res[1]).forEach(function (uid) {
          Object.keys(res[1][uid].finishes).forEach(function (fin) {
            var mm = m[uid] = m[uid] || {};
            if (!(fin in mm)) mm[fin] = null;
          });
        });
        return m;
      });
    });
  }
  function foilOnlyFinish(finMap) {
    var keys = Object.keys(finMap || {});
    return keys.length === 1 ? keys[0] : null;
  }
  function suggestedFinish(finMap) {
    if (finMap && finMap.Regular) return "Regular";
    var only = foilOnlyFinish(finMap);
    return only || "Regular";
  }
  function printingValue(finMap) {
    if (!finMap) return null;
    var order = ["Regular", "Cold Foil", "Epic Foil", "Enchanted"];
    for (var i = 0; i < order.length; i++) {
      var p = finMap[order[i]];
      if (p && p.unit_value != null) return Number(p.unit_value);
    }
    var keys = Object.keys(finMap);
    for (var j = 0; j < keys.length; j++) {
      var q = finMap[keys[j]];
      if (q && q.unit_value != null) return Number(q.unit_value);
    }
    return null;
  }
  // ---- v1.135.0: binder pockets (Cold Foil pocket fix) ------------------
  // Mirrors the live server's pocket rules (server/src/actions.ts
  // pocketsOf / singleFinishOf / foldFinishesToColdFoil) against the
  // data layer: a printing's finishes come from the owner's
  // collection_items rows, and its single-finish nature from the
  // catalog facts baked in below.
  var FOIL_FINISHES = ["Cold Foil", "Epic Foil", "Enchanted", "Enchanted Foil", "Promo Foil", "Promo Cold Foil", "Foil"];
  function isFoilFinish(finish) { return FOIL_FINISHES.indexOf(finish) >= 0; }
  // Pocket labels that ARE finish keys (used by adjustPocketCount to
  // name the finish of an unowned single pocket, whose finishes
  // record is still empty).
  var POCKET_FINISH_LABELS = { Regular: 1, Promo: 1 };
  FOIL_FINISHES.forEach(function (f) { POCKET_FINISH_LABELS[f] = 1; });
  // Illumineer's Quest foil reprints (Anthony, Nov 9, 2026 — a card
  // must never be represented in a finish that does not exist): each
  // Quest box reprints a few companion-set cards ONLY as Cold Foil.
  // The full-catalog audit of Nov 9, 2026 found exactly these
  // thirteen. Keyed by catalog uid, the stable printing key.
  var FOIL_ONLY_QUEST_REPRINT_UIDS = {
    "3:945": 1, "4:946": 1, "4:948": 1, "4:949": 1, "5:1179": 1,
    "7:1931": 1, "7:1932": 1, "8:1933": 1, "8:1934": 1,
    "11:3570": 1, "12:3571": 1, "13:3572": 1, "13:3573": 1
  };
  // Chase rarities by catalog uid, extracted from the server
  // catalog (server/src/data/catalog.ts) at build time: every
  // printing whose rarity is Epic, Enchanted, or Iconic — each
  // exists in exactly that one finish. Verified Nov 23, 2026:
  // every set-group printing numbered past its set's base range is
  // one of these or a Quest reprint above — no exceptions.
  var CHASE_RARITY = {
    "1:205": "Enchanted", "1:206": "Enchanted", "1:207": "Enchanted", "1:208": "Enchanted", "1:209": "Enchanted", "1:210": "Enchanted", "1:211": "Enchanted", "1:212": "Enchanted", "1:213": "Enchanted", "1:214": "Enchanted", "1:215": "Enchanted", "1:216": "Enchanted",
    "2:421": "Enchanted", "2:422": "Enchanted", "2:423": "Enchanted", "2:424": "Enchanted", "2:425": "Enchanted", "2:426": "Enchanted", "2:427": "Enchanted", "2:428": "Enchanted", "2:429": "Enchanted", "2:430": "Enchanted", "2:431": "Enchanted", "2:432": "Enchanted",
    "3:641": "Enchanted", "3:642": "Enchanted", "3:643": "Enchanted", "3:644": "Enchanted", "3:645": "Enchanted", "3:646": "Enchanted", "3:647": "Enchanted", "3:648": "Enchanted", "3:649": "Enchanted", "3:650": "Enchanted", "3:651": "Enchanted", "3:652": "Enchanted", "3:653": "Enchanted", "3:654": "Enchanted", "3:655": "Enchanted", "3:656": "Enchanted", "3:657": "Enchanted", "3:658": "Enchanted",
    "4:896": "Enchanted", "4:897": "Enchanted", "4:898": "Enchanted", "4:899": "Enchanted", "4:900": "Enchanted", "4:901": "Enchanted", "4:902": "Enchanted", "4:903": "Enchanted", "4:904": "Enchanted", "4:905": "Enchanted", "4:906": "Enchanted", "4:907": "Enchanted", "4:908": "Enchanted", "4:909": "Enchanted", "4:910": "Enchanted", "4:911": "Enchanted", "4:912": "Enchanted", "4:913": "Enchanted",
    "5:1161": "Enchanted", "5:1162": "Enchanted", "5:1163": "Enchanted", "5:1164": "Enchanted", "5:1165": "Enchanted", "5:1166": "Enchanted", "5:1167": "Enchanted", "5:1168": "Enchanted", "5:1169": "Enchanted", "5:1170": "Enchanted", "5:1171": "Enchanted", "5:1172": "Enchanted", "5:1173": "Enchanted", "5:1174": "Enchanted", "5:1175": "Enchanted", "5:1176": "Enchanted", "5:1177": "Enchanted", "5:1178": "Enchanted",
    "6:1404": "Enchanted", "6:1405": "Enchanted", "6:1406": "Enchanted", "6:1407": "Enchanted", "6:1408": "Enchanted", "6:1409": "Enchanted", "6:1410": "Enchanted", "6:1411": "Enchanted", "6:1412": "Enchanted", "6:1413": "Enchanted", "6:1414": "Enchanted", "6:1415": "Enchanted", "6:1416": "Enchanted", "6:1417": "Enchanted", "6:1418": "Enchanted", "6:1419": "Enchanted", "6:1420": "Enchanted", "6:1421": "Enchanted",
    "7:1638": "Enchanted", "7:1639": "Enchanted", "7:1640": "Enchanted", "7:1641": "Enchanted", "7:1642": "Enchanted", "7:1643": "Enchanted", "7:1644": "Enchanted", "7:1645": "Enchanted", "7:1646": "Enchanted", "7:1647": "Enchanted", "7:1648": "Enchanted", "7:1649": "Enchanted", "7:1650": "Enchanted", "7:1651": "Enchanted", "7:1652": "Enchanted", "7:1653": "Enchanted", "7:1654": "Enchanted", "7:1655": "Enchanted",
    "8:1869": "Enchanted", "8:1870": "Enchanted", "8:1871": "Enchanted", "8:1872": "Enchanted", "8:1873": "Enchanted", "8:1874": "Enchanted", "8:1875": "Enchanted", "8:1876": "Enchanted", "8:1877": "Enchanted", "8:1878": "Enchanted", "8:1879": "Enchanted", "8:1880": "Enchanted", "8:1881": "Enchanted", "8:1882": "Enchanted", "8:1883": "Enchanted", "8:1884": "Enchanted", "8:1885": "Enchanted", "8:1886": "Enchanted",
    "9:2141": "Enchanted", "9:2142": "Enchanted", "9:2143": "Enchanted", "9:2144": "Enchanted", "9:2145": "Enchanted", "9:2146": "Enchanted", "9:2147": "Enchanted", "9:2148": "Enchanted", "9:2149": "Enchanted", "9:2150": "Enchanted", "9:2151": "Enchanted", "9:2152": "Enchanted", "9:2153": "Enchanted", "9:2154": "Enchanted", "9:2155": "Enchanted", "9:2156": "Enchanted", "9:2157": "Enchanted", "9:2158": "Enchanted", "9:2159": "Epic", "9:2160": "Epic", "9:2161": "Epic", "9:2162": "Epic", "9:2163": "Epic", "9:2164": "Epic", "9:2165": "Epic", "9:2166": "Epic", "9:2167": "Epic", "9:2168": "Epic", "9:2169": "Epic", "9:2170": "Epic", "9:2171": "Epic", "9:2172": "Epic", "9:2173": "Epic", "9:2174": "Epic", "9:2175": "Epic", "9:2176": "Epic", "9:2177": "Iconic", "9:2178": "Iconic",
    "10:2394": "Epic", "10:2395": "Epic", "10:2396": "Epic", "10:2397": "Epic", "10:2398": "Epic", "10:2399": "Epic", "10:2400": "Epic", "10:2401": "Epic", "10:2402": "Epic", "10:2403": "Epic", "10:2404": "Epic", "10:2405": "Epic", "10:2406": "Epic", "10:2407": "Epic", "10:2408": "Epic", "10:2409": "Epic", "10:2410": "Epic", "10:2411": "Epic", "10:2412": "Enchanted", "10:2413": "Enchanted", "10:2414": "Enchanted", "10:2415": "Enchanted", "10:2416": "Enchanted", "10:2417": "Enchanted", "10:2418": "Enchanted", "10:2419": "Enchanted", "10:2420": "Enchanted", "10:2421": "Enchanted", "10:2422": "Enchanted", "10:2423": "Enchanted", "10:2424": "Enchanted", "10:2425": "Enchanted", "10:2426": "Enchanted", "10:2427": "Enchanted", "10:2428": "Enchanted", "10:2429": "Enchanted", "10:2430": "Iconic", "10:2431": "Iconic",
    "11:2668": "Epic", "11:2669": "Epic", "11:2670": "Epic", "11:2671": "Epic", "11:2672": "Epic", "11:2673": "Epic", "11:2674": "Epic", "11:2675": "Epic", "11:2676": "Epic", "11:2677": "Epic", "11:2678": "Epic", "11:2679": "Epic", "11:2680": "Epic", "11:2681": "Epic", "11:2682": "Epic", "11:2683": "Epic", "11:2684": "Epic", "11:2685": "Epic", "11:2686": "Enchanted", "11:2687": "Enchanted", "11:2688": "Enchanted", "11:2689": "Enchanted", "11:2690": "Enchanted", "11:2691": "Enchanted", "11:2692": "Enchanted", "11:2693": "Enchanted", "11:2694": "Enchanted", "11:2695": "Enchanted", "11:2696": "Enchanted", "11:2697": "Enchanted", "11:2698": "Enchanted", "11:2699": "Enchanted", "11:2700": "Enchanted", "11:2701": "Enchanted", "11:2702": "Enchanted", "11:2703": "Enchanted", "11:2704": "Iconic", "11:2705": "Iconic",
    "12:2920": "Epic", "12:2921": "Epic", "12:2922": "Epic", "12:2923": "Epic", "12:2924": "Epic", "12:2925": "Epic", "12:2926": "Epic", "12:2927": "Epic", "12:2928": "Epic", "12:2929": "Epic", "12:2930": "Epic", "12:2931": "Epic", "12:2932": "Epic", "12:2933": "Epic", "12:2934": "Epic", "12:2935": "Epic", "12:2936": "Epic", "12:2937": "Epic", "12:2938": "Enchanted", "12:2939": "Enchanted", "12:2940": "Enchanted", "12:2941": "Enchanted", "12:2942": "Enchanted", "12:2943": "Enchanted", "12:2944": "Enchanted", "12:2945": "Enchanted", "12:2946": "Enchanted", "12:2947": "Enchanted", "12:2948": "Enchanted", "12:2949": "Enchanted", "12:2950": "Enchanted", "12:2951": "Enchanted", "12:2952": "Enchanted", "12:2953": "Enchanted", "12:2954": "Enchanted", "12:2955": "Enchanted", "12:2956": "Iconic", "12:2957": "Iconic",
    "13:3179": "Epic", "13:3180": "Epic", "13:3181": "Epic", "13:3182": "Epic", "13:3183": "Epic", "13:3184": "Epic", "13:3185": "Epic", "13:3186": "Epic", "13:3187": "Epic", "13:3188": "Epic", "13:3189": "Epic", "13:3190": "Epic", "13:3191": "Epic", "13:3192": "Epic", "13:3193": "Epic", "13:3194": "Epic", "13:3195": "Epic", "13:3196": "Epic", "13:3197": "Enchanted", "13:3198": "Enchanted", "13:3199": "Enchanted", "13:3200": "Enchanted", "13:3201": "Enchanted", "13:3202": "Enchanted", "13:3203": "Enchanted", "13:3204": "Enchanted", "13:3205": "Enchanted", "13:3206": "Enchanted", "13:3207": "Enchanted", "13:3208": "Enchanted", "13:3209": "Enchanted", "13:3210": "Enchanted", "13:3211": "Enchanted", "13:3212": "Enchanted", "13:3213": "Enchanted", "13:3214": "Enchanted", "13:3215": "Iconic", "13:3216": "Iconic",
    "14:3470": "Epic", "14:3471": "Epic", "14:3472": "Epic", "14:3473": "Epic", "14:3474": "Epic", "14:3475": "Epic", "14:3476": "Epic", "14:3477": "Epic", "14:3478": "Epic", "14:3479": "Epic", "14:3480": "Epic", "14:3481": "Epic", "14:3482": "Epic", "14:3483": "Epic", "14:3484": "Epic", "14:3485": "Epic", "14:3486": "Epic", "14:3487": "Epic", "14:3488": "Enchanted", "14:3489": "Enchanted", "14:3490": "Enchanted", "14:3491": "Enchanted", "14:3492": "Enchanted", "14:3493": "Enchanted", "14:3494": "Enchanted", "14:3495": "Enchanted", "14:3496": "Enchanted", "14:3497": "Enchanted", "14:3498": "Enchanted", "14:3499": "Enchanted", "14:3500": "Enchanted", "14:3501": "Enchanted", "14:3502": "Enchanted", "14:3503": "Enchanted", "14:3504": "Enchanted", "14:3505": "Enchanted", "14:3506": "Iconic", "14:3507": "Iconic"
  };
  // The ONE finish a printing exists in, when it exists in exactly
  // one: the chase rarities by uid, the Quest foil reprints by uid.
  // Null for ordinary two-finish printings.
  function singleFinishOf(e) {
    var r = CHASE_RARITY[e.uid];
    if (r === "Epic") return "Epic Foil";
    if (r === "Enchanted") return "Enchanted";
    if (r === "Iconic") return "Iconic";
    if (FOIL_ONLY_QUEST_REPRINT_UIDS[e.uid]) return "Cold Foil";
    return null;
  }
  // An ordinary base-set card: numbered inside its set's base range
  // (the printed denominator). Lettered variants ("4a/204", the
  // Dalmatian Puppy arts) are base cards too. Chase printings sit
  // past the range.
  function isBaseSetCard(e) {
    if (e.grp !== "set") return false;
    var m = /^(\d+)[a-z]?\/(\d+)$/.exec(e.printed || "");
    if (!m) return false;
    return Number(m[1]) <= Number(m[2]);
  }
  // Folds a foil-only quest reprint's finish counts into its one
  // real finish: any non-foil finish key (a "Regular" an export or
  // an earlier pocket write recorded) moves into "Cold Foil".
  // Quantities are preserved exactly.
  function foldFinishesToColdFoil(finishes) {
    var out = {}, folded = 0;
    Object.keys(finishes || {}).forEach(function (finish) {
      var qty = finishes[finish];
      if (!isFoilFinish(finish) && finish !== "Iconic") folded += qty;
      else out[finish] = (out[finish] || 0) + qty;
    });
    if (folded > 0) out["Cold Foil"] = (out["Cold Foil"] || 0) + folded;
    return out;
  }
  // Splits one printing into binder pockets the way Anthony's
  // physical binders work: regular pocket first, foil pocket right
  // next to it, each owned/ghosted independently. Foil-only
  // printings and printings owned in one version family only keep
  // a single pocket. `finishes` / `sceneFinishes` are the owner's
  // tallies for this uid (pocket finishes, joined-scene finishes).
  function pocketsOfBridge(e, finishes, sceneFinishes) {
    finishes = FOIL_ONLY_QUEST_REPRINT_UIDS[e.uid]
      ? foldFinishesToColdFoil(finishes || {}) : (finishes || {});
    sceneFinishes = sceneFinishes || {};
    var sceneRegQty = 0, sceneFoilQty = 0;
    Object.keys(sceneFinishes).forEach(function (finish) {
      if (isFoilFinish(finish) || finish === "Iconic") sceneFoilQty += sceneFinishes[finish];
      else sceneRegQty += sceneFinishes[finish];
    });
    var sceneTotal = sceneRegQty + sceneFoilQty;
    var totalQty = Object.keys(finishes).reduce(function (a, k) { return a + finishes[k]; }, 0);
    // Puzzle / lore insert cards: a single pocket each — one-per-
    // pack inserts with no regular / foil split.
    if (e.grp === "puzzle") {
      return [{ kind: "single", label: Object.keys(finishes)[0] || "Regular",
        qty: totalQty, finishes: finishes, sceneQty: sceneTotal }];
    }
    var regFinishes = {}, foilFinishes = {}, regQty = 0, foilQty = 0;
    Object.keys(finishes).forEach(function (finish) {
      if (isFoilFinish(finish)) { foilFinishes[finish] = finishes[finish]; foilQty += finishes[finish]; }
      else { regFinishes[finish] = finishes[finish]; regQty += finishes[finish]; }
    });
    var foilLabel = Object.keys(foilFinishes)[0] || (e.grp === "promo" ? "Promo Foil" : "Cold Foil");
    var regLabel = Object.keys(regFinishes)[0] || "Regular";
    var singleFinish = singleFinishOf(e);
    if (singleFinish || (e.grp === "set" && !isBaseSetCard(e))) {
      // One real finish only: chase rarities, Quest foil reprints,
      // and (defensively) any set printing past its base range.
      return [{ kind: "single",
        label: Object.keys(foilFinishes)[0] || singleFinish || foilLabel,
        qty: totalQty, finishes: finishes, sceneQty: sceneTotal }];
    }
    if (isBaseSetCard(e) || (regQty > 0 && foilQty > 0)) {
      return [
        { kind: "regular", label: regLabel, qty: regQty, finishes: regFinishes, sceneQty: sceneRegQty },
        { kind: "foil", label: foilLabel, qty: foilQty, finishes: foilFinishes, sceneQty: sceneFoilQty }
      ];
    }
    return [{ kind: "single", label: foilQty > 0 ? foilLabel : regLabel,
      qty: totalQty, finishes: finishes, sceneQty: sceneTotal }];
  }
  // Authenticated write against the data layer (the same bearer
  // rule as sbVX reads): the signed-in session's JWT when the
  // lockdown is in effect, the publishable key otherwise.
  function sbVXWrite(path, method, body) {
    return vxAccess().then(function (mode) {
      var bearer = mode === "auth" && authSession ? authSession.access_token : KEY;
      var init = { method: method, headers: { apikey: KEY, Authorization: "Bearer " + bearer,
        "content-type": "application/json", Prefer: "return=representation" } };
      if (body != null) init.body = JSON.stringify(body);
      return fetch(REST + path, init).then(function (r) {
        if (!r.ok) {
          return r.text().then(function (t) {
            throw new Error("Supabase " + r.status + " on " + path + ": " + String(t).slice(0, 200));
          });
        }
        return r.json().catch(function () { return []; });
      });
    });
  }
  // After a pocket write lands on the server, keep this device's
  // view of the collection in step without a full reload: persist
  // the mutated items rows to the durable cache, drop every derived
  // loader memo and handler result, and prime the items loader
  // with the mutated rows (prices are untouched by a qty write).
  function refreshAfterItemWrite(rows) {
    var pricesP = cache.prices || null;
    durableSet(OWNER, "items", rows);
    // v1.139.0: an on-device write of a non-empty set is proof this
    // owner holds a non-empty collection on this device.
    if (rows && rows.length) {
      ownerEverMark(OWNER, true);
      durableSweepLoaded(OWNER); // a real load supersedes other owners' caches
    }
    // v1.137.0: the mutated set just written IS the durable baseline
    // — any pending shrink candidate was measured against the old
    // baseline and is meaningless now.
    durableShrinkClear(OWNER, "items");
    cache = {}; resultCache = {};
    cache.items = Promise.resolve(rows);
    if (pricesP) cache.prices = pricesP;
  }

  function documents(kind) {
    return load("docs:" + kind, function () {
      return sbVXAll("vx_documents?collector_id=eq." + OWNER + "&doc_kind=eq." + kind + "&select=doc_id,payload&order=doc_id.asc");
    }).then(function (rows) { return rows.map(function (r) { return r.payload; }); });
  }

  // ---- Inbox deletions, device-local (mail-delete fix, Nov 20, 2026) -----
  // deleteInboxItem had NO bridge handler, so the dispatcher's refusal
  // made the Inbox trash tap fail silently — the message stayed put
  // (Anthony, Play 1.130.11). The live server keeps deletions per user
  // in its own database; this build keeps them on-device in
  // localStorage (the same pattern as the Home tile prefs above), and
  // getInbox applies the server's rule: a deleted item stays out
  // until activity NEWER than the deletion lands on it, so a fresh
  // reply in the thread brings it back.
  var INBOX_DELETED_KEY = "vx_inbox_deleted";
  function readInboxDeleted() {
    try {
      var v = JSON.parse(localStorage.getItem(INBOX_DELETED_KEY) || "{}");
      return v && typeof v === "object" ? v : {};
    } catch (e) { return {}; }
  }
  function saveInboxDeleted(store) {
    try { localStorage.setItem(INBOX_DELETED_KEY, JSON.stringify(store)); } catch (e) { /* in-memory only */ }
  }
  // A deletion must not be masked by the dispatcher's result cache:
  // drop any cached getInbox result so the very next read re-filters.
  function dropInboxCache() {
    Object.keys(resultCache).forEach(function (ck) {
      if (ck.indexOf("getinbox|") === 0) delete resultCache[ck];
    });
  }

  // ---- Admin stats (Admin-load fix, Nov 20, 2026) -------------------------
  // getAdminStats / getAdminStatsSnapshot had NO bridge handlers, so
  // the dispatch refused both and the Admin dashboard could only
  // show "The numbers couldn't be loaded just now" (Anthony, Play
  // 1.130.11). The payload below mirrors the live server's
  // computation field for field, from the same sources: the
  // Supabase registry (profiles, collection_items for EVERY
  // collector, connections, trust_events) for the app-wide numbers,
  // and this device's mirrored documents (cash orders, tickets) for
  // the deal flow the server reads from its local database. A table
  // that can't be read yields the server's own honest null, never
  // an invented number. Change tracking (changedKeys/changes) is
  // the server's ack ledger, which this build doesn't keep — it
  // reports none, and ackAdminMetric is already a no-op here.
  function allItems() {
    return load("allitems", function () {
      return sbAll("collection_items?select=owner_collector_id,display_name,qty,kind&order=owner_collector_id.asc,item_key.asc");
    });
  }
  function registryTable(path) {
    // connections / trust_events: the signed-in session's bearer
    // when there is one; null (the server's "unavailable") on any
    // failure instead of failing the whole dashboard.
    return sbVX(path).catch(function () { return null; });
  }
  function buildAdminStats() {
    if (!ME.isOwner) {
      // Withheld, exactly as the live server withholds the app-wide
      // numbers from every profile but the owner's: null sections,
      // null social counts, an empty system block — plus the
      // caller's OWN numbers, which the server does return.
      return Promise.all([items(), priceMap()]).then(function (res) {
        var ownRows = res[0], pm = res[1];
        var ownCardCopies = 0, ownSealedQty = 0, ownValue = 0, ownUids = {};
        ownRows.forEach(function (r) {
          if (r.kind === "card") {
            ownCardCopies += r.qty;
            ownUids[r.meta && r.meta.uid ? r.meta.uid : uidOf(r.item_key)] = 1;
          } else if (r.kind === "sealed") {
            ownSealedQty += r.qty;
          }
          if (r.kind === "card" || r.kind === "sealed") {
            var prow = pm[r.item_key];
            if (prow && prow.unit_value != null) ownValue += Number(prow.unit_value) * r.qty;
          }
        });
        return { isOwner: false, reachable: false, users: null, activity: null,
          social: { connections: null, confirmedConnections: null, trustEvents: null, confirmedTrades: null },
          series: { usersByDay: [], tradesByDay: [], usersCumulative: [] },
          deals: null,
          system: { registrySyncedAt: null, lastPriceSnapshot: null, storedRows: 0,
            storage: { dbAllotmentMb: 500, dbUsedMb: 0, fileAllotmentMb: 1024, fileUsedMb: 0, fileMeasured: false } },
          changedKeys: [], changes: [],
          own: { cardCopies: ownCardCopies, distinctCards: Object.keys(ownUids).length,
            sealedQty: ownSealedQty, lorcanaValue: round2(ownValue) },
          computedAt: new Date().toISOString() };
      });
    }
    return Promise.all([
      allProfiles(), allItems(),
      registryTable("connections?select=collector_a,collector_b,status&limit=5000"),
      registryTable("trust_events?select=event_type,created_at&limit=5000"),
      documents("cash_order").catch(function () { return []; }),
      documents("ticket").catch(function () { return []; }),
      sbVX("vx_finance_history?collector_id=eq." + OWNER + "&select=day&order=day.desc&limit=1").catch(function () { return []; }),
      items(), priceMap(), profile()
    ]).then(function (res) {
      var profs = res[0], rows = res[1], conns = res[2], trust = res[3];
      var cashDocs = res[4], ticketDocs = res[5], finTop = res[6];
      var ownRows = res[7], pm = res[8], me = res[9];
      // App-wide activity, the server's exact rules: usage-journal
      // rows ride the same table but never count as collection
      // copies; totalRows counts every stored row.
      var itemsByOwner = {}, copiesByKind = {}, byName = {};
      var totalCopies = 0;
      rows.forEach(function (r) {
        if (r.kind === "journal") return;
        var qty = typeof r.qty === "number" ? r.qty : 0;
        totalCopies += qty;
        itemsByOwner[r.owner_collector_id] = (itemsByOwner[r.owner_collector_id] || 0) + qty;
        copiesByKind[r.kind] = (copiesByKind[r.kind] || 0) + qty;
        var e = byName[r.display_name] = byName[r.display_name] || { copies: 0, owners: {} };
        e.copies += qty; e.owners[r.owner_collector_id] = 1;
      });
      var confirmedByCollector = {};
      if (Array.isArray(conns)) {
        conns.forEach(function (r) {
          if (r.status !== "confirmed") return;
          confirmedByCollector[r.collector_a] = (confirmedByCollector[r.collector_a] || 0) + 1;
          if (r.collector_b !== r.collector_a) {
            confirmedByCollector[r.collector_b] = (confirmedByCollector[r.collector_b] || 0) + 1;
          }
        });
      }
      var roster = profs.map(function (p) {
        return { collectorId: p.collector_id, username: p.username, trustScore: p.trust_score,
          itemsOwned: itemsByOwner[p.collector_id] || 0,
          connections: Array.isArray(conns) ? (confirmedByCollector[p.collector_id] || 0) : null,
          joinedAt: p.created_at, isTest: p.collector_id === "MC-JARVIS", isYou: p.collector_id === OWNER };
      });
      var largest = null;
      roster.forEach(function (r) {
        if (largest == null || r.itemsOwned > largest.items) largest = { username: r.username, items: r.itemsOwned };
      });
      var weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
      var users = {
        total: profs.length,
        newThisWeek: profs.filter(function (p) {
          var t = Date.parse(p.created_at);
          return isFinite(t) && t >= weekAgo;
        }).length,
        avgTrustScore: profs.length > 0
          ? Math.round((profs.reduce(function (a, p) { return a + (p.trust_score || 0); }, 0) / profs.length) * 10) / 10
          : 0,
        collectorsWithItems: roster.filter(function (r) { return r.itemsOwned > 0; }).length,
        roster: roster
      };
      var activity = {
        totalCopies: totalCopies,
        totalRows: rows.length,
        byKind: Object.keys(copiesByKind).map(function (k) { return { kind: k, copies: copiesByKind[k] }; })
          .sort(function (a, b) { return b.copies - a.copies; }),
        cardsLogged: copiesByKind.card || 0,
        avgPerCollector: profs.length > 0 ? Math.round((totalCopies / profs.length) * 10) / 10 : 0,
        largest: largest,
        mostOwned: Object.keys(byName).map(function (name) {
          return { name: name, copies: byName[name].copies, owners: Object.keys(byName[name].owners).length };
        }).sort(function (a, b) { return b.copies - a.copies; }).slice(0, 10)
      };
      var social = {
        connections: Array.isArray(conns) ? conns.length : null,
        confirmedConnections: Array.isArray(conns)
          ? conns.filter(function (r) { return r.status === "confirmed"; }).length : null,
        trustEvents: Array.isArray(trust) ? trust.length : null,
        confirmedTrades: Array.isArray(trust)
          ? trust.filter(function (r) { return String(r.event_type || "").toLowerCase().indexOf("trade") >= 0; }).length : null
      };
      // Last-14-days series, bucketed from the same registry rows.
      var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      function dayKey(d) {
        return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
      }
      var last14 = [];
      var nowD = new Date();
      for (var i = 13; i >= 0; i--) {
        var dd = new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate() - i);
        last14.push({ date: dayKey(dd), label: MONTHS[dd.getMonth()] + " " + dd.getDate() });
      }
      function bucketize(stamps) {
        var counts = {};
        stamps.forEach(function (s) {
          if (!s) return;
          var k = String(s).slice(0, 10);
          counts[k] = (counts[k] || 0) + 1;
        });
        return last14.map(function (d) { return { date: d.date, label: d.label, count: counts[d.date] || 0 }; });
      }
      var usersByDay = bucketize(profs.map(function (p) { return p.created_at; }));
      var tradesByDay = bucketize(Array.isArray(trust)
        ? trust.filter(function (r) { return String(r.event_type || "").toLowerCase().indexOf("trade") >= 0; })
            .map(function (r) { return r.created_at; })
        : []);
      var windowStart = last14[0].date;
      var running = profs.filter(function (p) {
        return typeof p.created_at === "string" && p.created_at.slice(0, 10) < windowStart;
      }).length;
      var usersCumulative = usersByDay.map(function (d) {
        running += d.count;
        return { date: d.date, label: d.label, count: running };
      });
      // Deal flow from this device's mirrored documents — the same
      // records the live server counts in its own database.
      var cashCompleted = cashDocs.filter(function (d) { return d.status === "completed"; }).length;
      var ticketsByStatus = {
        open: ticketDocs.filter(function (d) { return d.status === "open"; }).length,
        inProgress: ticketDocs.filter(function (d) { return d.status === "in_progress"; }).length,
        completed: ticketDocs.filter(function (d) { return d.status === "completed"; }).length
      };
      var deals = {
        tradesProposed: 0, tradesAccepted: 0, tradesCompleted: 0, tradesTotal: 0,
        cashPurchases: cashDocs.length, cashCompleted: cashCompleted,
        listingsActive: 0, listingsTotal: 0, dealsCompleted: cashCompleted,
        pendingChangeRequests: ticketsByStatus.open + ticketsByStatus.inProgress,
        ticketsByStatus: ticketsByStatus
      };
      // The caller's own numbers, from their mirrored rows and prices.
      var ownCardCopies = 0, ownSealedQty = 0, ownValue = 0, ownUids = {};
      ownRows.forEach(function (r) {
        if (r.kind === "card") {
          ownCardCopies += r.qty;
          ownUids[r.meta && r.meta.uid ? r.meta.uid : uidOf(r.item_key)] = 1;
        } else if (r.kind === "sealed") {
          ownSealedQty += r.qty;
        }
        if (r.kind === "card" || r.kind === "sealed") {
          var prow = pm[r.item_key];
          if (prow && prow.unit_value != null) ownValue += Number(prow.unit_value) * r.qty;
        }
      });
      var own = { cardCopies: ownCardCopies, distinctCards: Object.keys(ownUids).length,
        sealedQty: ownSealedQty, lorcanaValue: round2(ownValue) };
      // System: stored rows across the four registry tables; the
      // database size is measured from the rows actually read
      // (the panel labels it an estimate, as the server's is).
      var storedRows = profs.length + rows.length
        + (Array.isArray(conns) ? conns.length : 0)
        + (Array.isArray(trust) ? trust.length : 0);
      var measuredBytes = JSON.stringify(rows).length + JSON.stringify(profs).length;
      var lastDay = finTop && finTop[0] && finTop[0].day ? String(finTop[0].day) : null;
      var lastPriceSnapshot = null;
      if (lastDay) {
        var dp = lastDay.split("-");
        var dm = MONTHS[Number(dp[1]) - 1];
        if (dm) lastPriceSnapshot = dm + " " + Number(dp[2]) + " · " + lastDay;
      }
      var system = {
        registrySyncedAt: me && me.registry_synced_at ? me.registry_synced_at : null,
        lastPriceSnapshot: lastPriceSnapshot,
        storedRows: storedRows,
        storage: { dbAllotmentMb: 500, dbUsedMb: round2(measuredBytes / 1048576),
          fileAllotmentMb: 1024, fileUsedMb: 0, fileMeasured: false }
      };
      return { isOwner: ME.isOwner, reachable: true, users: users, activity: activity,
        social: social, series: { usersByDay: usersByDay, tradesByDay: tradesByDay, usersCumulative: usersCumulative },
        deals: deals, system: system, changedKeys: [], changes: [], own: own,
        computedAt: new Date().toISOString() };
    });
  }
  function gradedSlabs() {
    // Newest first — the live server's listAllGradedSlabs contract
    // ("Lists every graded slab in the vault, newest first"). The
    // Library shelf's never-chosen fallback takes the first four rows
    // of this list, so the order decides which slabs the shelf shows;
    // id-ascending (oldest first) put a different four there than the
    // live app shows. vx created_at values are all the backfill
    // instant, so id.desc is the effective tiebreak.
    return load("gradedslabs", function () { return sbVXAll("vx_graded_slabs?collector_id=eq." + OWNER + "&order=created_at.desc,id.desc"); });
  }
  // ---- Comic slab identity + bundled art (Library slabs fix,
  // post-1.130.6; lands in the next repack) --------------------------
  // Each vx_graded_slabs row carries item_key "comic:<comicId>", where
  // <comicId> is the CLIENT's own bundled COMICS catalog id (client/src/
  // comics.tsx). The mapping is trusted ONLY when the row's cert equals
  // the catalog entry's cert — cert identity, never a name-only match
  // (all 8 rows verified against the catalog on 2026-11-16). The bundle
  // that ships in this APK carries Anthony's own cover art and slab
  // photos for exactly these 8 comics as build-time assets
  // (assets/cover-<id>-<hash>.jpg and assets/slab-<id>-<hash>.jpg —
  // the same files the Comics section renders as comic.cover /
  // comic.slab), so the bridge serves the REAL art as same-origin
  // relative URLs. v1.138.0: only the COVER files are ever served —
  // the slab photos are reference-only and never displayed (see
  // slabShape). The hashes belong to the current bundle: if the
  // client bundle is ever rebuilt, regenerate this map from its assets
  // listing — the parity harness checks every file named here exists
  // in the bundle tree. A row that fails the cert check keeps nulls.
  var COMIC_SLAB_ART = {
    "aliens-1": { title: "Aliens #1", cert: "0969448092", cover: "cover-aliens-1-0a2syw0n.jpg", slab: "slab-aliens-1-ymfxtx3c.jpg" },
    "batman-136": { title: "Batman #136", cert: "2765929003", cover: "cover-batman-136-5d9x7jey.jpg", slab: "slab-batman-136-6q8ep7yb.jpg" },
    "deadpool-wolverine-3": { title: "Deadpool & Wolverine: WWIII #3", cert: "4654697025", cover: "cover-deadpool-wolverine-3-sc1r1vpz.jpg", slab: "slab-deadpool-wolverine-3-kj4zw0d8.jpg" },
    "mandalorian-4": { title: "Star Wars: The Mandalorian #4", cert: "4299854012", cover: "cover-mandalorian-4-rfs7d2cs.jpg", slab: "slab-mandalorian-4-r2atvm5e.jpg" },
    "venom-31-2021": { title: "Venom #31 (2021)", cert: "4508151021", cover: "cover-venom-31-2021-kdm1er80.jpg", slab: "slab-venom-31-2021-y817y2ga.jpg" },
    "venom-31-2024": { title: "Venom #31 (2024)", cert: "4468576022", cover: "cover-venom-31-2024-wnmdz2dd.jpg", slab: "slab-venom-31-2024-h3f9xs7x.jpg" },
    "wolverine-154": { title: "Wolverine #154", cert: "3996202002", cover: "cover-wolverine-154-dpjz39wf.jpg", slab: "slab-wolverine-154-mq2t57d8.jpg" },
    "wolverine-21": { title: "Wolverine #21", cert: "4647611024", cover: "cover-wolverine-21-sns0s2y2.jpg", slab: "slab-wolverine-21-d2etj309.jpg" }
  };
  function comicArtFor(r) {
    var key = String((r && r.item_key) || "");
    if (key.indexOf("comic:") !== 0) return null;
    var entry = COMIC_SLAB_ART[key.slice(6)];
    if (!entry) return null;
    if (String((r && r.cert) || "").replace(/\s+/g, "") !== entry.cert) return null;
    return entry;
  }
  function slabShape(r) {
    // imageUrl: the comic's FRONT COVER art (v1.138.0 — Anthony,
    // Nov 30, 2026). The bundle also carries his own slab photos
    // (slab-<id>.jpg), but he sent those strictly as reference for
    // Jarvis of what he owns — "those aren't show photos" — so they
    // must NOT be displayed anywhere in the app. Every slab surface
    // (Library shelf via listAllGradedSlabs, the slab detail page
    // via getGradedSlab, the cert lookup) shapes through here, so
    // serving the cover here fixes all of them at once. imageSource
    // is null: the cover is neither a grading-company scan nor a
    // user photo, and the client captions only those two honestly.
    // imageBackUrl stays null: no back art exists in the bundle or
    // in Supabase. onlineLine stays null (not mirrored).
    var art = comicArtFor(r);
    return { id: r.id, company: r.company, cert: r.cert, grade: r.grade,
      paid: r.paid != null ? Number(r.paid) : null, qty: r.qty,
      imageUrl: art ? "./assets/" + art.cover : null, imageBackUrl: null,
      imageSource: null, onlineLine: null,
      createdAt: Date.parse(r.created_at) || 0 };
  }
  function slabCardName(displayName) { return String(displayName || "").split(" — ")[0]; }
  function slabPrinted(displayName) {
    var m = String(displayName || "").match(/#([0-9]+[A-Za-z]?)/);
    return m ? m[1] : "";
  }
  // ---- Sealed set names --------------------------------------------------
  // Ground truth is the live server's sealed catalog (server/src/data/
  // exportFinance.ts, served by effectiveSealed): every item's setName.
  // Five products do NOT carry their set in their name — the two Quest
  // boxes belong to their companion sets, the Great Hunny Rescue box is
  // filed under Attack of the Vine! (matching the owned row's meta.set),
  // Gateway is a Shimmering Skies product, and the Stitch Collector's
  // Gift Set is Azurite Sea. Everything else is named
  // "Disney Lorcana: <Set Name> <product…>", so the set name is the
  // longest SET_NAMES prefix of the bare name (case-insensitive).
  var SEALED_SET_BY_NAME = {
    "Disney Lorcana: Gateway": "Shimmering Skies",
    "Disney Lorcana: Stitch Collector's Gift Set": "Azurite Sea",
    "Illumineer's Quest: Deep Trouble": "Ursula's Return",
    "Illumineer's Quest: Palace Heist": "Reign of Jafar",
    "Illumineer's Quest: The Great Hunny Rescue": "Attack of the Vine!"
  };
  function sealedSetName(displayName, ownedSet) {
    if (ownedSet) return ownedSet;
    var name = String(displayName || "");
    if (SEALED_SET_BY_NAME[name]) return SEALED_SET_BY_NAME[name];
    var bare = name.replace(/^Disney Lorcana: /, "");
    var best = null;
    Object.keys(SET_NAMES).forEach(function (k) {
      var sn = SET_NAMES[k];
      if (bare.toLowerCase().indexOf(sn.toLowerCase()) === 0 && (!best || sn.length > best.length)) best = sn;
    });
    // Never null: the client calls .toLowerCase()/.localeCompare() on
    // this field unguarded (binder set page, sealed shelf sorts).
    return best || bare || "Unknown";
  }
  function deckShape(d) {
    var cards = d.cards || [];
    var totalCards = cards.reduce(function (a, c) { return a + c.qty; }, 0);
    return Object.assign({ color: null, copiedFromCode: null, copiedFromUsername: null,
      createdAt: null, displayed: true, featured: d.featuredCardId ? { cardId: d.featuredCardId, fullName: (cards.filter(function (c) { return c.cardId === d.featuredCardId; })[0] || {}).fullName || null } : null,
      inventoryValue: 0, sourceDeckName: null, totalCards: totalCards, unpricedCards: 0, updatedAt: null }, d, { totalCards: totalCards });
  }

  // ---- Action handlers -----------------------------------------------------
  // ---- Home tile arrangement: device-local display prefs (v1.130.10) -----
  // The live profile's collectionOrder/hiddenCollections live only in
  // the Muse app's database (not mirrored to Supabase), so this build
  // keeps the arrangement on-device, in localStorage, exactly like the
  // auth session above. Before this, setCollectionOrder was refused
  // as a shadow write and getCollectionVisibility served constants —
  // Anthony's rearranged Home tiles reverted on every reopen.
  // Display-only state (tile order + hidden tiles), no collection
  // data; the live app keeps its own profile copy, untouched.
  var TILE_KEYS = ["tcg", "comics", "lego", "funko", "sports", "toppsau", "lorcana", "pokemon", "starwars", "magic", "disneytopps", "starwarstopps", "gpk", "wwetopps"];
  var TCG_TILE_KEYS = ["lorcana", "pokemon", "starwars", "magic"];
  var visStore = null;
  try { visStore = JSON.parse(localStorage.getItem("vx_collection_visibility") || "null"); } catch (e) { visStore = null; }
  if (!visStore || typeof visStore !== "object") visStore = { order: null, hidden: [] };
  function saveVis() {
    try { localStorage.setItem("vx_collection_visibility", JSON.stringify(visStore)); } catch (e) { /* in-memory only */ }
  }
  // Mirrors the live server's resolveCollectionOrder: saved keys
  // first (valid, deduped), "tcg" slots in at the first saved TCG
  // game key when it was never saved itself, then every remaining
  // tile in its default position.
  function resolvedOrder() {
    var saved = Array.isArray(visStore.order) ? visStore.order : [];
    var seen = {}, out = [];
    saved.forEach(function (k) {
      if (TILE_KEYS.indexOf(k) >= 0 && !seen[k]) { seen[k] = 1; out.push(k); }
    });
    if (!seen.tcg) {
      var idx = -1;
      for (var i = 0; i < out.length; i++) { if (TCG_TILE_KEYS.indexOf(out[i]) >= 0) { idx = i; break; } }
      out.splice(idx >= 0 ? idx : 0, 0, "tcg");
      seen.tcg = 1;
    }
    TILE_KEYS.forEach(function (k) { if (!seen[k]) out.push(k); });
    return out;
  }
  function resolvedHidden() {
    var h = Array.isArray(visStore.hidden) ? visStore.hidden : [];
    return h.filter(function (k) { return TILE_KEYS.indexOf(k) >= 0; });
  }
  // A visibility write must not be masked by the dispatcher's
  // read cache: drop any cached getCollectionVisibility result.
  function dropVisCache() {
    Object.keys(resultCache).forEach(function (ck) {
      if (ck.indexOf("getcollectionvisibility|") === 0) delete resultCache[ck];
    });
  }

  // ---- Section intro visibility: device-local display prefs (v1.138.0) --
  // The live profile's sealed/social/home intro flags live only in
  // the Muse app's database (not mirrored to Supabase) — the same
  // standing as the Home-tile store above, so this build keeps them
  // on-device in localStorage. Through 1.137.0 the bridge had NO
  // setSectionIntroHidden handler at all: the client's Hide tap
  // (Sealed shelf, Profile, Social) hit the unknown-action refusal
  // and the client reported "cannot confirm the result. Reload to
  // check." — Anthony's broken Sealed Hide button. getSectionIntros
  // served constants (always false), so even a successful write
  // could never have shown. Now both sides run on this store, and
  // the write returns the live server's { ok: true } shape so the
  // client confirms in place, no reload demanded.
  var INTRO_SECTIONS = ["sealed", "social", "home"];
  var introStore = null;
  try { introStore = JSON.parse(localStorage.getItem("vx_section_intros") || "null"); } catch (e) { introStore = null; }
  if (!introStore || typeof introStore !== "object") introStore = {};
  function saveIntros() {
    try { localStorage.setItem("vx_section_intros", JSON.stringify(introStore)); } catch (e) { /* in-memory only */ }
  }
  function introHidden(section) { return introStore[section] === true; }
  function dropIntroCache() {
    Object.keys(resultCache).forEach(function (ck) {
      if (ck.indexOf("getsectionintros|") === 0) delete resultCache[ck];
    });
  }

  var handlers = {
    getcollectorid: function () {
      return profile().then(function (p) {
        var prefs = (p && p.prefs) || ME.prefs || {};
        return {
          bannerUrl: null, bio: null, collectorCode: OWNER,
          gridCols: prefs.gridCols != null ? prefs.gridCols : 2,
          inviteCode: inviteCodeForCollector(OWNER), isOwner: ME.isOwner,
          language: prefs.language != null ? prefs.language : null,
          layout: prefs.layout || "classic",
          onlyMine: prefs.onlyMine != null ? prefs.onlyMine : 0,
          photoUrl: p && p.photo_url ? p.photo_url : null,
          scrollSide: prefs.scrollSide != null ? prefs.scrollSide : null,
          shareCollection: prefs.shareCollection !== false,
          theme: prefs.theme || "rainbow",
          updateTestSeen: !!prefs.updateTestSeen,
          username: p ? p.username : (ME.username || ""),
          usernameChangeUsed: !!prefs.usernameChangeUsed
        };
      });
    },
    getbackupstatus: function () {
      return items().then(function (rows) {
        var copies = rows.reduce(function (a, r) { return a + r.qty; }, 0);
        var last = rows.reduce(function (a, r) { return r.created_at > a ? r.created_at : a; }, "");
        return { cloudCopies: copies, cloudItems: rows.length, inSync: true,
          lastChangeAt: last || null, lastDailyCheckAt: null, lastFullSyncAt: last || null,
          localCopies: copies, localItems: rows.length, needsFullCheck: false, reachable: true };
      });
    },
    getregistrymembers: function () {
      return allProfiles().then(function (rows) {
        return {
          iAmRegistered: ME.registered
            || rows.some(function (r) { return r.collector_id === OWNER; }),
          jarvisRegistered: rows.some(function (r) { return r.collector_id === "MC-JARVIS"; }),
          members: rows.map(function (r) { return { collectorId: r.collector_id, createdAt: r.created_at, trustScore: r.trust_score, username: r.username }; }),
          myCollectorCode: OWNER, reachable: true, registrySyncedAt: new Date().toISOString()
        };
      });
    },
    getsharingsettings: function () {
      return allProfiles().then(function (rows) {
        return {
          friends: rows.filter(function (r) { return r.collector_id !== OWNER; })
            .map(function (r) { return { code: r.collector_id, collectorId: r.collector_id, username: r.username, sharing: true }; }),
          shareCollection: !ME.prefs || ME.prefs.shareCollection !== false
        };
      });
    },
    getcatalogindex: function () {
      return catalog().then(function (entries) { return { entries: entries }; });
    },
    getbinder: function () {
      return Promise.all([items(), catalog()]).then(function (res) {
        var rows = res[0], entries = res[1];
        var uidGroup = {};
        entries.forEach(function (e) { uidGroup[e.uid] = groupOfEntry(e); });
        var ownedByGroup = {};
        rows.forEach(function (r) {
          if (r.kind !== "card") return;
          var g = uidGroup[uidOf(r.item_key)] || ("set:" + (r.meta && r.meta.set ? Object.keys(SET_NAMES).filter(function (k) { return SET_NAMES[k] === r.meta.set; })[0] : "?"));
          ownedByGroup[g] = (ownedByGroup[g] || 0) + 1;
        });
        var groups = BINDER_GROUPS.map(function (g) {
          var owned = ownedByGroup[g.key] || 0;
          return { costToComplete: g.costToComplete, key: g.key, kind: g.kind, label: g.label,
            missingPockets: Math.max(0, g.total - owned), name: g.name, owned: owned,
            pages: g.pages, total: g.total, unpricedMissing: g.unpricedMissing };
        });
        var totals = groups.reduce(function (a, g) {
          a.slots += g.total; a.ownedSlots += g.owned; a.missingSlots += g.missingPockets; return a;
        }, { slots: 0, ownedSlots: 0, missingSlots: 0 });
        var ownedQty = rows.filter(function (r) { return r.kind === "card"; })
          .reduce(function (a, r) { return a + r.qty; }, 0);
        return { groups: groups, totals: { missingSlots: totals.missingSlots, ownedQty: ownedQty, ownedSlots: totals.ownedSlots, slots: totals.slots } };
      });
    },
    getsection: function (args) {
      var groupKey = args && args.groupKey, filter = (args && args.filter) || "all";
      return Promise.all([items(), catalog(), catalogMaps(), ownership()]).then(function (res) {
        var rows = res[0], entries = res[1], maps = res[2], own = res[3];
        var ownByUid = {};
        rows.forEach(function (r) {
          if (r.kind !== "card" || r.item_key.indexOf("__scene__") >= 0) return;
          var uid = r.meta && r.meta.uid ? r.meta.uid : uidOf(r.item_key);
          var fin = (r.meta && r.meta.finish) || r.item_key.slice(5 + uid.length + 1);
          var m = ownByUid[uid] = ownByUid[uid] || {};
          m[fin] = (m[fin] || 0) + r.qty;
        });
        // v1.135.0: expand each printing into its binder pockets
        // (pocketsOfBridge) — one card object per pocket, exactly
        // like the live server's getSection. The owned/missing
        // filter applies per pocket: a pocket is owned when either
        // tally (pocket or joined scene) holds a copy of its
        // finish family.
        var cards = [];
        entries.filter(function (e) { return groupOfEntry(e) === groupKey; }).forEach(function (e) {
          var o = own[e.uid];
          pocketsOfBridge(e, ownByUid[e.uid] || {}, o ? o.sceneFinishes : {}).forEach(function (pk) {
            cards.push({ artLink: null, bundledArt: null, composite: null, encounterFront: null,
              finishes: pk.finishes, fullName: e.fullName, id: maps.byUid[e.uid] ? maps.byUid[e.uid].id : 0,
              ink: null, ownedQty: pk.qty,
              pocket: pk.kind, pocketLabel: pk.label, printed: e.printed,
              rarity: o && o.rarity ? o.rarity : (CHASE_RARITY[e.uid] || null), sceneQty: pk.sceneQty });
          });
        });
        if (filter === "owned") cards = cards.filter(function (c) { return c.ownedQty + c.sceneQty > 0; });
        if (filter === "missing") cards = cards.filter(function (c) { return c.ownedQty + c.sceneQty <= 0; });
        return { cards: cards, scenes: [], total: cards.length };
      });
    },
    adjustpocketcount: function (args) {
      // v1.135.0: the finish-aware write path behind the set-page
      // pocket steppers, mirroring the live server's
      // adjustPocketCount: the pocket (regular / foil / single)
      // maps to its finish using the same pocket rules as the
      // binder views, the count moves by delta or is set outright
      // (clamped 0..999, zero drops the row), and the write lands
      // on the owner's collection_items row for that finish.
      // Returns the pocket's new count and the card's new total.
      var cardId = args && args.cardId;
      return Promise.all([items(), catalogMaps(), ownership()]).then(function (res) {
        var rows = res[0], maps = res[1], own = res[2];
        var rec = maps.byId[cardId];
        if (!rec) throw new Error("Unknown card: " + cardId);
        var e = rec.e;
        var o = own[e.uid];
        var finishes = o ? o.finishes : {};
        var pockets = pocketsOfBridge(e, finishes, o ? o.sceneFinishes : {});
        var target = null;
        pockets.forEach(function (p) { if (p.kind === (args && args.pocket)) target = p; });
        if (!target) target = pockets[0];
        var finishKey;
        if (FOIL_ONLY_QUEST_REPRINT_UIDS[e.uid]) {
          // Foil-only quest reprints: the one pocket's finish is
          // Cold Foil by definition, whatever a legacy stored
          // record still carries.
          finishKey = "Cold Foil";
        } else {
          var keys = Object.keys(target.finishes);
          if (keys.length) finishKey = keys[0];
          else if (target.kind === "foil") finishKey = e.grp === "promo" ? "Promo Foil" : "Cold Foil";
          else if (target.kind === "single" && POCKET_FINISH_LABELS[target.label]) finishKey = target.label;
          else finishKey = "Regular";
        }
        var current = finishes[finishKey] || 0;
        var want = args && args.setQty != null ? Number(args.setQty)
          : current + (args && args.delta != null ? Number(args.delta) : 0);
        var nextQty = Math.max(0, Math.min(999, want));
        var itemKey = "card:" + e.uid + ":" + finishKey;
        var existing = null;
        rows.forEach(function (r) { if (r.kind === "card" && r.item_key === itemKey) existing = r; });
        var newFinishes = {};
        Object.keys(finishes).forEach(function (f) { newFinishes[f] = finishes[f]; });
        if (nextQty > 0) newFinishes[finishKey] = nextQty; else delete newFinishes[finishKey];
        if (FOIL_ONLY_QUEST_REPRINT_UIDS[e.uid]) newFinishes = foldFinishesToColdFoil(newFinishes);
        var total = Object.keys(newFinishes).reduce(function (a, k) { return a + newFinishes[k]; }, 0);
        var write;
        var rowQuery = "collection_items?owner_collector_id=eq." + encodeURIComponent(OWNER)
          + "&item_key=eq." + encodeURIComponent(itemKey);
        if (nextQty <= 0) {
          write = existing ? sbVXWrite(rowQuery, "DELETE", null) : Promise.resolve([]);
        } else if (existing) {
          write = sbVXWrite(rowQuery, "PATCH", { qty: nextQty });
        } else {
          var g = groupInfo(groupOfEntry(e));
          write = sbVXWrite("collection_items", "POST", {
            owner_collector_id: OWNER, item_key: itemKey,
            display_name: e.fullName + " (" + finishKey + ")",
            qty: nextQty, kind: "card",
            meta: { uid: e.uid, finish: finishKey,
              rarity: o && o.rarity ? o.rarity : (CHASE_RARITY[e.uid] || null),
              set: g.name, number: (e.printed || "").split("/")[0] },
            unit_paid: null
          });
        }
        return write.then(function () {
          // Keep this device's rows in step with the server.
          if (existing) {
            if (nextQty > 0) existing.qty = nextQty;
            else rows.splice(rows.indexOf(existing), 1);
          } else if (nextQty > 0) {
            rows.push({ item_key: itemKey, display_name: e.fullName + " (" + finishKey + ")",
              qty: nextQty, kind: "card",
              meta: { uid: e.uid, finish: finishKey,
                rarity: o && o.rarity ? o.rarity : (CHASE_RARITY[e.uid] || null),
                set: groupInfo(groupOfEntry(e)).name, number: (e.printed || "").split("/")[0] },
              unit_paid: null, created_at: new Date().toISOString() });
          }
          refreshAfterItemWrite(rows);
          return { qty: nextQty, ownedQty: total };
        });
      });
    },
    getsealed: function () {
      return Promise.all([items(), prices()]).then(function (res) {
        var rows = res[0], priceRows = res[1];
        var own = {};
        rows.forEach(function (r) { if (r.kind === "sealed") own[r.item_key] = r; });
        var itemsOut = priceRows.filter(function (p) { return p.kind === "sealed"; }).map(function (p) {
          var o = own[p.item_key];
          var qty = o ? o.qty : 0, uv = p.unit_value || 0;
          return { acquiredAt: null, jpyValue: p.jpy_value, marketSourceLabel: p.source_label,
            name: p.display_name, paid: o && o.unit_paid != null ? o.unit_paid : 0, qty: qty,
            setName: sealedSetName(p.display_name, o && o.meta ? (o.meta.set || null) : null), unitValue: uv, value: round2(qty * uv) };
        });
        var totals = itemsOut.reduce(function (a, it) {
          a.qty += it.qty; a.value = round2(a.value + it.value); a.paid = round2(a.paid + it.paid * it.qty); return a;
        }, { paid: 0, qty: 0, value: 0 });
        return { items: itemsOut, totals: totals };
      });
    },
    getmydecks: function () {
      return sbVX("vx_decks?collector_id=eq." + OWNER + "&select=payload").then(function (rows) {
        var decks = rows.map(function (r) {
          var d = r.payload;
          var totalCards = d.cards.reduce(function (a, c) { return a + c.qty; }, 0);
          return Object.assign({ color: null, copiedFromCode: null, copiedFromUsername: null,
            createdAt: null, displayed: true, featured: d.featuredCardId ? { cardId: d.featuredCardId, fullName: (d.cards.filter(function (c) { return c.cardId === d.featuredCardId; })[0] || {}).fullName || null } : null,
            inventoryValue: 0, sourceDeckName: null, totalCards: totalCards, unpricedCards: 0, updatedAt: null }, d, { totalCards: totalCards });
        });
        return { decks: decks };
      });
    },
    getwatchlist: function () {
      return sbVX("vx_watchlist?collector_id=eq." + OWNER).then(function (rows) {
        return { items: rows.map(function (r) { return { itemKey: r.item_key, displayName: r.display_name }; }) };
      });
    },
    getpricealerts: function () {
      return sbVX("vx_price_alerts?collector_id=eq." + OWNER).then(function (rows) {
        return { alerts: rows, exampleDismissed: true };
      });
    },
    getgameowneditems: function (args) {
      // v1.130.10 CONTRACT FIX: the live server returns
      // { items: [...] } and every client consumer reads .items
      // (Library Funko/Lego entries, the Lego sealed shelf, the
      // game sections' owned shelves). The bridge previously keyed
      // the list by game name ({ funko: [...] }), which no consumer
      // reads — the owned shelves rendered empty. Opened and sealed
      // copies are separate collection rows; they aggregate into one
      // entry per game card, like the live server's SQL grouping.
      // imageUrl points at the bundled pack art when the item was
      // bundled, else null (the client's placeholder/streaming path).
      var game = args && args.game;
      return Promise.all([items(), priceMap(), artmap()]).then(function (res) {
        var rows = res[0], pm = res[1], am = res[2];
        var byCard = {}, order = [];
        rows.forEach(function (r) {
          if (r.kind !== "game" || !r.meta || r.meta.game !== game) return;
          var id = r.meta.gameCardId;
          var e = byCard[id];
          if (!e) {
            e = byCard[id] = { id: id, sectionKey: "", sectionName: r.meta.section || "",
              printed: r.meta.printed || "",
              name: String(r.display_name || "").replace(/ \(Sealed\)$/, ""),
              rarity: null, finish: null, price: null, tcgplayerId: null,
              priceSource: null, priceDate: null,
              imageUrl: artUrl(gameArtFile(am, id)), ownedQty: 0, ownedSealedQty: 0 };
            order.push(e);
          }
          if (r.meta.sealed) e.ownedSealedQty += r.qty; else e.ownedQty += r.qty;
          var p = pm[r.item_key];
          if (e.price == null && p && p.unit_value != null) {
            e.price = Number(p.unit_value);
            e.tcgplayerId = p.tcgplayer_id;
            e.priceSource = p.source_label;
          }
        });
        return { items: order };
      });
    },
    getfinance: function () {
      return Promise.all([items(), priceMap(), sbVX("vx_finance_history?collector_id=eq." + OWNER + "&order=day")]).then(function (res) {
        var rows = res[0], pm = res[1], hist = res[2];
        // Finance card scope excludes the 3 __scene__ joining-scene rows,
        // exactly like the live app's finance (binderCards 9853, not 9856).
        var cards = rows.filter(function (r) { return r.kind === "card" && r.item_key.indexOf("__scene__") < 0; });
        var sealed = rows.filter(function (r) { return r.kind === "sealed"; });
        var games = rows.filter(function (r) { return r.kind === "game" || r.kind === "comic"; });
        function val(r) { var p = pm[r.item_key]; return p && p.unit_value != null ? Number(p.unit_value) : 0; }
        function sum(list, f) { return list.reduce(function (a, r) { return a + f(r); }, 0); }
        var binderValue = round2(sum(cards, function (r) { return r.qty * val(r); }));
        var binderPaid = round2(sum(cards, function (r) { return r.qty * (r.unit_paid || 0); }));
        var sealedValue = round2(sum(sealed, function (r) { return r.qty * val(r); }));
        var sealedPaid = round2(sum(sealed, function (r) { return r.qty * (r.unit_paid || 0); }));
        var gameValue = round2(sum(games, function (r) { return r.qty * val(r); }));
        var gamePaid = round2(sum(games, function (r) { return r.qty * (r.unit_paid || 0); }));
        // Headline totals mirror the live app's displayed finance, which is
        // its stored snapshot — the same series held in vx_finance_history.
        // Components below are computed live from Supabase; game/comic value is
        // reported in its own fields (legoValue etc.), not the headline,
        // exactly as the live action does.
        var lastHist = hist.length ? hist[hist.length - 1] : null;
        var value = lastHist ? Number(lastHist.value) : round2(binderValue + sealedValue);
        var paid = lastHist ? Number(lastHist.paid) : round2(binderPaid + sealedPaid);
        var binderCards = sum(cards, function (r) { return r.qty; });
        // bySet (cards only, matching the live action's main grouping)
        var bySetMap = {};
        cards.forEach(function (r) {
          var name = (r.meta && r.meta.set) || "Other";
          var s = bySetMap[name] = bySetMap[name] || { cards: 0, main: true, name: name, paid: 0, value: 0 };
          s.cards += r.qty; s.value += r.qty * val(r); s.paid += r.qty * (r.unit_paid || 0);
        });
        var bySet = Object.keys(bySetMap).map(function (k) {
          var s = bySetMap[k];
          return { cards: s.cards, main: s.main, name: s.name, net: round2(s.value - s.paid), paid: round2(s.paid), value: round2(s.value) };
        }).sort(function (a, b) { return b.value - a.value; });
        // byRarity
        var byRMap = {};
        cards.forEach(function (r) {
          var name = (r.meta && r.meta.rarity) || "Unknown";
          var s = byRMap[name] = byRMap[name] || { distinct: {}, ownedQty: 0, rarity: name, value: 0 };
          s.distinct[uidOf(r.item_key)] = 1; s.ownedQty += r.qty; s.value += r.qty * val(r);
        });
        var byRarity = Object.keys(byRMap).map(function (k) {
          var s = byRMap[k];
          return { distinct: Object.keys(s.distinct).length, ownedQty: s.ownedQty, rarity: s.rarity, value: round2(s.value) };
        }).sort(function (a, b) { return b.value - a.value; });
        // topItems across cards + sealed
        var top = rows.filter(function (r) { return r.kind === "card" || r.kind === "sealed"; })
          .map(function (r) {
            var uv = val(r);
            return { groupName: r.kind === "sealed" ? ((r.meta && r.meta.set) || null) : ((r.meta && r.meta.set) || null),
              id: null, imageUrl: null, name: r.display_name.replace(/ \((Regular|Cold Foil|Epic Foil|Enchanted)\)$/, ""),
              paidTotal: round2(r.qty * (r.unit_paid || 0)), printed: r.meta ? (r.meta.number || null) : null,
              qty: r.qty, rarity: r.kind === "sealed" ? "Sealed" : ((r.meta && r.meta.rarity) || null),
              sealed: r.kind === "sealed", totalValue: round2(r.qty * uv), unitValue: uv };
          }).sort(function (a, b) { return b.totalValue - a.totalValue; }).slice(0, 12);
        // tiers by unit value (copies)
        var tierDefs = [["Under $1", 0, 1], ["$1–$4.99", 1, 5], ["$5–$9.99", 5, 10], ["$10–$24.99", 10, 25], ["$25–$49.99", 25, 50], ["$50 and up", 50, Infinity]];
        var tiers = tierDefs.map(function (t) {
          var copies = 0, v = 0;
          cards.forEach(function (r) { var uv = val(r); if (uv >= t[1] && uv < t[2]) { copies += r.qty; v += r.qty * uv; } });
          return { copies: copies, label: t[0], value: round2(v) };
        });
        var distinctOwned = {};
        cards.forEach(function (r) { distinctOwned[uidOf(r.item_key)] = 1; });
        var foilCopies = cards.filter(function (r) { return /Foil|Enchanted/.test(r.item_key); }).reduce(function (a, r) { return a + r.qty; }, 0);
        var foilValue = round2(cards.filter(function (r) { return /Foil|Enchanted/.test(r.item_key); }).reduce(function (a, r) { return a + r.qty * val(r); }, 0));
        return {
          asOfLabel: hist.length ? hist[hist.length - 1].label : null,
          avgPerCard: binderCards ? round2(binderValue / binderCards) : 0,
          avgPerDistinct: 0, beyondPlaysetCopies: 0, beyondPlaysetValue: 0,
          binderCards: binderCards, binderPaid: binderPaid, binderValue: binderValue,
          byRarity: byRarity, bySet: bySet,
          cards: lastHist ? lastHist.cards : binderCards,
          distinctOwned: Object.keys(distinctOwned).length,
          foilSharePct: binderCards ? round2(1000 * foilCopies / binderCards) / 10 : 0, foilValue: foilValue,
          funkoQty: games.filter(function (r) { return r.meta && r.meta.game === "funko"; }).reduce(function (a, r) { return a + r.qty; }, 0),
          funkoValue: 0,
          history: hist.map(function (h) { return { cards: h.cards, date: h.day, label: h.label, paid: Number(h.paid), source: h.source, value: Number(h.value) }; }),
          legoQty: games.filter(function (r) { return r.meta && r.meta.game === "lego"; }).reduce(function (a, r) { return a + r.qty; }, 0),
          legoValue: round2(games.filter(function (r) { return r.meta && r.meta.game === "lego"; }).reduce(function (a, r) { return a + r.qty * val(r); }, 0)),
          movers24h: [], net: round2(value - paid), paid: paid, ranges: [],
          sealedDistinct: sealed.length, sealedQty: sealed.reduce(function (a, r) { return a + r.qty; }, 0), sealedValue: sealedValue,
          setsChart: bySet.map(function (s) { return { name: s.name, paid: s.paid, value: s.value }; }),
          spareCopies: 0, spareValue: 0, tiers: tiers, top10SharePct: 0, topItems: top,
          unpricedOwnedQty: cards.filter(function (r) { return !pm[r.item_key] || pm[r.item_key].unit_value == null; }).reduce(function (a, r) { return a + r.qty; }, 0),
          value: value
        };
      });
    },
    // ---- v1.130.2: reads the client calls that the Supabase layer can serve.
    // (Keys are lowercase; dispatch() lowercases the client's camelCase
    // action names before lookup — see the dispatch note below.)
    getcard: function (args) {
      var cardId = args && args.cardId;
      return Promise.all([catalogMaps(), ownership(), finishesByUid()]).then(function (res) {
        var maps = res[0], own = res[1], finByUid = res[2];
        var rec = maps.byId[cardId];
        if (!rec) throw new Error("Unknown card: " + cardId);
        var e = rec.e, uid = e.uid;
        var o = own[uid] || { finishes: {}, sceneFinishes: {}, paid: {}, rarity: null, qty: 0 };
        var g = groupInfo(groupOfEntry(e));
        var finMap = finByUid[uid] || {};
        var byFinish = Object.keys(o.finishes).map(function (fin) {
          var prow = finMap[fin];
          var uv = prow && prow.unit_value != null ? Number(prow.unit_value) : null;
          var qty = o.finishes[fin];
          var paidPer = o.paid[fin] != null ? Number(o.paid[fin]) : null;
          return { finish: fin, qty: qty, valuePerUnit: uv, paidPerUnit: paidPer,
            valueTotal: uv != null ? round2(uv * qty) : 0, paidTotal: paidPer != null ? round2(paidPer * qty) : 0 };
        });
        var valueTotal = round2(byFinish.reduce(function (a, f) { return a + f.valueTotal; }, 0));
        var paidTotal = round2(byFinish.reduce(function (a, f) { return a + f.paidTotal; }, 0));
        var tcgId = null;
        Object.keys(finMap).forEach(function (fin) {
          if (!tcgId && finMap[fin] && finMap[fin].tcgplayer_id != null) tcgId = String(finMap[fin].tcgplayer_id);
        });
        return {
          id: cardId, fullName: e.fullName, groupName: g.name, groupLabel: g.label, printed: e.printed,
          rarity: o.rarity, ink: null, cost: null, inkwell: false, cardType: null, subtypes: null,
          strength: null, willpower: null, lore: null, cardText: null,
          ownedQty: o.qty, finishes: o.finishes, foilOnlyFinish: foilOnlyFinish(finMap),
          sceneFinishes: o.sceneFinishes, marketValue: printingValue(finMap),
          composite: null, bundledArt: null, encounterFront: null, artGroup: null, tcgplayerId: tcgId,
          finance: { byFinish: byFinish, valueTotal: valueTotal, paidTotal: paidTotal,
            net: round2(valueTotal - paidTotal), asOfLabel: "Supabase data layer" },
          priceHistory: []
        };
      });
    },
    cardimage: function (args) {
      // v1.130.10: the live action returns the stored scan's URL.
      // The data layer carries no artwork URLs, but the Play build
      // bundles the scans themselves (asset packs): serve the pack
      // copy. Cards with no bundled art honestly return null, the
      // same answer the live action gives when a card has no image.
      var cardId = args && args.cardId;
      return Promise.all([catalogMaps(), artmap()]).then(function (res) {
        var rec = res[0].byId[cardId];
        if (!rec) return { url: null };
        return { url: artUrl(res[1].lorcana[rec.e.uid]) };
      });
    },
    getgameimageproxy: function (args) {
      // v1.130.10: the live action returns a same-origin copy of a
      // game card's photo for the cutout surfaces. In this build the
      // pack file IS that copy. When the item is not bundled,
      // ok:false and the client falls back to the catalog's remote
      // imageUrl — the existing streaming fallback, unchanged.
      var id = args && args.id;
      return artmap().then(function (am) {
        var f = gameArtFile(am, id);
        return f ? { ok: true, url: artUrl(f) } : { ok: false, url: null };
      });
    },
    getscancards: function (args) {
      var ids = (args && args.cardIds) || [];
      return Promise.all([catalogMaps(), ownership(), finishesByUid()]).then(function (res) {
        var maps = res[0], own = res[1], finByUid = res[2];
        var cards = [];
        ids.forEach(function (id) {
          var rec = maps.byId[id];
          if (!rec) return;
          var e = rec.e, uid = e.uid;
          var o = own[uid] || { finishes: {}, sceneFinishes: {}, paid: {}, rarity: null, qty: 0 };
          var finMap = finByUid[uid] || {};
          var num = parseInt(String(e.printed).split("/")[0], 10);
          cards.push({ cardId: id, fullName: e.fullName, groupName: groupInfo(groupOfEntry(e)).name,
            groupKey: groupOfEntry(e), printed: e.printed, rarity: o.rarity, ownedQty: o.qty,
            finishes: o.finishes, marketValue: printingValue(finMap),
            suggestedFinish: suggestedFinish(finMap), foilOnlyFinish: foilOnlyFinish(finMap),
            readName: e.fullName, readNumber: isNaN(num) ? null : num });
        });
        return { cards: cards };
      });
    },
    searchcards: function (args) {
      var q = String((args && args.query) || "").trim();
      var numPart = null, namePart = q;
      var m = q.match(/^(.*?)[\s#]+(\d+)$/);
      if (m) { namePart = m[1].trim(); numPart = m[2]; }
      return Promise.all([catalogMaps(), ownership(), finishesByUid()]).then(function (res) {
        var maps = res[0], own = res[1], finByUid = res[2];
        var needle = namePart.toLowerCase();
        var results = [];
        maps.entries.forEach(function (e) {
          if (needle && e.fullName.toLowerCase().indexOf(needle) < 0) return;
          if (numPart && String(e.printed).split("/")[0] !== numPart && e.uid.split(":").pop() !== numPart) return;
          var uid = e.uid;
          var o = own[uid] || { finishes: {}, sceneFinishes: {}, paid: {}, rarity: null, qty: 0 };
          var finMap = finByUid[uid] || {};
          results.push({ cardId: maps.byUid[uid].id, fullName: e.fullName, groupKey: groupOfEntry(e),
            groupName: groupInfo(groupOfEntry(e)).name, printed: e.printed, ownedQty: o.qty,
            position: maps.posInGroup[uid] || 0, rarity: o.rarity, finishes: o.finishes,
            marketValue: printingValue(finMap), suggestedFinish: suggestedFinish(finMap),
            foilOnlyFinish: foilOnlyFinish(finMap), artLinked: Object.keys(o.sceneFinishes).length > 0 });
        });
        return { results: results.slice(0, 60) };
      });
    },
    searchallcollectibles: function (args) {
      var q = String((args && args.query) || "").trim().toLowerCase();
      // The game catalogs (Pokémon/Magic/SWU/Funko/Lego/Topps) live only in
      // the Muse DB — not in Supabase — so `games` is honestly empty here;
      // sealed products ARE in the data layer and are searched for real.
      return handlers.getsealed().then(function (s) {
        var sealed = s.items.filter(function (it) { return it.qty > 0 && it.name.toLowerCase().indexOf(q) >= 0; })
          .map(function (it) { return { name: it.name, setName: it.setName, qty: it.qty }; });
        return { games: [], sealed: sealed };
      });
    },
    getsetcompletion: function (args) {
      var groupKey = args && args.groupKey;
      var g = null;
      BINDER_GROUPS.forEach(function (x) { if (x.key === groupKey) g = x; });
      if (!g) throw new Error("Unknown group: " + groupKey);
      return Promise.all([items(), catalogMaps(), ownership(), finishesByUid()]).then(function (res) {
        var rows = res[0], maps = res[1], own = res[2], finByUid = res[3];
        var uidGroup = {};
        maps.entries.forEach(function (e) { uidGroup[e.uid] = groupOfEntry(e); });
        var ownedPockets = 0, ownedSet = {};
        rows.forEach(function (r) {
          if (r.kind !== "card") return;
          var uid = r.meta && r.meta.uid ? r.meta.uid : uidOf(r.item_key);
          var gg = uidGroup[uid] || ("set:" + (r.meta && r.meta.set ? Object.keys(SET_NAMES).filter(function (k) { return SET_NAMES[k] === r.meta.set; })[0] : "?"));
          if (gg !== groupKey) return;
          ownedPockets++;
          ownedSet[uid + "|" + ((r.meta && r.meta.finish) || "")] = 1;
        });
        var missing = [];
        maps.entries.forEach(function (e) {
          if (groupOfEntry(e) !== groupKey) return;
          var finMap = finByUid[e.uid] || {};
          Object.keys(finMap).forEach(function (fin) {
            if (ownedSet[e.uid + "|" + fin]) return;
            var prow = finMap[fin];
            missing.push({ cardId: maps.byUid[e.uid].id, fullName: e.fullName, printed: e.printed,
              rarity: own[e.uid] ? own[e.uid].rarity : null, finishLabel: fin,
              price: prow && prow.unit_value != null ? Number(prow.unit_value) : null,
              tcgplayerId: prow && prow.tcgplayer_id != null ? String(prow.tcgplayer_id) : null,
              priceSource: prow ? prow.source_label : null, priceStale: false,
              priceWindow: null, priceLastSoldMonth: null });
          });
        });
        return { groupKey: groupKey, groupName: g.name, groupLabel: g.label, totalPockets: g.total,
          ownedPockets: ownedPockets, missingCount: Math.max(0, g.total - ownedPockets),
          costToComplete: g.costToComplete, unpricedMissing: g.unpricedMissing,
          priceNote: "Completion figures are live from the Supabase data layer. The itemized missing list is not available in this build yet: the data layer prices owned pockets only, so unowned printings carry no price rows to list.",
          missing: missing };
      });
    },
    getsealeditem: function (args) {
      var name = args && args.name;
      return Promise.all([items(), priceMap()]).then(function (res) {
        var rows = res[0], pm = res[1];
        var o = null, prow = null;
        rows.forEach(function (r) { if (r.kind === "sealed" && r.display_name === name) o = r; });
        Object.keys(pm).forEach(function (k) { if (pm[k].kind === "sealed" && pm[k].display_name === name) prow = pm[k]; });
        if (!o && !prow) throw new Error("Unknown sealed item: " + name);
        var qty = o ? o.qty : 0;
        var uv = prow && prow.unit_value != null ? Number(prow.unit_value) : 0;
        var paidPer = o && o.unit_paid != null ? Number(o.unit_paid) : 0;
        return { name: name, setName: sealedSetName(name, o && o.meta ? (o.meta.set || null) : null), qty: qty,
          valuePerUnit: uv, paidPerUnit: paidPer, valueTotal: round2(qty * uv), paidTotal: round2(qty * paidPer),
          net: round2(qty * (uv - paidPer)),
          tcgplayerId: prow && prow.tcgplayer_id != null ? String(prow.tcgplayer_id) : null,
          jpyValuePerUnit: prow && prow.jpy_value != null ? Number(prow.jpy_value) : null, fxNote: null,
          marketSourceLabel: prow ? prow.source_label : null, marketUrl: null,
          asOfLabel: "Supabase data layer", priceHistory: [] };
      });
    },
    getdisplayeddecks: function (args) {
      var ownerCode = (args && args.ownerCode) || OWNER;
      return sbVX("vx_decks?collector_id=eq." + encodeURIComponent(ownerCode) + "&select=payload").then(function (rows) {
        var decks = rows.map(function (r) { return deckShape(r.payload); })
          .filter(function (d) { return d.displayed !== false; });
        return { ownerCode: ownerCode, decks: decks };
      });
    },
    listgradedslabs: function () {
      // Per-card slabs (GradedSlabsBox, used only on game-catalog card
      // pages in games.tsx) key on Muse-side gameCards ids. The game
      // catalogs are not in the data layer at all, and vx_graded_slabs
      // carries no game_card_id column, so no honest numeric mapping
      // exists. Anthony's 8 slabs are comics, reached through
      // listAllGradedSlabs / getGradedSlab via the cert-verified comic
      // match — no client surface asks for a comic's slabs by numeric
      // card id. Empty remains the truthful answer here.
      return Promise.resolve({ slabs: [] });
    },
    listallgradedslabs: function (args) {
      var company = args && args.company;
      return Promise.all([gradedSlabs(), items(), priceMap()]).then(function (res) {
        var pm = res[2];
        var slabs = res[0].filter(function (r) { return !company || r.company === company; }).map(function (r) {
          var s = slabShape(r);
          var prow = pm[r.item_key];
          var art = comicArtFor(r);
          // cardId stays 0: the slab's Muse-side gameCards id is not
          // in the data layer, and nothing in the comics/Library
          // surfaces reads it — identity here is the cert match.
          s.cardId = 0; s.cardGame = "comics"; s.cardName = art ? art.title : slabCardName(r.display_name);
          s.cardPrinted = slabPrinted(r.display_name); s.cardSectionName = "Comics";
          s.cardImageUrl = art ? "./assets/" + art.cover : null;
          s.cardPrice = prow && prow.unit_value != null ? Number(prow.unit_value) : null;
          return s;
        });
        return { slabs: slabs };
      });
    },
    getgradedslab: function (args) {
      var id = args && args.id;
      return Promise.all([gradedSlabs(), items(), priceMap()]).then(function (res) {
        var r = res[0].filter(function (x) { return x.id === id; })[0];
        if (!r) return { slab: null, card: null };
        var ownQty = 0;
        res[1].forEach(function (x) { if (x.item_key === r.item_key) ownQty = x.qty; });
        var prow = res[2][r.item_key];
        var art = comicArtFor(r);
        return { slab: slabShape(r), card: { id: 0, game: "comics", name: art ? art.title : slabCardName(r.display_name),
          printed: slabPrinted(r.display_name), sectionName: "Comics", rarity: null, finish: null,
          imageUrl: art ? "./assets/" + art.cover : null, price: prow && prow.unit_value != null ? Number(prow.unit_value) : null,
          ownedQty: ownQty, ownedSealedQty: 0 } };
      });
    },
    findgradedslabbycert: function (args) {
      var company = args && args.company;
      var cert = String((args && args.cert) || "").replace(/\s+/g, "");
      return Promise.all([gradedSlabs(), items(), priceMap()]).then(function (res) {
        var r = res[0].filter(function (x) { return x.company === company && String(x.cert).replace(/\s+/g, "") === cert; })[0];
        if (!r) return { existing: null };
        var ownQty = 0;
        res[1].forEach(function (x) { if (x.item_key === r.item_key) ownQty = x.qty; });
        var prow = res[2][r.item_key];
        var art = comicArtFor(r);
        return { existing: { slab: slabShape(r), card: { id: 0, game: "comics", name: art ? art.title : slabCardName(r.display_name),
          printed: slabPrinted(r.display_name), sectionName: "Comics", rarity: null, finish: null,
          imageUrl: art ? "./assets/" + art.cover : null, price: prow && prow.unit_value != null ? Number(prow.unit_value) : null,
          tcgplayerId: null, priceSource: null, priceDate: null, ownedQty: ownQty, ownedSealedQty: 0 } } };
      });
    },
    getrecentlyadded: function () {
      // The live app's additions log (in-app adds recorded since the log
      // began) is not mirrored to Supabase, and export-seeded ownership
      // carries no add dates — the server itself never invents any, and
      // neither does the bridge. Honest serve: an empty rail.
      return Promise.resolve({ items: [] });
    },
    getwelcomestate: function () {
      // A signed-in user with no registry row and no device-bound
      // username is brand-new: the Welcome flow's register mode (the
      // live server's rule). A registration this device created
      // keeps needsWelcome until completeWelcome, like the server.
      // An established registry profile never owes the flow.
      var fresh = !ME.registered && !ME.username;
      return Promise.resolve({
        needsWelcome: fresh || welcomePending(ME.authId),
        mode: fresh ? "register" : "returning",
        username: ME.username || "", collectorCode: OWNER });
    },
    registercollector: function (args) {
      // The Welcome registration (live contract): re-check the name
      // against the registry, refuse a name another collector
      // holds, then write MY row into the registry (profiles) keyed
      // to my Auth account. When the write can't land (registry
      // policy), the registration still holds on this device — the
      // code + name are bound to my Auth id locally and
      // syncCollectorRegistry / later opens keep retrying the
      // publish — instead of failing a new user closed.
      var username = String((args && args.username) || "").trim();
      if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) {
        return Promise.resolve({ ok: false, error: "Use 3-20 letters, numbers, or underscores",
          username: null, collectorCode: null, vouchedByUsername: null });
      }
      return allProfiles().then(function (profs) {
        var taken = profs.some(function (r) {
          return r.collector_id !== OWNER
            && String(r.username).toLowerCase() === username.toLowerCase();
        });
        if (taken) {
          return { ok: false, error: "That username is already taken on the network.",
            username: null, collectorCode: null, vouchedByUsername: null };
        }
        var voucher = null;
        var presented = String((args && args.inviteCode) || "").trim().toUpperCase().replace(/\s+/g, "");
        if (/^VX-[A-Z0-9]{6}$/.test(presented)) {
          var hit = profs.filter(function (r) {
            return inviteCodeForCollector(r.collector_id) === presented;
          })[0];
          if (hit && hit.collector_id !== OWNER) {
            voucher = { collectorId: hit.collector_id, username: hit.username };
          }
        }
        ME.username = username;
        saveLocalIdentity(ME.authId, { code: OWNER, username: username });
        setWelcomePending(ME.authId, true);
        // Identity just changed ("" -> a registered name): every
        // cached identity-dependent result (collector id, welcome
        // state, profile) is stale from this moment.
        cache = {}; resultCache = {};
        return publishMyProfile(OWNER, username, ME.authId).then(function (landed) {
          if (landed) { ME.registered = true; cache = {}; }
          return { ok: true, error: null, username: username,
            collectorCode: OWNER,
            vouchedByUsername: voucher ? voucher.username : null };
        });
      });
    },
    completewelcome: function () {
      setWelcomePending(ME.authId, false);
      resultCache = {}; // the cached welcome state just changed
      return Promise.resolve({ ok: true });
    },
    signout: function () {
      // Clears the local Supabase session (and tells Supabase to end
      // it server-side, best effort). The Settings Sign Out control
      // reaches this through window.__vxSignOut, which also reloads
      // the app; the next data call then lands on the sign-in
      // screen. Device-local display prefs (Home tile order, Inbox
      // deletions) are per-device by design and stay.
      doSignOut();
      return Promise.resolve({ ok: true });
    },
    synccollectorregistry: function () {
      // Real handler now (it was a no-op while the bridge served a
      // single hard-coded owner): publish MY registry row when I
      // have a username, then read the roster back, mirroring the
      // live server's response. An unregistered profile publishes
      // nothing (the server's guarded-publish rule).
      var publish = ME.username
        ? publishMyProfile(OWNER, ME.username, ME.authId)
        : Promise.resolve(false);
      return publish.then(function (landed) {
        if (landed) ME.registered = true;
        return sb("profiles?select=collector_id,username,trust_score,created_at&order=created_at.asc")
          .then(function (rows) {
            return {
              registered: ME.registered,
              username: ME.username || "",
              collectorCode: OWNER,
              jarvisRegistered: rows.some(function (r) { return r.collector_id === "MC-JARVIS"; }),
              syncedAt: ME.registered ? new Date().toISOString() : null,
              members: rows.map(function (r) {
                return { collectorId: r.collector_id, username: r.username,
                  trustScore: r.trust_score, createdAt: r.created_at };
              })
            };
          });
      });
    },
    getcollectionvisibility: function () {
      // v1.130.10: serves the device-local arrangement when the user
      // has arranged tiles on this device (setCollectionOrder /
      // setCollectionHidden below); before any arrangement it serves
      // the server's own never-arranged defaults, exactly as before.
      return Promise.resolve({ hidden: resolvedHidden(), order: resolvedOrder() });
    },
    setcollectionorder: function (args) {
      // Device-local display pref (see the note above visStore):
      // persists the Home tile arrangement on this device.
      var order = (args && Array.isArray(args.order)) ? args.order : [];
      visStore.order = order.filter(function (k) { return TILE_KEYS.indexOf(k) >= 0; });
      saveVis();
      dropVisCache();
      return Promise.resolve({ ok: true, order: resolvedOrder() });
    },
    setcollectionhidden: function (args) {
      // Device-local display pref, same store as setCollectionOrder.
      var hidden = resolvedHidden();
      var c = args && args.collection;
      if (TILE_KEYS.indexOf(c) >= 0) {
        if (args.hidden) { if (hidden.indexOf(c) < 0) hidden.push(c); }
        else hidden = hidden.filter(function (k) { return k !== c; });
        visStore.hidden = hidden;
        saveVis();
        dropVisCache();
      }
      return Promise.resolve({ ok: true, hidden: resolvedHidden() });
    },
    getvalueprivacy: function () { return Promise.resolve({ hideValue: false }); },
    versionlivestamp: function () { return Promise.resolve({ wentLiveAt: null }); },
    getlibraryorder: function () { return Promise.resolve({ sections: [], entries: [] }); },
    getreorderprefs: function () { return Promise.resolve({ prefs: {} }); },
    getsectionintros: function () {
      // v1.138.0: reads the device-local intro store (see above) —
      // through 1.137.0 this served constants, so a hidden intro
      // always came back on the next read.
      return Promise.resolve({
        sealedIntroHidden: introHidden("sealed"),
        socialIntroHidden: introHidden("social"),
        homeIntroHidden: introHidden("home")
      });
    },
    setsectionintrohidden: function (args) {
      // v1.138.0: the handler was MISSING entirely — every Hide tap
      // was refused as an unknown action and the client showed
      // "cannot confirm the result. Reload to check." Mirrors the
      // live server's contract ({ section, hidden } -> { ok: true })
      // against the device-local store.
      var section = String((args && args.section) || "");
      if (INTRO_SECTIONS.indexOf(section) < 0) throw new Error("Unknown section.");
      introStore[section] = !!(args && args.hidden);
      saveIntros();
      dropIntroCache();
      return Promise.resolve({ ok: true });
    },
    // Library display picks: Anthony's saved choices live only in the
    // Muse-side collector profile — probed 2026-11-16, they are NOT in
    // Supabase profiles.prefs and NOT in any vx_documents doc, so the
    // data layer cannot serve them. {ids: null} is the live server's own
    // never-chosen answer, and the client then applies its documented
    // defaults (comics: his two signed comics; slabs: the first four of
    // listAllGradedSlabs, which the newest-first ordering fix now makes
    // the same four the live app shows). Serving bridge-computed ids
    // instead would present them in the picker as his SAVED choice,
    // which they are not — deliberately not done.
    getlibrarycomicdisplay: function () { return Promise.resolve({ ids: null }); },
    getlibraryslabcarddisplay: function () { return Promise.resolve({ ids: null }); },
    getforumroles: function () {
      // The role roster is empty on record (roles are owner-granted; none
      // have been granted).
      return Promise.resolve({ roles: [] });
    },
    checkusername: function (args) {
      var name = String((args && args.username) || "");
      if (!/^[A-Za-z0-9_]{3,20}$/.test(name)) {
        return Promise.resolve({ valid: false, available: false, reachable: true });
      }
      return Promise.all([profile(), allProfiles()]).then(function (res) {
        var me = res[0];
        if (me && name.toLowerCase() === String(me.username).toLowerCase()) {
          return { valid: true, available: true, reachable: true };
        }
        var taken = res[1].some(function (r) {
          return r.collector_id !== OWNER && String(r.username).toLowerCase() === name.toLowerCase();
        });
        return { valid: true, available: !taken, reachable: true };
      });
    },
    lookupcollector: function (args) {
      var needle = String((args && args.code) || "").trim().toLowerCase();
      return allProfiles().then(function (rows) {
        var hit = rows.filter(function (r) { return r.collector_id.toLowerCase() === needle; })[0]
          || rows.filter(function (r) { return String(r.username).toLowerCase() === needle; })[0]
          || rows.filter(function (r) { return String(r.username).toLowerCase() === needle.replace(/^@/, ""); })[0]
          || null;
        return { reachable: true, found: !!hit, isSelf: !!hit && hit.collector_id === OWNER,
          member: hit ? { collectorId: hit.collector_id, username: hit.username, trustScore: hit.trust_score, createdAt: hit.created_at } : null };
      });
    },
    getverifiedbadges: function () {
      // The server's own documented seeding: the owner (root) and the
      // built-in test friend (builtin) are the two launch-verified accounts.
      return allProfiles().then(function (rows) {
        var root = computeRootCode(rows);
        var badges = [];
        rows.forEach(function (r) {
          if (root && r.collector_id === root) badges.push({ collectorCode: r.collector_id, username: r.username, status: "verified", basis: "root", grantedAt: r.created_at });
          if (r.collector_id === "MC-JARVIS") badges.push({ collectorCode: r.collector_id, username: r.username, status: "verified", basis: "builtin", grantedAt: r.created_at });
        });
        return { badges: badges };
      });
    },
    getprofilesummary: function () {
      return Promise.all([profile(), allProfiles(), items(), priceMap(), catalogMaps(),
        sbVX("connections?select=collector_a,collector_b,status&limit=5000").catch(function () { return null; })
      ]).then(function (res) {
        var p = res[0], profs = res[1], rows = res[2], pm = res[3], maps = res[4], conns = res[5];
        var copies = rows.reduce(function (a, r) { return a + r.qty; }, 0);
        var sealedQty = rows.filter(function (r) { return r.kind === "sealed"; })
          .reduce(function (a, r) { return a + r.qty; }, 0);
        var ownsEnchanted = rows.some(function (r) {
          return r.kind === "card" && ((r.meta && r.meta.rarity === "Enchanted") || /\(Enchanted\)/.test(r.display_name));
        });
        var ownsIconic = rows.some(function (r) { return r.kind === "card" && r.meta && r.meta.rarity === "Iconic"; });
        var top = rows.filter(function (r) {
            return r.kind === "card" && r.item_key.indexOf("__scene__") < 0 && pm[r.item_key] && pm[r.item_key].unit_value != null;
          }).map(function (r) {
            var uid = r.meta && r.meta.uid ? r.meta.uid : uidOf(r.item_key);
            return { cardId: maps.byUid[uid] ? maps.byUid[uid].id : 0,
              name: r.display_name.replace(/ \((Regular|Cold Foil|Epic Foil|Enchanted)\)$/, ""),
              finish: (r.meta && r.meta.finish) || "", unitValue: Number(pm[r.item_key].unit_value) };
          }).sort(function (a, b) { return b.unitValue - a.unitValue; }).slice(0, 4);
        return handlers.getbinder().then(function (b) {
          var completed = b.groups.filter(function (g) { return g.total > 0 && g.owned >= g.total; })
            .map(function (g) { return g.name; });
          // Founder, the live server's rule: registered within 45
          // days of the registry's earliest profile.
          var founder = false;
          if (p && profs.length > 0) {
            var earliest = Math.min.apply(null, profs.map(function (x) { return Date.parse(x.created_at) || Infinity; }));
            var mineTime = Date.parse(p.created_at);
            founder = isFinite(mineTime) && isFinite(earliest)
              && mineTime - earliest <= 45 * 24 * 60 * 60 * 1000;
          }
          var confirmedConnections = Array.isArray(conns)
            ? conns.filter(function (c) {
                return c.status === "confirmed"
                  && (c.collector_a === OWNER || c.collector_b === OWNER);
              }).length
            : 0;
          return { joinedAt: p ? p.created_at : null, founder: founder, trustScore: p ? p.trust_score : 0,
            confirmedConnections: confirmedConnections,
            confirmedTrades: 0, totalItems: copies, completedSets: completed,
            ownsEnchanted: ownsEnchanted, ownsIconic: ownsIconic, sealedCount: sealedQty,
            registryReachable: true, topValuable: top };
        });
      });
    },
    getinbox: function () {
      return documents("inbox").then(function (docs) {
        var deleted = readInboxDeleted();
        var items = docs.map(function (d) {
          return { key: d.key, kind: d.kind, refId: d.refId, subject: d.subject, fromUsername: d.fromUsername,
            date: d.date, preview: d.preview, status: d.status,
            unreadCount: d.unreadCount || 0, unread: !!d.unread, notice: !!d.notice };
        }).filter(function (i) {
          // Device-local deletions (see readInboxDeleted): out
          // until newer activity than the deletion lands.
          var gone = deleted[i.kind + ":" + i.refId];
          return gone == null || String(i.date) > gone;
        }).sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
        return { items: items, totalUnread: items.filter(function (i) { return i.unread; }).length };
      });
    },
    deleteinboxitem: function (args) {
      // Per-user, like deleting an email (the live server's rule):
      // the order/trade/ticket/message itself is untouched; the
      // item leaves THIS Inbox until newer activity lands on it.
      var kind = String((args && args.kind) || "");
      var refId = Number(args && args.refId);
      if (!kind || !isFinite(refId)) {
        return Promise.resolve({ ok: false, error: "That message isn't in your Inbox." });
      }
      var store = readInboxDeleted();
      store[kind + ":" + refId] = new Date().toISOString();
      saveInboxDeleted(store);
      dropInboxCache();
      return Promise.resolve({ ok: true, error: null });
    },
    getadminstats: function () { return buildAdminStats(); },
    getadminstatssnapshot: function () {
      // The snapshot contract is "the last fully computed stats,
      // served fast". This build computes the same live payload
      // (its reads ride the cached loaders), so the snapshot IS a
      // full computation with its real as-of time — the dashboard
      // labels it as last-known while the live query lands behind
      // it, exactly as designed. Non-owners get the server's
      // withheld answer: no snapshot at all.
      if (!ME.isOwner) {
        return Promise.resolve({ isOwner: false, computedAt: null, stats: null });
      }
      return buildAdminStats().then(function (stats) {
        return { isOwner: true, computedAt: stats.computedAt, stats: stats };
      });
    },
    getmailmessage: function (args) {
      var id = args && args.id;
      return documents("mail").then(function (docs) {
        var d = docs.filter(function (x) { return String(x.id) === String(id); })[0];
        if (!d) return { found: false, subject: "", fromUsername: "", toUsername: "", date: "", body: "" };
        return { found: true, subject: d.subject || "", fromUsername: d.fromUsername || "",
          toUsername: d.toUsername || "", date: d.createdAt || "", body: d.body || "" };
      });
    },
    getmytickets: function () {
      return documents("ticket").then(function (docs) {
        var tickets = docs.map(function (d) {
          return { id: d.id, kind: d.kind, message: d.message, createdAt: d.createdAt, status: d.status,
            completedAt: d.completedAt != null ? d.completedAt : null,
            assignee: d.assignee != null ? d.assignee : null,
            photoUrl: d.photoUrl != null ? d.photoUrl : null };
        }).sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });
        return { tickets: tickets };
      });
    },
    getcashpurchases: function () {
      // vx_documents cash_order payloads are complete cashPurchaseView
      // objects captured from the live app — pass them through verbatim.
      return documents("cash_order").then(function (docs) {
        var purchases = docs.slice().sort(function (a, b) {
          return String(b.createdAt).localeCompare(String(a.createdAt));
        });
        var awaiting = purchases.filter(function (x) { return x.awaitingMyFeedback; }).length;
        return { purchases: purchases, gate: { blocked: awaiting > 0, awaitingCount: awaiting } };
      });
    },
    getforumhome: function (args) {
      var category = (args && args.category) || "";
      var sort = (args && args.sort) || "latest";
      var search = String((args && args.search) || "").toLowerCase();
      return documents("forum_post").then(function (docs) {
        var threads = docs.filter(function (d) {
          if (category && category !== "all" && d.category !== category) return false;
          if (search && String(d.title).toLowerCase().indexOf(search) < 0
            && String(d.authorUsername).toLowerCase().indexOf(search) < 0) return false;
          return true;
        });
        threads.sort(function (a, b) {
          if (sort === "new") return (b.createdAt || 0) - (a.createdAt || 0);
          if (sort === "top") return (b.replyCount || 0) - (a.replyCount || 0);
          return (b.lastActivityAt || 0) - (a.lastActivityAt || 0);
        });
        function view(d) {
          return { id: d.id, category: d.category, title: d.title, authorCode: d.authorCode,
            authorUsername: d.authorUsername, authorRole: d.authorRole || null,
            authorVerified: !!d.authorVerified, pinned: !!d.pinned, locked: !!d.locked,
            replyCount: d.replyCount || 0, createdAt: d.createdAt, lastActivityAt: d.lastActivityAt,
            lastPostBy: d.lastPostBy != null ? d.lastPostBy : null, unread: !!d.unread, mine: !!d.mine };
        }
        return { threads: threads.map(view),
          pinned: threads.filter(function (d) { return d.pinned; }).map(view),
          myRole: ME.isOwner ? "owner" : null, myCode: OWNER };
      });
    },
    getprofileitems: function (args) {
      var query = String((args && args.query) || "");
      var group = (args && args.group) || "all";
      var sort = (args && args.sort) || "value";
      var filter = (args && args.filter) || "all";
      return Promise.all([items(), priceMap(), catalogMaps(), sbVX("vx_decks?collector_id=eq." + OWNER + "&select=payload")]).then(function (res) {
        var rows = res[0], pm = res[1], maps = res[2], deckRows = res[3];
        var deckCopies = {};
        deckRows.forEach(function (r) {
          ((r.payload && r.payload.cards) || []).forEach(function (c) {
            deckCopies[c.cardId] = (deckCopies[c.cardId] || 0) + c.qty;
          });
        });
        var byUid = {};
        rows.forEach(function (r) {
          if (r.kind !== "card" || r.item_key.indexOf("__scene__") >= 0) return;
          var uid = r.meta && r.meta.uid ? r.meta.uid : uidOf(r.item_key);
          var fin = (r.meta && r.meta.finish) || "Regular";
          var u = byUid[uid] = byUid[uid] || { finishes: {}, rarity: r.meta ? r.meta.rarity : null, name: null, printed: null };
          u.finishes[fin] = (u.finishes[fin] || 0) + r.qty;
          if (!u.name) {
            var rec = maps.byUid[uid];
            u.name = rec ? rec.e.fullName : r.display_name.replace(/ \((Regular|Cold Foil|Epic Foil|Enchanted)\)$/, "");
            u.printed = rec ? rec.e.printed : (r.meta ? r.meta.number : null);
          }
        });
        var list = [];
        Object.keys(byUid).forEach(function (uid) {
          var u = byUid[uid];
          var rec = maps.byUid[uid];
          var cardId = rec ? rec.id : 0;
          var gname = rec ? groupInfo(groupOfEntry(rec.e)).name : "";
          // Tradeable copies replicate the server rule under Anthony's
          // recorded availability setting (BOTH hold-backs: keep one for
          // the master set + cards dedicated to decks). The setting itself
          // is not mirrored in Supabase; deck copies come from saved decks
          // (deck_box location rows are not mirrored).
          var trade = {};
          Object.keys(u.finishes).forEach(function (f) { trade[f] = Math.max(0, u.finishes[f] - 1); });
          var remaining = deckCopies[cardId] || 0;
          if (remaining > 0) {
            var order = Object.keys(u.finishes).sort(function (a, b) {
              return a === "Regular" ? -1 : b === "Regular" ? 1 : a.localeCompare(b);
            });
            order.forEach(function (f) {
              if (remaining <= 0) return;
              var take = Math.min(trade[f], remaining);
              trade[f] -= take; remaining -= take;
            });
          }
          Object.keys(u.finishes).forEach(function (f) {
            var prow = pm["card:" + uid + ":" + f];
            list.push({ key: "card:" + cardId + ":" + f, cardId: cardId, sealedName: null, name: u.name,
              groupName: gname, printed: u.printed, finish: f, rarity: u.rarity, qty: u.finishes[f],
              unitValue: prow && prow.unit_value != null ? Number(prow.unit_value) : null,
              tradeableQty: trade[f] });
          });
        });
        rows.forEach(function (r) {
          if (r.kind !== "sealed") return;
          var prow = pm[r.item_key];
          list.push({ key: "sealed:" + r.display_name, cardId: null, sealedName: r.display_name,
            name: r.display_name, groupName: r.meta ? (r.meta.set || "") : "", printed: null,
            finish: "Sealed", rarity: "Sealed", qty: r.qty,
            unitValue: prow && prow.unit_value != null ? Number(prow.unit_value) : null, tradeableQty: null });
        });
        // Server filterProfileItems semantics: name tokens as substrings
        // plus an optional collector-number token.
        var tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
        var numberToken = null;
        tokens.forEach(function (t) { if (!numberToken && /^\d+$/.test(t.replace(/^#/, ""))) numberToken = t; });
        var nameNeedle = tokens.filter(function (t) { return t !== numberToken; }).join(" ");
        var searched = list.filter(function (it) {
          if (filter === "cards" && it.cardId == null) return false;
          if (filter === "sealed" && it.sealedName == null) return false;
          if (filter === "foils" && (it.cardId == null || !/Foil|Enchanted/.test(it.finish))) return false;
          if (filter === "enchanteds" && it.rarity !== "Enchanted") return false;
          if (nameNeedle && it.name.toLowerCase().indexOf(nameNeedle) < 0) return false;
          if (numberToken) {
            var want = numberToken.replace(/^#/, "");
            var got = (it.printed || "").split("/")[0].trim();
            if (got !== want) return false;
          }
          return true;
        });
        var groups = [];
        searched.forEach(function (i) { if (groups.indexOf(i.groupName) < 0) groups.push(i.groupName); });
        groups.sort();
        var grouped = group === "all" ? searched : searched.filter(function (i) { return i.groupName === group; });
        var sorted = grouped.slice();
        if (sort === "name") sorted.sort(function (a, b) { return a.name.localeCompare(b.name); });
        else if (sort === "qty") sorted.sort(function (a, b) { return b.qty - a.qty || a.name.localeCompare(b.name); });
        else sorted.sort(function (a, b) { return (b.unitValue || 0) * b.qty - (a.unitValue || 0) * a.qty || a.name.localeCompare(b.name); });
        return { total: sorted.length, groups: groups, items: sorted.slice(0, 240) };
      });
    },
    exportcollection: function () {
      // Same scope as the server: binder cards + sealed (graded comics are
      // appended by the client itself from its bundled comics list).
      return Promise.all([items(), priceMap()]).then(function (res) {
        var pm = res[1], rows = [];
        res[0].forEach(function (r) {
          var p = pm[r.item_key];
          var uv = p && p.unit_value != null ? Number(p.unit_value) : null;
          var paid = r.unit_paid != null ? Number(r.unit_paid) : null;
          if (r.kind === "card") {
            if (r.item_key.indexOf("__scene__") >= 0) return;
            rows.push({ type: "Card",
              name: r.display_name.replace(/ \((Regular|Cold Foil|Epic Foil|Enchanted)\)$/, ""),
              setOrPublisher: (r.meta && r.meta.set) || "", number: (r.meta && r.meta.number) || "",
              finishOrLabel: (r.meta && r.meta.finish) || "Regular", rarity: (r.meta && r.meta.rarity) || "",
              qty: r.qty, unitValue: uv, unitPaid: paid, cert: "" });
          } else if (r.kind === "sealed") {
            rows.push({ type: "Sealed", name: r.display_name, setOrPublisher: (r.meta && r.meta.set) || "",
              number: "", finishOrLabel: "Sealed", rarity: "Sealed",
              qty: r.qty, unitValue: uv, unitPaid: paid, cert: "" });
          }
        });
        rows.sort(function (a, b) {
          return a.type.localeCompare(b.type) || a.setOrPublisher.localeCompare(b.setOrPublisher)
            || a.name.localeCompare(b.name) || a.finishOrLabel.localeCompare(b.finishOrLabel);
        });
        return { exportedAt: new Date().toISOString(), rows: rows };
      });
    },
  };

  // Telemetry / housekeeping actions that are safe to acknowledge as no-ops
  // in shadow mode (they never carried user data the UI depends on).
  var NOOP = { syncusagejournal: 1, ackadminmetric: 1, ackadminmetrics: 1, ackalladminmetrics: 1, dailybackupcheck: 1 };

  // ---- v1.130.6: handler-result cache with stale-while-revalidate --------
  // WHY: tab switching in the client fully unmounts/remounts each view
  // (<main key={view}>), and React Query's 30s staleTime means every
  // revisit past 30s refires the view's actions. The raw loaders below
  // were already promise-cached, but the HANDLER RESULTS were not: every
  // refetch re-ran the handler — getFinance re-scanned ~4,000 rows for
  // ~130-180ms of main-thread CPU per call, and getMyDecks /
  // getDisplayedDecks / getWatchlist / getPriceAlerts / getProfileItems
  // each made a fresh Supabase round trip (~100-190ms) on EVERY call.
  // Those costs land in the middle of the view-entry animation, which is
  // exactly the hesitation Anthony reported. Now: a repeat call within
  // the TTL returns the cached result immediately (0 network, ~0 CPU);
  // past the TTL it returns the stale result immediately AND refreshes
  // in the background, so the next visit is fresh. Shadow mode is
  // read-only and the live app is the writer of record, so a few
  // minutes of staleness is the right trade for instant tab switches.
  // Errors/refusals are never cached. Cleared on sign-in (above).
  var RESULT_TTL_MS = 5 * 60 * 1000;
  var resultCache = {};
  function runHandler(key, args) {
    var ck = key + "|" + JSON.stringify(args || {});
    var ent = resultCache[ck];
    var now = Date.now();
    if (ent && ent.has) {
      if (now - ent.t < RESULT_TTL_MS) return Promise.resolve(ent.v);
      // Stale: serve immediately, refresh once in the background.
      if (!ent.refreshing) {
        ent.refreshing = true;
        handlers[key](args || {}).then(function (v) {
          resultCache[ck] = { has: true, v: v, t: Date.now(), refreshing: false };
        }, function () {
          var e2 = resultCache[ck]; if (e2) e2.refreshing = false;
        });
      }
      return Promise.resolve(ent.v);
    }
    if (ent && ent.p) return ent.p; // concurrent identical call: share it
    var p = handlers[key](args || {}).then(function (v) {
      resultCache[ck] = { has: true, v: v, t: Date.now(), refreshing: false };
      return v;
    }, function (err) {
      delete resultCache[ck];
      throw err;
    });
    resultCache[ck] = { has: false, p: p, refreshing: false };
    return p;
  }

  // v1.138.0: REAL-TIME REGISTRY READS. The Admin roster (and the
  // other registry list reads) sat behind TWO caches: this
  // dispatcher's 5-minute result cache AND load()'s forever-cached
  // profiles / allitems promises — the loaders cache their promise
  // for the whole session, so even a cache-bypassing handler re-ran
  // on the same in-memory rows. When cheesemonger was deleted
  // server-side, Anthony's Admin page kept showing him through the
  // refresh button AND pull-down; only force-closing the app
  // cleared it. These actions now bypass the result cache entirely
  // and force the registry loaders fresh on EVERY call, so a
  // refresh always reflects the server as it is right now. The
  // audit surface: every handler whose payload is a registry list
  // (allProfiles / allItems consumers) is in this set; point
  // lookups (checkUsername, lookupCollector) keep the normal path —
  // they are not refreshable lists.
  var FRESH_REGISTRY_ACTIONS = {
    getadminstats: 1, getadminstatssnapshot: 1,
    getregistrymembers: 1, getsharingsettings: 1, getverifiedbadges: 1
  };
  function forceFreshRegistry() {
    // Dropping the cached promises makes the next allProfiles() /
    // allItems() call fetch from the network. (load() never caches
    // a rejection since 1.137.0, so a failed fresh fetch cannot
    // poison the session either.)
    cache.profiles = null;
    cache.allitems = null;
  }
  globalThis.__VX_FRESH_REGISTRY__ = {
    actions: FRESH_REGISTRY_ACTIONS,
    forceFreshRegistry: forceFreshRegistry
  };

  function dispatch(action, args) {
    // The client sends the server's exact camelCase action names
    // (getBinder, getSection, getCollectorId, ...). Handlers are keyed
    // lowercase, so the lookup MUST be case-insensitive — v1.130.0/1.130.1
    // looked the raw name up and every camelCase call missed.
    var raw = String(action || "");
    var key = raw.toLowerCase();
    if (NOOP[key]) return Promise.resolve({ ok: true });
    if (FRESH_REGISTRY_ACTIONS[key] && handlers[key]) {
      // Never served from the result cache, and the registry
      // loaders are forced fresh first — a refresh tap must show
      // real-time data (v1.138.0).
      return ensureIdentity().then(function () {
        forceFreshRegistry();
        return handlers[key](args || {});
      });
    }
    if ((key === "signout" || key === "adjustpocketcount") && handlers[key]) {
      // Never served from the result cache — signing out must
      // execute every time it is asked for, and a pocket write is
      // a delta against live data: serving a cached result would
      // silently swallow the tap (v1.135.0).
      return ensureIdentity().then(function () { return handlers[key](args || {}); });
    }
    if (handlers[key]) {
      // v1.133.0: EVERY data handler runs as the signed-in user.
      // Identity resolves first (prompting sign-in when there is no
      // session), so no handler can ever fall back to a default
      // collector's data again.
      return ensureIdentity().then(function () { return runHandler(key, args || {}); });
    }
    return Promise.reject(new Error("Standalone shadow build: '" + raw + "' is not available yet. Reads run on the Supabase data layer; changes still go in the main Vault X app for now."));
  }

  // ---- v1.130.6: background prefetch --------------------------------------
  // After the first successful dispatch (the app is open and loading its
  // home view), warm the shared loaders and pre-compute the two heaviest
  // tab payloads (binder + finance) into the result cache, off the tap
  // path. First visits to those tabs then render from cache too, not
  // just revisits. Browser-only; the Node parity harness never sees it.
  var prefetchDone = false;
  function prefetch() {
    if (prefetchDone) return;
    prefetchDone = true;
    setTimeout(function () {
      try {
        items(); prices(); catalog(); profile(); allProfiles();
        dispatch("getBinder", {});
        dispatch("getFinance", {});
        dispatch("getMyDecks", {});
        dispatch("getProfileSummary", {});
      } catch (e) {}
    }, 900);
  }
  if (typeof window !== "undefined") {
    var origDispatchForPrefetch = dispatch;
    dispatch = function (action, args) {
      var r = origDispatchForPrefetch(action, args);
      if (r && typeof r.then === "function") r.then(prefetch, prefetch);
      return r;
    };
  }

  var origFetch = (typeof globalThis !== "undefined" && globalThis.fetch) ? globalThis.fetch.bind(globalThis) : null;
  function isActionsCall(input, init) {
    try {
      var url = typeof input === "string" ? input : (input && input.url) || "";
      var method = (init && init.method) || (input && input.method) || "GET";
      return method.toUpperCase() === "POST" && /\/actions(\?.*)?$/.test(new URL(url, "https://localhost/").pathname + (new URL(url, "https://localhost/").search || ""));
    } catch (e) { return false; }
  }
  function patchedFetch(input, init) {
    if (isActionsCall(input, init)) {
      var bodyText = init && init.body;
      return Promise.resolve().then(function () {
        var body = typeof bodyText === "string" ? JSON.parse(bodyText) : {};
        return dispatch(body.action, body.args);
      }).then(function (data) {
        return new Response(JSON.stringify({ data: data }), { status: 200, headers: { "content-type": "application/json" } });
      }).catch(function (err) {
        return new Response(JSON.stringify({ error: String(err && err.message || err) }), { status: 200, headers: { "content-type": "application/json" } });
      });
    }
    return origFetch(input, init);
  }
  if (typeof window !== "undefined" && origFetch) {
    window.fetch = patchedFetch;
    globalThis.fetch = patchedFetch;
  }
  // ---- v1.133.0: sign out --------------------------------------------------
  // Settings' Sign Out control calls window.__vxSignOut (the same
  // bridge-global pattern as __vxCheckUpdates below): the session
  // is cleared locally, Supabase is told to end it server-side
  // (best effort — local clearing is what the next open sees), all
  // identity-keyed caches are dropped, and the app reloads so the
  // first data call lands on the sign-in screen.
  function doSignOut() {
    var t = authSession && authSession.access_token;
    saveSession(null);
    // v1.134.0: the signing-out owner's durable loader cache goes too.
    durableClearOwner(OWNER);
    ME = null; identityFlight = null; OWNER = null; ROOT_CODE = null;
    cache = {}; resultCache = {}; vxMode = null; vxAccessFlight = null; authFlight = null;
    if (t) {
      try {
        fetch(SB + "/auth/v1/logout", { method: "POST",
          headers: { apikey: KEY, Authorization: "Bearer " + t } })
          .catch(function () { /* local sign-out already done */ });
      } catch (e) { /* local sign-out already done */ }
    }
  }
  if (typeof window !== "undefined") {
    window.__vxSignOut = function () {
      doSignOut();
      if (typeof location !== "undefined") location.reload();
    };
  }

  // ---- v1.130.6: in-app update check --------------------------------------
  // The client's own update flow (fetchLatestBuild in App.tsx) detects a
  // newer SERVED WEB build by scanning the page it was served from; in
  // the APK the page is the bundled one, so it can never see an APK
  // release, and its "Update" button would only reload the same bundle.
  // The APK therefore checks a version manifest instead: apk/latest.json
  // in the public aruikis/Vault-X repo (raw.githubusercontent.com). On a
  // newer versionCode it shows an in-app prompt (same overlay language
  // as the sign-in prompt above) with the release notes; tapping Update
  // navigates to the manifest's apkUrl, which the native shell's
  // DownloadListener intercepts to download the APK and hand it to the
  // system package installer. Checks are throttled to once per 6h
  // (localStorage); "Later" snoozes that versionCode. Exposed as
  // window.__vxCheckUpdates() so a future client build can wire the
  // Settings update control straight to it.
  var UPD_THROTTLE_MS = 6 * 60 * 60 * 1000;
  function updStore(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function updSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function updEsc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function showUpdatePrompt(m) {
    if (typeof document === "undefined" || document.getElementById("vx-upd")) return;
    var notes = (m.notes || []).map(function (n) {
      return '<div style="font-size:12.5px;opacity:.85;line-height:1.45">• ' + updEsc(n) + "</div>";
    }).join("");
    var wrap = document.createElement("div");
    wrap.id = "vx-upd";
    wrap.style.cssText = "position:fixed;inset:0;background:rgba(4,6,12,.92);z-index:99998;display:flex;align-items:center;justify-content:center;font-family:system-ui";
    wrap.innerHTML = '<div style="background:#101623;border:1px solid #b08d57;border-radius:14px;padding:22px;width:min(330px,88vw);color:#e8e2d4">'
      + '<div style="font-size:17px;margin-bottom:6px">Vault X ' + updEsc(m.versionName || "") + " is available</div>"
      + '<div style="font-size:12.5px;opacity:.75;margin-bottom:10px">You are running ' + updEsc(BUILD_VERSION_NAME) + ". Updating keeps everything — your collection is in the cloud backup.</div>"
      + (notes ? '<div style="margin-bottom:14px">' + notes + "</div>" : "")
      + '<button id="vx-upd-go" style="width:100%;padding:11px;border:0;border-radius:8px;background:#b08d57;color:#12100a;font-weight:600;margin-bottom:8px">Update</button>'
      + '<button id="vx-upd-later" style="width:100%;padding:10px;border:1px solid #39415a;border-radius:8px;background:transparent;color:#e8e2d4">Later</button></div>';
    document.body.appendChild(wrap);
    wrap.querySelector("#vx-upd-go").addEventListener("click", function () {
      wrap.remove();
      window.location.href = m.apkUrl;
    });
    wrap.querySelector("#vx-upd-later").addEventListener("click", function () {
      updSet("vx_upd_snooze_code", String(m.versionCode));
      wrap.remove();
    });
  }
  function checkForUpdate(manual) {
    // Play variant: the sideload updater is disabled entirely (no
    // manifest fetch, no prompt). __vxCheckUpdates below still
    // resolves, with null = "no update", so the Settings control
    // answers "You're up to date" exactly as on the sideload build.
    if (!UPDATER_ENABLED) return Promise.resolve(null);
    if (typeof document === "undefined") return Promise.resolve(null);
    var last = Number(updStore("vx_upd_last_check") || 0);
    if (!manual && Date.now() - last < UPD_THROTTLE_MS) return Promise.resolve(null);
    updSet("vx_upd_last_check", String(Date.now()));
    var f = origFetch || (typeof fetch !== "undefined" ? fetch : null);
    if (!f) return Promise.resolve(null);
    return f(UPDATE_MANIFEST_URL, { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error("manifest " + r.status);
      return r.json();
    }).then(function (m) {
      if (!m || typeof m.versionCode !== "number" || m.versionCode <= BUILD_VERSION_CODE) return null;
      if (!m.apkUrl) return null;
      if (!manual && Number(updStore("vx_upd_snooze_code") || 0) === m.versionCode) return null;
      showUpdatePrompt(m);
      return m;
    }).catch(function () { return null; });
  }
  if (typeof window !== "undefined") {
    window.__vxCheckUpdates = function () { return checkForUpdate(true); };
    setTimeout(function () { checkForUpdate(false); }, 2500);
  }

  // ---- v1.136.0: Play builds drop the Settings update control ------------
  // The Settings "Check for Update" button is rendered by the shared
  // web bundle and wired to the client's own web-update flow (fetch
  // the served page, compare build markers, reload). In the Play
  // build that flow can never find anything — the bundle is fixed at
  // install and Play delivers the updates — so the control only ever
  // answered "You're up to date" or an error, and Anthony asked for
  // it gone (Nov 25, 2026). The bundle is shared with the live web
  // app, where the control DOES work, so the removal lives here, in
  // the Play bridge only: hideUpdateControl hides the button's row
  // (the button and its (i) companion) and the check-status lines
  // that belong to it, inside the Settings About section, whenever
  // they render. The version line and the go-live stamp stay. The
  // sideload flavor (UPDATER_ENABLED) keeps the control untouched.
  function hideUpdateControl() {
    if (UPDATER_ENABLED) return;
    if (typeof document === "undefined" || !document.querySelectorAll) return;
    var btns = document.querySelectorAll("button");
    for (var i = 0; i < btns.length; i++) {
      var t = (btns[i].textContent || "").replace(/\s+/g, " ").trim();
      if (t !== "Check for Update" && t.indexOf("Checking for updates") !== 0) continue;
      var row = btns[i].parentElement;
      if (row) row.style.display = "none";
      // The status lines the check writes live in the same bordered
      // block as the row (its parent container): the "You're up to
      // date" line, the couldn't-check error, and the
      // update-available panel — all carry role="status".
      var box = row && row.parentElement;
      if (!box || !box.querySelectorAll) continue;
      var sts = box.querySelectorAll("p, div");
      for (var j = 0; j < sts.length; j++) {
        var el = sts[j];
        if (!el.getAttribute || el.getAttribute("role") !== "status") continue;
        var tx = (el.textContent || "").replace(/\s+/g, " ").trim();
        if (tx.indexOf("You’re up to date") === 0 || tx.indexOf("You're up to date") === 0
          || tx.indexOf("Couldn’t check for updates") === 0 || tx.indexOf("Couldn't check for updates") === 0
          || tx.indexOf("Update available") === 0) {
          el.style.display = "none";
        }
      }
    }
  }
  if (!UPDATER_ENABLED && typeof document !== "undefined") {
    var updObserverOn = false;
    var updSweep = function () {
      hideUpdateControl();
      if (!updObserverOn && typeof MutationObserver !== "undefined"
        && document.body && document.body.parentElement) {
        updObserverOn = true;
        new MutationObserver(function () { hideUpdateControl(); })
          .observe(document.body, { childList: true, subtree: true });
      }
    };
    // Settings is a client-side route, so the control can render at
    // any time: the observer re-sweeps on DOM changes, and a slow
    // interval covers environments without MutationObserver.
    setInterval(updSweep, 2000);
    updSweep();
  }
  // Exposed for the Node parity harness (no effect in the WebView).
  globalThis.__VX_HIDE_UPDATE_CONTROL__ = hideUpdateControl;

  // ---- v1.138.0: BACK TRAP for collection sub-screens ----------------
  // The client's history discipline (Nov 4, 2026 "three-back rule")
  // makes main-flow navigation REPLACE the single app history entry
  // — including openSealedSectionFromProfile and its My Collection
  // siblings, which replace the entry with { mcView: <sub-view> }.
  // Reached from another section (Anthony: Profile → My Collection
  // → View All → Sealed), the entry beneath Sealed is therefore not
  // an app entry at all, and one hardware Back exits the app
  // instead of returning to the previous screen. This trap arms
  // when a replace lands on a collection sub-view from a different
  // view: it first PUSHES a copy of the entry being left, so the
  // stack becomes [..., previous entry, sub-view entry] and one
  // Back pops to the previous entry — the client's own central
  // popstate listener restores that view from its mcView, and any
  // overlay traps layered on it see their keys intact. It arms at
  // most once per chain (a popstate, or a replace back to a
  // non-sub-view, re-arms it), so tab-hopping cannot stack entries
  // without bound, and overlay windows (which push their own entry
  // and carry the same mcView through their replaces) never arm it.
  var VX_BACK_VIEWS = {
    sealed: 1, binder: 1, comics: 1, lego: 1, funko: 1, pokemon: 1,
    magic: 1, starwars: 1, sports: 1, tcg: 1, toppsau: 1,
    "au-disney": 1, "au-starwars": 1, "au-gpk": 1, "au-wwe": 1
  };
  function vxBackShouldArm(prevState, nextState, armed) {
    if (armed) return false;
    if (!nextState || typeof nextState.mcView !== "string") return false;
    if (!VX_BACK_VIEWS[nextState.mcView]) return false;
    if (!prevState || typeof prevState !== "object") return false;
    if (prevState.mcView === nextState.mcView) return false;
    // The entry being left must be an app entry: it carries a view
    // of its own, or an overlay window's lorcana* key (e.g. the
    // Profile window) — a bare/document entry is not armed on.
    if (typeof prevState.mcView === "string") return true;
    return Object.keys(prevState).some(function (k) { return k.indexOf("lorcana") === 0; });
  }
  var vxBackArmed = false;
  globalThis.__VX_BACK_TRAP__ = {
    views: VX_BACK_VIEWS,
    shouldArm: vxBackShouldArm,
    isArmed: function () { return vxBackArmed; }
  };

  // v1.139.0: exposed for the Node parity harness (no effect in the
  // WebView) — the load-guard internals the regression suite pins:
  // the whole-kind check, the remembered-owner registry, and the
  // load-outcome events ring.
  globalThis.__VX_LOAD_GUARD__ = {
    dropsWholeKind: dropsWholeKind,
    kindCounts: kindCounts,
    ownerEverNonEmpty: ownerEverNonEmpty,
    ownerEverResolved: ownerEverResolved,
    events: durableEventsGet,
    identityWasStored: identityWasStored
  };
  if (typeof window !== "undefined" && window.history
      && typeof window.history.replaceState === "function"
      && typeof window.history.pushState === "function") {
    try {
      var vxOrigReplaceState = window.history.replaceState.bind(window.history);
      var vxOrigPushState = window.history.pushState.bind(window.history);
      window.history.replaceState = function (state, title, url) {
        try {
          if (state && typeof state.mcView === "string" && !VX_BACK_VIEWS[state.mcView]) {
            vxBackArmed = false; // left the sub-views: chain over
          }
          if (vxBackShouldArm(window.history.state, state, vxBackArmed)) {
            vxOrigPushState(window.history.state, "");
            vxBackArmed = true;
          }
        } catch (e) { /* history unavailable: navigation proceeds untrapped */ }
        return vxOrigReplaceState(state, title, url);
      };
      window.addEventListener("popstate", function () { vxBackArmed = false; });
    } catch (e) { /* no trap in this environment */ }
  }

  // Exposed for the Node parity harness (no effect in the WebView).
  globalThis.__VX_DISPATCH__ = dispatch;
  // owner: the signed-in user's collector code once identity
  // resolves (v1.133.0 — no default owner exists at load time).
  globalThis.__VX_CONFIG__ = { supabase: SB, owner: null, mode: "shadow",
    versionCode: BUILD_VERSION_CODE, versionName: BUILD_VERSION_NAME,
    flavor: BUILD_FLAVOR, updaterEnabled: UPDATER_ENABLED };
})();
