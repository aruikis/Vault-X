# Vault X 1.139.0 — release notes

The fix for the Nov 30, 2026 morning zeroing: on 1.137.0 the app
opened to a total stuck at $6,618.72, every Lorcana set progression
(Hyperia included) at zero, the Lego value gone. The server data was
never lost — verified 4,123 items / 10,030 copies before and after
this build. Full diagnosis in
`diag/1137-morning-zero-diagnosis-2026-11-30.md`; full build detail
in `BUILD-1150-REPORT.md`. All 1.138.0 fixes are preserved.

1. **An empty items load can never wipe the collection again.**
   - Root cause (proven): 1.137.0's shrink guard adopted an EMPTY
     items set after two "agreeing" walks — empty trivially agrees
     with itself — and overwrote the on-device durable copy. Lego
     priced off items, so Lego went to $0; set progression is
     computed from items, so every binder read zero; the total fell
     to the comics + finance-snapshot floor.
   - An empty refresh is now treated as a load failure, never a
     shrink: the durable copy keeps serving and nothing is
     persisted. Same for the no-durable first-load path — an empty
     first load with any trace of a prior collection is retried
     once and never written down. A genuinely new collector still
     starts empty, exactly as before.

2. **A whole kind can't vanish in one walk.**
   - If a refresh drops an entire kind (all card rows, or all game
     rows) while other kinds remain, that walk is rejected as a
     load failure too. Partial shrinks still work the way 1.137.0
     introduced: two agreeing walks adopt a genuine removal
     (regression-tested both ways).

3. **Identity hiccups can't manufacture an empty collection.**
   - A failed profile fetch used to read as "no profile," mint a
     brand-new collector code whose (legitimately empty) walks then
     agreed — and the identity sweep deleted the real owner's
     on-device copy in the same breath.
   - Now: a null profile lookup falls back to the same-breath
     registry list before any minting; minting is refused outright
     when an identity was ever stored for that sign-in (the load
     fails with a clear "check your connection and reopen" error
     instead); and the sweep protects any owner that ever held a
     non-empty collection on the device. The protection lapses only
     when a *different* owner completes a genuine non-empty load —
     something a hiccup, whose walks are empty by construction,
     can never do.

4. **Load outcomes are recorded on-device.**
   - Every durable load outcome (adoptions, rejected empties,
     rejected kind losses, confirmed shrinks, first-load retries,
     refresh errors) is written to a small per-owner events ring
     in local storage. If anything like this ever recurs, it is
     diagnosable from data instead of guesswork.

5. **Baseball brand pills spacing — source edit only, NOT in this
   build's bundle** (carried from 1.138.0, unchanged). The pills
   (Topps, Bowman, Fleer, Donruss, …) get roomier, even spacing in
   `client/src/sports.tsx` (wider gaps, roomier pills). A
   bridge/repack build cannot change the shipped web bundle's
   layout code, so this rides the NEXT bundle rebuild through the
   artifact builder. It does not block this fix.

Acceptance tests for Anthony (on-device):
(a) Open the app cold: total is the full ~$8,159.81 figure (not
$6,618.72), Hyperia and the other set progressions are populated,
Lego value is back;
(b) leave the app overnight / reopen next morning: the total and
progressions must NOT zero out again — this is the exact scenario
that failed on 1.137.0;
(c) airplane mode on → open the app: the collection still shows
from the on-device copy; airplane mode off → it refreshes normally;
(d) carried from 1.138.0: slabs show comic front covers (shelf and
detail), Settings reads 1.139.0, Admin refresh is real-time, the
Sealed Hide button confirms in place, Back from Sealed stays in
the app.
