# Vault X — Items-Load Integrity + Session Recovery Build Report (v1.137.0 / versionCode 1148)

Date: Nov 28, 2026. Builder: Jarvis subagent, under Anthony's explicit
direction in the main chat (Nov 28, 2026, ~11:48 AM CT: start the
1.137.0 build now — the house-wrap gate was lifted by Anthony putting
the house renders on hold). This build fixes the two failures from
his Nov 27, 2026 on-device acceptance test of 1.136.0; the proven
diagnosis and fix plan are in `diag/1136-diagnosis-2026-11-27.md`.
**Deliverable: `~/workspace/vault-x-apk/release/Vault-X-1.137.0.aab`**
— **3,402,682,715 bytes**, versionName **1.137.0**, versionCode
**1148**, package `com.aruikis.vaultx`.
SHA-256: `44cabcbf2d7172e609a68ec8b8e7de013b5b854ba128747fd0f6e692d7427579`
Signer: release keystore, alias `vaultx-release` (same cert as the
1.130.1–1.136.0 lineage; `jarsigner -verify` → "jar verified").

**STATUS: NOT UPLOADED TO PLAY.** The bundle is built, verified, and
staged for the standing publish process: the AAB is split into 7
pieces in Anthony's Google Drive Downloads folder (all 7
checksum-verified against Drive's own MD5s, see Staging), and the
one remaining Anthony step is his single Terminal join paste on the
M4. The Play Console upload happens in the main session right after
the join is verified. Nothing was installed on any phone; no live
Supabase data was modified (the only live calls were read-only).
Builder-reported only — Anthony has not confirmed anything on-device.
His acceptance tests for this build: (a) open → note total → Profile
→ Home → total must not move (the Nov 27 repro); (b) open → note
total → use other apps ~10 min → return → total must not move;
(c) Library → Lego shelf shows his 4 sets priced; (d) airplane-mode
toggle mid-load → after reconnect, Library/Collection recover
WITHOUT killing the app.

## What changed (bridge only; layered on the 1.136.0 build)

All changes are in `bridge/vaultx-bridge.js` (packaged copy:
`manual/play/vaultx-bridge-1148.js`, byte-identical to the master
except the two baked version constants, 1148 / "1.137.0"). Every
1.136.0 change is preserved untouched (the parity suites re-pass —
see Tests), including "Check for Update" staying hidden on the Play
build.

