# Vault X — Price-Load Integrity + Settings Cleanup Build Report (v1.136.0 / versionCode 1147)

Date: Nov 26, 2026. Builder: Jarvis subagent, under Anthony's explicit
direction in the main chat (Nov 26, 2026: build 1.136.0 now, and
upload it to the Play Store when done — the upload follows his join
paste, see Staging below).
**Deliverable: `~/workspace/vault-x-apk/release/Vault-X-1.136.0.aab`**
— **3,402,680,282 bytes**, versionName **1.136.0**, versionCode **1147**,
package `com.aruikis.vaultx`.
SHA-256: `709b8678712f1e35c27237bef5ad4f381a68b5a46e23466d29c21ca9fd86ee34`
Signer: release keystore, alias `vaultx-release` (same cert as the
1.130.1–1.135.0 lineage; `jarsigner -verify` → "jar verified").

**STATUS: NOT UPLOADED TO PLAY.** The bundle is built, verified, and
staged for the standing publish process: the AAB is split into 7
pieces in Anthony's Google Drive Downloads folder (all 7 checksum-
verified, see Staging), and the one remaining Anthony step is his
single Terminal join paste on the M4. The Play Console upload happens
in the main session right after the join. Nothing was installed on
any phone; no live Supabase data was modified (the only live calls
were read-only). Builder-reported only — Anthony has not confirmed
anything on-device. His acceptance test for this build: open the
app, note the total, use other apps ~10 minutes, come back — the
total must not move.

## What changed (bridge only; layered on the 1.135.0 build)

All changes are in `bridge/vaultx-bridge.js` (packaged copy:
`manual/play/vaultx-bridge-1147.js`, byte-identical to the master
except the two baked version constants, 1147 / "1.136.0"). Every
v1.134.0 speed change and v1.135.0 pocket change is preserved
untouched (the parity suites re-pass against this bridge — see
Tests).

1. **Completeness check in `paginateAll`** (fix 2a) — the paginator
   used to trust any 200 response: a page that came back truncated,
   or a first page short against its own count, silently ended the
   load and the missing tail rows were treated as $0. Now, whenever
   the server reported a `count=exact` total, the assembled rows are
   validated against it: a short assembly triggers ONE full serial
   re-walk, and if that is still short of the count the server
   itself reported, the load **rejects** with
   `incomplete paginated load: got X of Y rows` instead of passing.
   Callers keep their last-known rows rather than a truncated set.
   When no count header exists (older PostgREST, proxies), behavior
   is exactly the pre-1.136.0 serial walk. The check covers both big
   loaders (collection_items and vx_item_prices share the paginator).
2. **Cache guard in `loadDurable`** (fix 2b) — a background prices
   refresh used to replace the persisted rows wholesale, so one
   short load poisoned the on-device cache and the wrong total
   stuck. A prices refresh now merges OVER the persisted rows by
   item_key (`unionPriceRows`: fresh values win per key, rows are
   never dropped), so the persisted prices set only ever gains or
   updates rows — a short load can no longer poison it. Items loads
   are unchanged (they are protected by the completeness check, and
   their row count legitimately shrinks when Anthony removes a card).
3. **Last-known fallback in `priceMap`** (fix 2c) — the price map
   behind getFinance / getGameOwnedItems / the slab and portfolio
   handlers is now built over the last-known persisted prices with
   the freshly loaded rows on top. An owned item whose price row is
   missing from a fresh load keeps its last-known value instead of
   silently counting as $0 — the Lego rows in the resume bug are
   exactly this case.
4. **Settings "Check for Update" button removed in the Play build**
   (fix 1) — the button is rendered by the shared web bundle and
   wired to the client's web-update flow, which can never find
   anything in a Play install (the bundle is fixed at install; Play
   delivers updates). The bundle is shared with the live web app,
   where the control DOES work, so the removal lives in the Play
   bridge: `hideUpdateControl` hides the button's row (the button
   and its (i) companion) and the check-status lines that belong to
   it ("You're up to date", the couldn't-check error, the
   update-available panel) inside the Settings About section,
   whenever they render — a MutationObserver re-sweeps on DOM
   changes, with a slow interval as backstop. The version line and
   the go-live stamp stay. The sideload flavor keeps the control
   (`hideUpdateControl` no-ops when UPDATER_ENABLED), and
   `window.__vxCheckUpdates` still resolves null in Play, exactly
   as before. The function is exposed to the Node harness as
   `globalThis.__VX_HIDE_UPDATE_CONTROL__`.

The documented open caveat is unchanged: the exact server-side
trigger of the short load was not proven (closing it needs one look
at the price table as Anthony's signed-in user — the anon key reads
0 rows from vx_item_prices under RLS, verified again today). The
three layers above make the total hold regardless of which trigger
fires. Separately, the server price snapshot is still from Nov 13,
2026 — neither total reflects current market prices until a reprice
runs. That is a server-side item, untouched by this build.

