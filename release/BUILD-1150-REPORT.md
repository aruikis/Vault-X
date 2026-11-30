# Vault X — Load-Guard Fix Build Report (v1.139.0 / versionCode 1150)

Date: Nov 30, 2026. Builder: Jarvis subagent, under Anthony's explicit
approval in the main chat (Nov 30, 2026, 7:31 AM CT). This build
carries the fix for the Nov 30, 2026 morning zeroing; the
authoritative diagnosis is
`diag/1137-morning-zero-diagnosis-2026-11-30.md`, and its §6 scope is
what was implemented — nothing more.
**Deliverable: `~/workspace/vault-x-apk/release/Vault-X-1.139.0.aab`**
— **3,402,691,548 bytes**, versionName **1.139.0**, versionCode
**1150**, package `com.aruikis.vaultx`.
SHA-256: `d4d66400f8aab68a24536cf0b2778b44aa97616ed260825c90304054341b00cc`
Signer: release keystore, alias `vaultx-release` (same cert as the
1.130.1–1.138.0 lineage; `jarsigner -verify` → "jar verified").

**STATUS: NOT UPLOADED TO PLAY — deliberately.** The 1.138.0 publish
was still in flight in a separate session when this build was made;
1.139.0 publishing happens after, coordinated by the main agent. The
bundle is built, verified, and staged for the standing publish
process: the AAB is split into 7 pieces in Anthony's Google Drive
Downloads folder (all 7 checksum-verified against Drive's own MD5s,
see Staging), and the one remaining Anthony step is his single
Terminal join paste on the M4 from `transfer/join-line-1139.txt`.
Nothing was installed on any phone; no live Supabase data was
modified (the only live calls were read-only GETs).
Builder-reported only — Anthony has not confirmed anything
on-device. His acceptance tests for this build are in
`release/RELEASE-1139-NOTES.md`.

**The baseball brand-pill spacing is again NOT active in this
build** — it is a web-bundle layout change and a bridge/repack build
cannot change the shipped bundle's layout code. The source edit
stands in `Vault-X/client/src/sports.tsx` (gap-3, px-5 py-2.5) and
rides the next bundle rebuild through the artifact builder. It did
not block or dilute this fix.

## The bug (proven, from the diagnosis)

On Nov 30, 2026 morning, 1.137.0 — which had passed acceptance the
night before at $8,159.81 — opened to a total stuck at $6,618.72,
all Lorcana set progression at zero, the profile photo gone, the
Library broken. $6,618.72 decomposes exactly: $4,648.72 finance
snapshot (unchanged) + $1,970 comics constant + **$0 Lego**. The
phone had adopted an EMPTY items set: 1.137.0's two-agreeing-walks
shrink guard adopts empty because empty trivially agrees with
itself, and the no-durable first-load path adopted empty in a
single walk. Server data was never lost (verified live, below).
1.138.0 did not fix it — its `loadDurable` is byte-identical to
1.137.0's. What made the phone's walks return empty overnight is
NOT proven; the diagnosis ranks three candidates (two agreeing
empty walks; an identity hiccup minting a new code whose walks are
legitimately empty, with the sweep deleting the real owner's
durable; durable eviction plus one empty first load). This build
closes all three doors.

## What changed (layered on the 1.138.0 build)

Bridge changes are in `bridge/vaultx-bridge.js` (packaged copy:
`manual/play/vaultx-bridge-1150.js`, byte-identical to the master
except the two baked version constants, 1150 / "1.139.0"). Every
1.138.0 change is preserved untouched (the parity suites re-pass —
see Tests). All changes are in the durable loader, the identity
resolution, and the durable sweep — no handler or UI changes.

1. **Empty is never adoptable (diagnosis §6.1).** In `loadDurable`'s
   stale path, a refresh whose row count is 0 against a non-empty
   durable is rejected outright — before the shrink-candidate
   logic — the candidate slot is cleared, a `reject-empty` event is
   recorded, the durable keeps serving, and nothing is persisted.
   Two (or ten) agreeing empty walks now change nothing.

2. **Whole-kind disappearance is a load failure (§6.2).** A refresh
   that drops an entire kind present in the durable (all `card`
   rows, all `game` rows, …) while other kinds remain is rejected
   the same way (`reject-kind-loss` event naming the kind), on both
   walks — the two-agree rule no longer applies to it. Partial
   shrinks keep the 1.137.0 discipline exactly: first walk records
   the candidate, a second agreeing walk adopts (genuine removals
   still land — regression-tested), a disagreeing walk discards
   the candidate.