1. **Items guard — the two-agreeing-walks rule** (the money bug).
   1.136.0 guarded the PRICES loader three ways but left the ITEMS
   loader with the identical hole — and `getFinance` computes the
   Lego value from the items rows themselves, so a count-consistent
   short items refresh (its own count header matching the smaller
   set, invisible to the paginator's completeness check) wiped the
   4 Lego item rows out of the durable cache and Lego counted $0:
   the total dropped by exactly $1,541.09 ($8,159.81 → $6,618.72)
   on the next recompute (Profile → Home). Now, in `loadDurable`'s
   refresh path, an items refresh that comes back SMALLER than the
   durable set is never adopted or persisted on a single walk: its
   signature (row count + hash of the sorted item_keys) is recorded
   as a shrink candidate (`<durable key>:shrink`, per owner), the
   durable rows keep serving, and the smaller set is adopted only
   when a LATER refresh returns the identical set — real removals
   (a card deleted on another device) persist across opens and are
   adopted on the confirming refresh; a one-off short read never
   is. Same-size-or-larger refreshes adopt immediately and clear
   any candidate. A plain union-by-key was rejected for items (it
   would resurrect legitimately removed cards). Explicit on-device
   writes stay authoritative: `refreshAfterItemWrite` re-persists
   the mutated set directly and clears any candidate (the baseline
   it writes is the new truth). Sign-out / owner sweep also removes
   candidate entries.
2. **No loader caches a rejected promise** (the session poisoning).
   In 1.136.0, once one load rejected (the completeness throw), the
   rejected promise stayed cached in `load()` and in `loadDurable`'s
   first-load path, so Library, Collection and Profile handlers kept
   re-throwing the same error until the app was killed. Both loaders
   now clear their cache entry when the promise rejects, so the next
   call retries fresh and the screens recover on their own when the
   server does. `loadDurable`'s first-load path additionally makes
   ONE automatic retry (400 ms delay) before surfacing an error.
   The completeness throw itself is unchanged — a short load must
   never silently pass; it is now a retryable error instead of a
   dead app.

Deliberately NOT in this build (per Anthony's tasking): the profile
photo (a shadow-database data fix — his profile row's `photo_url`
is null; separate task) and the cheesemonger auth block (separate
task). The documented open caveat is unchanged: the exact
server-side trigger of the short load is still unproven; the guards
make the totals hold regardless of which trigger fires. The server
price snapshot is still from Nov 13, 2026.

## Test results (exact)

Baselines were captured BEFORE the change, against the untouched
1.136.0 bridge; post-change runs after. **127 checks, all passing**
(the 118 from 1.136.0 plus the 9-check nav regression, now a
standing suite).

- `parity-nav-regression.mjs` — **9 passed, 0 failed** (baseline
  5 passed / 4 failed — the 4 failures were the diagnosis repro):
  - Scenario A — Anthony's exact acceptance steps against the real
    bridge (durable cache seeded good; the server then serves
    count-consistent smaller sets for BOTH loaders): cold open
    binder $40, Lego value $1,000, Lego qty 4; after the background
    refresh lands (fresh card values $40 → $60 prove it), **Lego
    qty still 4, Lego value still $1,000** (on 1.136.0 both went to
    0 — the $8,159 → $6,618 drop), and **the durable items still
    contain the 4 Lego rows**.
  - Scenario B — no durable cache, prices truncated on every
    attempt: the load rejects with "incomplete paginated load"
    (unchanged), and **after the server recovers, getFinance works
    again without an app restart** (on 1.136.0 it re-threw the
    cached rejection forever).
  - A throwaway Scenario C (run during development, not shipped in
    the suite) verified the other direction: the identical smaller
    set on a SECOND cold open IS adopted (durable game rows → 0)
    and the candidate is cleared — real removals are respected.
- `parity-prices.mjs` — **18 passed, 0 failed** (baseline 18/18):
  the 1.136.0 prices guards and the Settings update-control hiding
  are intact.
- `parity-pockets.mjs` — **43 passed, 0 failed** (baseline 43/43).
- `parity-identity.mjs owner` — **14 passed, 0 failed** (baseline 14/14).
- `parity-identity.mjs newbie` — **26 passed, 0 failed** (baseline 26/26).
- `parity-perf.mjs` — **17 passed, 0 failed** (baseline 17/17): the
  speed fix is intact — parallel pagination, durable-cache SWR,
  single-flight refresh, owner isolation, sign-out sweep.
- **Live read-only parity** (real Supabase, the app's exact items
  path, GET only): **4,123 rows, 10,030 copies** — identical to the
  1.136.0 build's parity (Nov 26); the server count header matches
  the walked total exactly, and the 4 Lego item rows are present in
  the live table. No live writes of any kind.
- `parity-play.mjs` / `parity-test.mjs` — same pre-existing baseline
  behavior as in the 1.136.0 report (the harnesses predate the
  1.133.0 identity gate / carry stale expectations); their data
  assertions are covered by the live items parity above and the
  mocked suites.

## Pipeline (as run)

1. Bridge edited in `bridge/vaultx-bridge.js` (pre-change backup:
   `bridge/vaultx-bridge.js.v1.136.0.bak`); `node --check` clean.
   Full suite run before (baseline) and after the edits.
2. Stamped copy `manual/play/vaultx-bridge-1148.js` created from the
   master (diff-verified: only the two version constant lines).
3. `manual/play/repack-play-1148.py` (from the 1147 template):
   rebuilt the intermediate from `unsigned-play-1.136.0.apk` —
   bridge swapped, manifest versionCode 1147→1148, versionName
   "1.136.0"→"1.137.0", REQUEST_INSTALL_PACKAGES asserted absent,
   dex asserted identical to the fixed `dexout-1141` dex, plus new
   asserts for the 1.137.0 markers (rowsSignature, durableShrinkGet/
   Set, ":shrink") alongside all prior-version markers.
4. `aapt2 convert --output-format proto` (build-tools 36.0.0) →
   `manual/play/proto-play-1148.apk`.
5. `manual/play/finish_aab_1148.py` (bundletool 1.18.1
   build-bundle; base rebuilt from the 1148 proto, the three
   artwork pack modules reused byte-for-byte from the shipped
   build), signed in place with the release keystore.

## Verification (all against the final AAB)

- `jarsigner -verify` → **jar verified** (release cert; the usual
  self-signed / no-timestamp warnings, same as every prior build).
- bundletool `dump manifest` → versionCode **1148**, versionName
  **1.137.0**, package `com.aruikis.vaultx`.
- AAB's `base/assets/public/vaultx-bridge.js` is byte-identical
  (md5 f0b57c2f5b5427abc8d9a64486928137) to
  `manual/play/vaultx-bridge-1148.js`.
- **Full-archive diff vs Vault-X-1.136.0.aab** (86,983 entries both,
  name sets identical): only 5 entries differ —
  `base/assets/public/vaultx-bridge.js`,
  `base/manifest/AndroidManifest.xml`, and the 3 META-INF
  signature files. All artwork files, the dex, the web bundle,
  the artmap, and the catalog are CRC-identical.

## Staging for publish (standing process)

- The AAB was split into 7 pieces of 500,000,000 bytes (last piece
  402,682,715) in `transfer/chunks500-1137/`
  (`Vault-X-1.137.0.aab.part-00` … `part-06`). Concatenating the
  pieces reproduces the AAB SHA-256 exactly (verified locally).
- All 7 pieces were uploaded to Anthony's Google Drive **Downloads**
  folder (the folder that syncs to the M4) and **checksum-verified
  against Drive's own MD5 for each file — all 7 match**:
  part-00 784ee294…, part-01 0cfc20cc…, part-02 ac228eec…,
  part-03 4fd92157…, part-04 1f593f30…, part-05 6609fea3…,
  part-06 34720aae… (full values in the session record).
- Join line for Anthony: **`transfer/join-line-1137-drive.txt`**
  (a local-Downloads variant is in `transfer/join-line-1137.txt`).
- **The ONE remaining Anthony step:** on the M4, paste the join
  line from `join-line-1137-drive.txt` into Terminal once. It joins
  the 7 Drive pieces into `~/Downloads/Vault-X-1.137.0.aab` and
  prints its SHA-256, which must read
  **44cabcbf2d7172e609a68ec8b8e7de013b5b854ba128747fd0f6e692d7427579**.
  After that, the Play Console upload and release are Jarvis's,
  in the main session. Nothing has been uploaded to Play yet.

## GitHub

Source pushed to **aruikis/Vault-X**, branch `main`, per Anthony's
standing rule (verified live after the push):
- The bridge (`bridge/vaultx-bridge.js`), the nav regression suite
  (`bridge/parity-nav-regression.mjs`, promoted to standing with
  this build), the stamped packaged bridge
  (`manual/play/vaultx-bridge-1148.js`), the pipeline scripts
  (`manual/play/repack-play-1148.py`, `manual/play/finish_aab_1148.py`),
  and the release notes (`release/RELEASE-1137-NOTES.md`).
- This build report is pushed in a follow-on commit on the same
  branch. (Commit hashes are recorded in the session record.)

## Bridge regions touched (vs the 1.136.0 master)

1. Header comment: v1.137.0 changelog block appended after the
   v1.136.0 block.
2. `load()`: rejection clears the cache entry (no cached rejected
   promises).
3. Durable-cache block: `rowsSignature` + `durableShrinkGet/Set/
   Clear` helpers added; `durableClearOwner` also removes the
   `:shrink` candidate keys.
4. `loadDurable`: refresh path — items smaller-set two-agreeing-
   walks guard (candidate record / confirm / adopt); first-load
   path — one automatic retry after 400 ms, and the rejection
   clears the cache entry.
5. `refreshAfterItemWrite`: clears the items shrink candidate
   after persisting the mutated set.
Everything else — all 1.136.0 prices regions (paginateAll
completeness, unionPriceRows, priceMap fallback, hideUpdateControl),
all 1.134.0 speed regions, all 1.135.0 pocket regions, all other
handlers, the catalog/artwork code, `runHandler`, `dispatch`,
`prefetch` — is untouched.

## Plain-language changelog (for Anthony, when this build ships)

- **Your total won't drop anymore — for real this time.** The last
  build protected the price list, but your total is also built from
  your item list, and that download had the same hole: when it came
  back short, your 4 Lego sets vanished from the saved list and
  counted as $0 — the exact $1,541 drop you saw going from Profile
  back to Home. Now a shorter item download is never believed on
  its own: the app notes it, keeps your saved list, and only
  accepts the smaller list if a later download says the exact same
  thing (which is what a real removal looks like). Your exact test
  — open, Profile, back to Home — is now a permanent automated test
  and it passes.
- **The library and collection fix themselves.** In the last build,
  one failed download stuck in the app's memory and every screen
  kept failing until you force-closed it. Now a failed download is
  forgotten the moment it fails — the next tap retries clean, and
  the app recovers on its own when the connection does.
- Everything else is unchanged: same pockets, same speed, same
  collection — checked row for row (4,123 items, 10,030 copies).
- Still separate, not forgotten: your profile photo (a database
  fix, not an app fix) — it is not part of this build.