## Test results (exact)

Baselines were captured BEFORE the change, against the untouched
1.135.0 bridge; post-change runs after. **118 checks, all passing.**

- `parity-prices.mjs` (NEW, written for this fix; fully mocked
  backend, 2,500-row prices table with the 4 Lego rows at the tail,
  exactly the real table's sort shape) — **18 passed, 0 failed**:
  - A prices page truncated once (200, half the page, true total in
    the header): the paginator re-walks from page 0 and the load
    resolves complete — binder value $40 exact, **Lego value $1,000
    exact** (tail rows survived), durable prices persisted at the
    full 2,500 rows.
  - Resume scenario: device holds the good persisted set; the
    server then serves a count-consistent SMALLER set (cards
    repriced $2 → $3, Lego rows absent). Cold open serves the
    last-known Lego value ($1,000); after the background refresh
    lands, fresh card values win (binder $40 → $60) and the **Lego
    value is still $1,000, not $0**; the persisted set still
    contains all 4 Lego rows; the Lego shelf (getGameOwnedItems)
    returns all 4 items priced (100/200/300/400).
  - A load short on every attempt **rejects** with "incomplete
    paginated load" and persists NOTHING to the durable cache.
  - Settings control: with a stub DOM of the About section,
    `hideUpdateControl` hides the Check for Update row and the
    up-to-date status line, and leaves the go-live stamp line and
    an unrelated button visible; config confirms the Play flavor's
    updater is disabled.
- `parity-pockets.mjs` — **43 passed, 0 failed** (baseline 43/43).
- `parity-identity.mjs owner` — **14 passed, 0 failed** (baseline 14/14).
- `parity-identity.mjs newbie` — **26 passed, 0 failed** (baseline 26/26).
- `parity-perf.mjs` — **17 passed, 0 failed** (baseline 17/17): the
  speed fix is intact — parallel pagination offsets, concurrency,
  durable-cache SWR, single-flight refresh, owner isolation,
  sign-out sweep all re-verified against the new paginator.
- **Live read-only parity** (real Supabase, the app's exact items
  path, GET only): **4,123 rows, 10,030 copies** — the Nov 23
  baseline was 4,117 rows / 10,024 copies; the +6/+6 is Anthony's
  own Nov 25 card additions, and the server count header matches
  the walked total exactly. No live writes of any kind.
- `parity-play.mjs` — 4 config checks PASS, then stops at the first
  dispatch with the sign-in-required error, **identical to its
  pre-change baseline** (the harness predates the 1.133.0 identity
  gate and has no session in Node; pre-existing, not a regression).
- `parity-test.mjs` (live) — same pre-existing baseline behavior;
  its data assertions are covered by the live items parity above
  and the mocked suites.

## Pipeline (as run)

1. Bridge edited in `bridge/vaultx-bridge.js` (pre-change backup:
   `bridge/vaultx-bridge.js.v1.135.0.bak`); `node --check` clean.
   Full suite run before (baseline) and after the edits.
2. Stamped copy `manual/play/vaultx-bridge-1147.js` created from the
   master (diff-verified: only the two version constant lines).
3. `manual/play/repack-play-1147.py` (from the 1146 template):
   rebuilt the intermediate from `unsigned-play-1.135.0.apk` —
   bridge swapped, manifest versionCode 1146→1147, versionName
   "1.135.0"→"1.136.0", REQUEST_INSTALL_PACKAGES asserted absent,
   dex asserted identical to the fixed `dexout-1141` dex, plus new
   asserts for the 1.136.0 markers (incomplete-load guard,
   unionPriceRows, hideUpdateControl).
4. `aapt2 convert --output-format proto` (build-tools 36.0.0) →
   `manual/play/proto-play-1147.apk`.
5. `manual/play/finish_aab_1147.py` (bundletool 1.18.1
   build-bundle; base rebuilt from the 1147 proto, the three
   artwork pack modules reused byte-for-byte from the shipped
   build), signed in place with the release keystore.

## Verification (all against the final AAB)

- `jarsigner -verify` → **jar verified** (release cert; the usual
  self-signed / no-timestamp warnings, same as every prior build).
  One mid-build read caught the file while signing was still in
  flight and reported it unsigned with a different size — the
  finished file was re-verified end to end afterwards (stat,
  SHA-256, jarsigner, manifest dump, archive diff all consistent,
  and the finish script's own final hash matches the file).
- bundletool `dump manifest` → versionCode **1147**, versionName
  **1.136.0**, package `com.aruikis.vaultx`.
- AAB's `base/assets/public/vaultx-bridge.js` is byte-identical
  (md5 ffec92ff9eb6fbf822e0ceaa61f21582) to
  `manual/play/vaultx-bridge-1147.js`.
- **Full-archive diff vs Vault-X-1.135.0.aab** (86,983 entries
  both, name sets identical): only 5 entries differ —
  `base/assets/public/vaultx-bridge.js`,
  `base/manifest/AndroidManifest.xml`, and the 3 META-INF
  signature files. All artwork files, the dex, the web bundle,
  the artmap, and the catalog are CRC-identical.

## Staging for publish (standing process)

- The AAB was split into 7 pieces of 500,000,000 bytes (last piece
  402,680,282) in `transfer/chunks500-1136/`
  (`Vault-X-1.136.0.aab.part-00` … `part-06`). Concatenating the
  pieces reproduces the AAB SHA-256 exactly (verified locally).
- All 7 pieces were uploaded to Anthony's Google Drive **Downloads**
  folder (the folder that syncs to the M4) and **checksum-verified
  against Drive's own MD5 for each file — all 7 match**:
  part-00 bdf859e2…, part-01 dee96f00…, part-02 354e4805…,
  part-03 a6cc966e…, part-04 4d988ad8…, part-05 5db9fb75…,
  part-06 aac25e93… (full values in the session record).
- Join line for Anthony: **`transfer/join-line-1136-drive.txt`**
  (a local-Downloads variant is in `transfer/join-line-1136.txt`).
- **The ONE remaining Anthony step:** on the M4, paste the join
  line from `join-line-1136-drive.txt` into Terminal once. It joins
  the 7 Drive pieces into `~/Downloads/Vault-X-1.136.0.aab` and
  prints its SHA-256, which must read
  **709b8678712f1e35c27237bef5ad4f381a68b5a46e23466d29c21ca9fd86ee34**.
  After that, the Play Console upload and release are Jarvis's,
  in the main session. Nothing has been uploaded to Play yet.

## GitHub

Source pushed to **aruikis/Vault-X**, branch `main`, per Anthony's
standing rule (verified live after the push):
- Commit `0c05a50f22a195cfef8f61b8bc0c2738e7a4ecae` — the bridge
  (`bridge/vaultx-bridge.js`), the new test suite
  (`bridge/parity-prices.mjs`), the stamped packaged bridge
  (`manual/play/vaultx-bridge-1147.js`), the pipeline scripts
  (`manual/play/repack-play-1147.py`, `manual/play/finish_aab_1147.py`),
  and the planned release notes (`release/RELEASE-1136-NOTES.md`).
  These paths are new to the repo — the bridge and pipeline source
  had never been committed there (the repo previously carried only
  the web app source); they are filed under the same relative
  layout as the local project.
- This build report is pushed in a follow-on commit on the same
  branch.

## Bridge regions touched (vs the 1.135.0 master)

1. Header comment: v1.136.0 changelog block appended after the
   v1.135.0 block.
2. `paginateAll`: completeness validation (serial re-walk on a
   short assembly, reject when still short of the reported total);
   `serialFrom` now tracks the reported total. Wave/parallel logic
   otherwise unchanged.
3. Durable-cache block: `unionPriceRows` added; `loadDurable`'s
   refresh path merges prices over the persisted rows.
4. `priceMap`: builds over the persisted prices with fresh rows on
   top.
5. Updater block (end of file): `hideUpdateControl` + the Play-only
   sweep install (MutationObserver + interval) + the
   `__VX_HIDE_UPDATE_CONTROL__` harness exposure.
Everything else — all 1.134.0 speed regions, all 1.135.0 pocket
regions, all other handlers, the catalog/artwork code, `runHandler`,
`dispatch`, `prefetch` — is untouched.

## Plain-language changelog (for Anthony, when this build ships)

- **Your total won't drop anymore.** Before, if the price list
  downloaded short while the app was in the background, the Lego
  sets at the end of the list counted as $0 and your total fell by
  exactly their $1,541 — and the bad list got saved on the phone,
  so the wrong number stuck. Now a short download is caught three
  ways: the app checks the download against the server's own row
  count and re-fetches or refuses it, a short refresh can never
  overwrite the good price list saved on your phone, and any item
  a fresh list is missing keeps its last-known value. Open the
  app, note the total, come back in ten minutes — it won't move.
- **The "Check for Update" button in Settings is gone.** It was
  left over from the old direct-install days and could never find
  anything in the Play Store version — updates come through Play.
  Your version number still shows in Settings exactly as before.
- Everything else is unchanged: same pockets, same speed, same
  collection — checked row for row (4,123 items, 10,030 copies,
  including the cards you added Tuesday).
