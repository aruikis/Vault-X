# Vault X 1.136.0 — planned release notes

Planned items (confirmed by Anthony):

1. **Remove the "Check for update" button** from the Android app's Settings (Anthony, Nov 25, 2026). The button is non-functional in Play Store builds — Play handles updates; it only existed for the old GitHub-distributed builds.

2. **Fix the portfolio total drop on resume** (root-caused and confirmed with Anthony, Nov 25, 2026).
   - Symptom: cold open shows ~$8,159.81; after the app sits in the background and is resumed, the total drops to ~$6,618.72 until the app is killed and reopened. Foil pockets and the collection itself are unaffected.
   - Root cause: the difference is exactly the Lego value — $1,541.09 across 4 items (Tumbler, A-Wing, TIE Fighter, sealed Tumbler). $4,648.72 (Lorcana finance) + $1,970 (comics) = $6,618.72; + $1,541.09 Lego = $8,159.81. The Lego prices sit at the tail of the price table; a price load that comes back short on the resume path counts those rows as $0, and a short load saved into the on-device cache makes the wrong total stick.
   - Fix to build: (a) completeness check so a short price load can never silently pass; (b) guard so a bad/short load cannot overwrite (poison) the cached prices; (c) fallback so game items cannot silently zero out.
   - Caveat: the exact trigger of the short load was not proven from the server side; closing that last link needs one look at the price table as Anthony's signed-in user.
   - Test for Anthony after release: open the app, note the total, use other apps ~10 minutes, return — the total must not move.
   - Separate known issue: the server price snapshot is from Nov 13, 2026 — neither total reflects current market prices until a reprice runs.
