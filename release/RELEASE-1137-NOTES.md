# Vault X 1.137.0 — release notes

Fixes the two failures Anthony hit acceptance-testing 1.136.0 on-device
(Nov 27, 2026). Bridge-only build; diagnosis in
`diag/1136-diagnosis-2026-11-27.md`.

1. **The portfolio total drop is fixed on the items side too.**
   - Symptom: cold open shows ~$8,159.81; Profile → back to Home drops
     the total to $6,618.72 — exactly the Lego value ($1,541.09) gone.
   - Root cause: 1.136.0 guarded the PRICES load three ways, but the
     ITEMS load had the identical hole. The Lego value is computed from
     the items rows themselves, so a short items refresh (one whose own
     server count matches the smaller set, so the count check cannot
     see it) wiped the 4 Lego item rows out of the saved on-device item
     set, Lego counted $0, and the poisoned set stuck.
   - Fix: the items refresh now follows the two-agreeing-walks rule —
     a refresh that comes back smaller than the saved set is recorded
     as a candidate only, and is adopted solely when a later refresh
     returns the identical smaller set (so a card genuinely removed on
     another device still disappears, one refresh later). Until then
     the saved rows keep serving. On-device writes stay immediate and
     authoritative, exactly as before.
   - Anthony's exact repro is now a permanent regression test
     (cold open → Profile → Home with a short items load): the total
     does not move.

2. **Library / Collection / Profile recover on their own now.**
   - Symptom in 1.136.0: after one failed load, the library and
     collection stayed broken until the app was killed and reopened.
   - Root cause: the 1.136.0 completeness check made a short load
     *reject* (correctly), but the loaders cached that rejection
     forever — every later screen re-hit the same failure all session.
   - Fix: no loader caches a rejected load anymore; the next attempt
     retries fresh (first loads also retry once automatically). A bad
     network moment is now just a retry, not a dead app.

3. **Carried forward from 1.136.0, unchanged:** the prices-side
   three-layer guard (count check, cache union-merge, last-known
   fallback) and the Settings "Check for Update" button staying hidden
   in the Play build.

Known separate items (NOT in this build):
- Anthony's profile photo does not show in the Play build — the shadow
  database has no photo stored for his profile (`photo_url` is empty).
  That is a data fix, tracked separately; it is not an app bug.
- The server price snapshot is still from Nov 13, 2026 — totals do not
  reflect current market prices until a reprice runs.

Acceptance tests for Anthony (on-device):
(a) open → note total → Profile → Home → total must not move;
(b) open → note total → use other apps ~10 min → return → total must
not move; (c) Library → Lego shelf shows the 4 sets, priced;
(d) airplane-mode toggle mid-load, then reconnect → Library and
Collection recover WITHOUT killing the app.