3. **The first-load path is guarded too, and loads leave a trail
   (§6.3).** A first load (no durable) that comes back empty is
   never persisted when the device carries any trace of a prior
   collection for that owner — a recorded shrink candidate, a
   load-outcome events history, or (for items) the owners registry
   (§6.4) remembering a non-empty collection. Such a load is
   retried once after 400 ms; if it is still empty it is served
   for that session only and kept out of durable (`empty-retry` /
   `empty-kept-out` events). With no traces at all, behavior is
   exactly as before: a genuinely new collector starts empty and
   that empty is persisted. Every durable load outcome — first-load
   adoptions, refresh adoptions, shrink candidates, confirmed
   shrinks, both rejections, refresh errors — is recorded in a
   per-owner events ring (`vx_dcache_v1:<owner>:<name>:events`,
   last 20 entries), so a recurrence is diagnosable from data.

4. **Identity hardening (§6.4).** Three changes in
   `ensureIdentity` / `saveLocalIdentity` / the sweep:
   - A null `fetchProfileByAuth` result (its errors are swallowed
     to null by design) now falls back to the auth-linked row of
     the registry list fetched in the same breath before any
     minting is considered.
   - The mint branch is refused when an identity was ever stored
     for that auth id: `saveLocalIdentity` now also writes a
     per-auth seen marker (`vx_identity_v1:seen:<authId>`, which
     survives loss of the local-identity entry itself), and a seen
     auth id that resolves to no profile fails the load with a
     clear error ("Vault X could not load your profile just now —
     check your connection and reopen the app.") instead of
     minting a second identity.
   - Before minting, `ownerEverMark(code, false)` runs ahead of
     `durableSweep(code)`, so a fresh code starts life resolved
     but never-yet-non-empty. The sweep itself now protects every
     durable entry of any owner the new owners registry
     (`vx_dcache_owners_v1`) remembers as ever non-empty on this
     device. The protection lapses only under the diagnosis's own
     rule: once a DIFFERENT owner completes a successful non-empty
     items load (adoption, first load, or on-device write),
     `durableSweepLoaded` supersedes the old owner's cache — the
     1.134.0 owner-change hygiene, deferred to the moment a real
     load proves the new owner genuine. A hiccup, whose walks are
     empty by construction, can never trigger it. Explicit
     sign-out (`durableClearOwner`) is unchanged, and its sweep
     now also removes the owner's `:events` keys. Key isolation is
     unchanged throughout: no session ever READS another owner's
     durable rows.

5. **Settings version marker.** As in 1.138.0, the repack rewrites
   the web bundle's one embedded build-marker string —
   `mycollectibles-build-v1.138.0` → `mycollectibles-build-v1.139.0`
   (same byte length, exactly one occurrence asserted; the bundle's
   changelog history key `"1.133.0":` asserted untouched) — so
   Settings reads 1.139.0.

## Tests

Baseline (untouched 1.138.0 bridge) and after, same suites:

- `parity-nav-regression.mjs` — **9 passed, 0 failed** (baseline 9/9).
- `parity-prices.mjs` — **18 passed, 0 failed** (baseline 18/18).
- `parity-pockets.mjs` — **43 passed, 0 failed** (baseline 43/43).
- `parity-identity.mjs owner` — **14 passed, 0 failed** (baseline 14/14).
- `parity-identity.mjs newbie` — **26 passed, 0 failed** (baseline 26/26).
- `parity-perf.mjs` — **17 passed, 0 failed** (baseline 17/17). One
  check initially failed against the first cut of the sweep
  protection — it pins the 1.134.0 owner-change sweep — which is
  what drove the protection to be implemented with the diagnosis's
  own lapse rule (a genuine non-empty load supersedes) rather than
  as a permanent keep; the suite then passes unmodified.
- Standing total before this build: **157 checks, all passing** —
  re-passed unchanged after the edits.
- **NEW standing suite `parity-1139.mjs` — 52 passed, 0 failed:**
  a fresh-bridge-import-per-session harness over one shared
  localStorage, with a mutable mocked backend and fixtures built
  on the diagnosis's decomposition (17 rows / 27 copies; Lego rows
  priced 100/200/300/400 summing to a $1,000 Lego value over a
  $4,648.72 finance snapshot). Scenarios: S0 healthy first load
  (full set persisted, adoption event recorded); **E1** two
  agreeing EMPTY walks — durable never wiped, no shrink candidate,
  `reject-empty` recorded, Lego value and binder progression
  intact, then a healthy refresh lands; **K1** whole-kind (game)
  loss rejected on both walks with `reject-kind-loss` naming the
  kind; **P1** partial shrink (2 cards) — candidate on walk 1,
  adopted on the agreeing walk 2 (genuine removal still works);
  R2 larger refresh adopted in one walk; **E2** first-load empty
  with a seeded shrink-candidate trace — retried, never persisted,
  next open recovers the full set; **E2b** a trace-free first load
  still starts (and persists) empty, as a fresh install must;
  **E3a** profile fetch failing (500) with the profile present in
  the same-breath registry list — identity recovered, NO code
  minted, full collection served; **E3b** profile fetch failing
  with the profile row unlinked and a seen marker present — the
  load fails with the clear error instead of minting; **E3c** a
  hiccup-shaped resolution (different code, empty walks) leaves
  the real owner's durable intact; **E3e** a genuine second user
  with a real non-empty load supersedes the old cache, and the
  owner re-downloads the full set afterwards (nothing lost); U
  unit pins on the `__VX_LOAD_GUARD__` harness export.
