# Vault X 1.138.0 — release notes

The six fixes from Anthony's 1.137.0 acceptance session (Nov 30, 2026).
Full detail in `BUILD-1149-REPORT.md`. All 1.137.0 fixes are preserved.

1. **Slabs show the comic's front cover, not Anthony's photos.**
   - The Library slab shelf and the slab detail page showed Anthony's
     own slab photos. He sent those strictly as reference for Jarvis
     of what he owns — the top strip of each slab, never show art.
   - The bridge's slab shaping now serves the bundled front cover art
     for all 8 comics, everywhere slabs appear. His photos are not
     displayed anywhere in the app.

2. **Settings shows the real version.**
   - Settings read "1.133" on 1.137.0. The label comes from the web
     bundle's own embedded build marker (frozen when the bundle was
     built in the 1.133.0 era); repacks never touched the bundle, so
     the label went stale while the app itself was current.
   - This build rewrites that one marker string in the shipped bundle
     to 1.138.0 (the bundle's changelog history is untouched), and the
     client source marker is bumped in step for the next bundle build.

3. **Admin refresh is real-time now.**
   - After cheesemonger was deleted server-side, the Admin roster kept
     showing him through the refresh button and pull-down; only
     force-closing the app cleared it. The roster was served from two
     caches (the dispatcher's 5-minute result cache and the loaders'
     session-long cached promises).
   - The Admin stats actions — and the other registry list reads —
     now bypass the result cache and force a fresh network load on
     every call. A refresh shows the server as it is right now.

4. **The Sealed Hide button works.**
   - Profile → My Collection → View All → Sealed → Hide failed with
     "cannot confirm the result. Reload to check." The bridge had no
     handler for that write at all, so every tap was refused.
   - The handler now exists, backed by a device-local display-pref
     store (the same standing as the Home-tile arrangement). Hide
     confirms in place — no reload demanded. The Social and Home
     intro Hide buttons run on the same path and are fixed with it.

5. **Back from Sealed stays in the app.**
   - Back from Sealed exited the app instead of returning to the
     previous screen: section switches replace the single history
     entry, so there was no in-app entry beneath Sealed to land on.
   - A bridge back trap now arms on entering Sealed (and its sibling
     collection sub-screens): it keeps a copy of the entry being
     left, so one Back lands back on the previous screen. It arms at
     most once per chain, so normal navigation can't stack entries.

6. **Baseball brand pills spacing — source edit only, NOT in this
   build's bundle.** The pills (Topps, Bowman, Fleer, Donruss, …)
   get roomier, even spacing in `client/src/sports.tsx` (wider gaps,
   roomier pills). A bridge/repack build cannot change the shipped
   web bundle's layout code, so this one rides the NEXT bundle
   rebuild through the artifact builder. It is the only one of the
   six not active in 1.138.0.

Acceptance tests for Anthony (on-device):
(a) Library → slabs: every slab shows its comic's front cover (shelf
AND detail page); none of his slab photos anywhere;
(b) Settings → version reads 1.138.0;
(c) Admin → refresh button / pull-down shows the roster as it is
right now (a deleted user disappears without force-closing);
(d) Sealed shelf → Hide on the intro window confirms in place, and
the intro stays hidden on the next visit;
(e) Profile → My Collection → Sealed → Back returns to the previous
screen instead of leaving the app;
(f) carried from 1.137.0: open → note total → Profile → Home → total
must not move; airplane-mode toggle mid-load → Library and
Collection recover without killing the app.