- **The new suite pins the bug:** run against the untouched
  1.138.0 bridge it fails **24 checks**, in exactly the diagnosed
  ways — the agreeing empty walks wipe the durable to 0, the
  first-load empty is persisted (cementing the wipe), a new code
  (`MC-8RWH-99BA`) is minted in E3a, and the sweep deletes the
  real owner's durable in E3c.
- **Grand total after: 209 checks, all passing.**
- **Live read-only parity** (real Supabase, the app's exact items
  path, GET only), run before AND after the build with identical
  results: **4,123 rows, 10,030 copies** on the app items path
  (card 4,093/10,000; comic 8; game 6 — all 4 Lego rows present:
  game:64974, 65280, 65858, 65858:sealed; sealed 16), and **7,155
  rows** in registry terms (all kinds, Anthony's rows) — two
  different views of the same untouched data, reported as
  measured. Profiles on the server: exactly ARuikis
  (MC-XFU8-Z5WD) and Jarvis (Test) (MC-JARVIS). No live writes of
  any kind.

## Pipeline (as run)

1. Bridge edited in `bridge/vaultx-bridge.js` (pre-change backup:
   `bridge/vaultx-bridge.js.v1.138.0.bak`); `node --check` clean.
   Full suite run before (baseline) and after the edits.
2. Stamped copy `manual/play/vaultx-bridge-1150.js` created from
   the master (diff-verified: only the two version constant lines).
3. `manual/play/repack-play-1150.py` (from the 1149 template):
   rebuilt the intermediate from `unsigned-play-1.138.0.apk` —
   bridge swapped, manifest versionCode 1149→1150, versionName
   "1.138.0"→"1.139.0", the bundle build-marker string rewritten
   (see item 5), REQUEST_INSTALL_PACKAGES asserted absent, dex
   asserted identical to the fixed `dexout-1141` dex, plus new
   asserts for the 1.139.0 markers (`reject-empty`,
   `reject-kind-loss`, `empty-kept-out`, `vx_dcache_owners_v1`,
   `__VX_LOAD_GUARD__`, `identityWasStored`, `durableSweepLoaded`)
   alongside all prior-version markers.
4. `aapt2 convert --output-format proto` (build-tools 36.0.0) →
   `manual/play/proto-play-1150.apk`.
5. `manual/play/finish_aab_1150.py` (bundletool 1.18.1
   build-bundle; base rebuilt from the 1150 proto, the three
   artwork pack modules reused byte-for-byte from the shipped
   build), signed in place with the release keystore.

## Verification (all against the final AAB)

- `jarsigner -verify` → **jar verified** (release cert; the usual
  self-signed / no-timestamp warnings, same as every prior build).
- bundletool `dump manifest` → versionCode **1150**, versionName
  **1.139.0**, package `com.aruikis.vaultx`.
- AAB's `base/assets/public/vaultx-bridge.js` is byte-identical
  (md5 b4ae42c934b8ccacebff8f692eadd942) to
  `manual/play/vaultx-bridge-1150.js`.
- AAB's bundle `index-r060zyd2.js`: new marker
  `mycollectibles-build-v1.139.0` ×1, old marker ×0, changelog
  history key `"1.133.0":` still present ×1.
- **Full-archive diff vs Vault-X-1.138.0.aab** (86,983 entries both,
  name sets identical): only 6 entries differ —
  `base/assets/public/vaultx-bridge.js`,
  `base/manifest/AndroidManifest.xml`,
  `base/assets/public/assets/index-r060zyd2.js` (the marker
  rewrite), and the 3 META-INF signature files. All artwork files,
  the dex, the artmap, and the catalog are CRC-identical.

## Staging for publish (standing process)

- The AAB was split into 7 pieces of 500,000,000 bytes (last piece
  402,691,548) in `transfer/chunks500-1139/`
  (`Vault-X-1.139.0.aab.part-00` … `part-06`). Concatenating the
  pieces reproduces the AAB SHA-256 exactly (verified locally).
- All 7 pieces were uploaded to Anthony's Google Drive **Downloads**
  folder (the folder that syncs to the M4) and **checksum-verified
  against Drive's own MD5 for each file — all 7 match**:
  part-00 513bbf41…, part-01 f168e21e…, part-02 abce9bc2…,
  part-03 d5a759bf…, part-04 e5aae5d8…, part-05 e980c301…,
  part-06 72de4bb7… (full values in the session record).
- Join line for Anthony: **`transfer/join-line-1139.txt`** — the
  PRIMARY line is the ~/Downloads explicit-file-list version (no
  glob/bracket patterns): on the M4 the Drive CloudStorage path
  does not exist and the pieces land in ~/Downloads directly, as
  confirmed with the 1.138.0 staging.
- **The ONE remaining Anthony step (when the main agent calls for
  it — after the 1.138.0 publish settles):** on the M4, paste the
  join line from `join-line-1139.txt` into Terminal once. It joins
  the 7 pieces into `~/Downloads/Vault-X-1.139.0.aab` and prints
  its SHA-256, which must read
  **d4d66400f8aab68a24536cf0b2778b44aa97616ed260825c90304054341b00cc**.
  After that, the Play Console upload and release are Jarvis's, in
  the main session. Nothing has been uploaded to Play for 1.139.0.

## GitHub

Source pushed to **aruikis/Vault-X**, branch `main`, per Anthony's
standing rule (verified live after the push):
- The bridge (`bridge/vaultx-bridge.js`), the new standing suite
  (`bridge/parity-1139.mjs`), the stamped packaged bridge
  (`manual/play/vaultx-bridge-1150.js`), the pipeline scripts
  (`manual/play/repack-play-1150.py`, `manual/play/finish_aab_1150.py`),
  the release notes (`release/RELEASE-1139-NOTES.md`), and this
  build report. (Commit hashes are recorded in the session record.)

## Bridge regions touched (vs the 1.138.0 master)

1. Header comment: v1.139.0 changelog block appended after the
   v1.138.0 block (scope, guards, events ring, identity hardening,
   baseball note carried).
2. `saveLocalIdentity`: also writes the per-auth seen marker
   `vx_identity_v1:seen:<authId>`; new `identityWasStored(authId)`
   helper next to it.
3. `ensureIdentity`: null profile lookup falls back to the
   same-breath registry list's auth-linked row; the mint branch
   refuses (clear error) when `identityWasStored(authId)`, and
   calls `ownerEverMark(code, false)` before `durableSweep(code)`.
4. Durable section: `durableClearOwner` also removes `:events`
   keys; `durableSweep` protects every durable entry of owners
   with `ownerEverNonEmpty`; new `durableSweepLoaded` (post-load
   supersede); new OWNERS registry (`vx_dcache_owners_v1`:
   `ownerEverMark` / `ownerEverNonEmpty` / `ownerEverResolved`);
   new events ring (`durableEventsGet` / `durableEvent`); new
   `kindCounts` / `dropsWholeKind` helpers.
5. `loadDurable`: stale path — empty refresh rejected
   (`reject-empty`), whole-kind loss rejected (`reject-kind-loss`),
   adoptions and confirmed shrinks and candidates recorded as
   events, refresh rejections recorded as `error` events; first
   load — trace-gated empty handling (`hasTrace`: shrink
   candidate, events history, or items owners-registry memory),
   one 400 ms retry, never persisted (`empty-retry` /
   `empty-kept-out`), `persistFirst` records the adoption.
6. `refreshAfterItemWrite`: non-empty writes mark the owner
   ever-non-empty and run the post-load supersede.
7. Harness export `__VX_LOAD_GUARD__` (unit pins for the suite).

No client source was changed in this build. The baseball pill
spacing remains a client-source-only edit awaiting the next bundle
rebuild, as documented above and in the release notes.
