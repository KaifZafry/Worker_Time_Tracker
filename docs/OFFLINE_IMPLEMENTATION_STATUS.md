# Offline attendance implementation status

After an online login, the worker must wait for clock status, identities, jobs,
and work types to be cached on the device. The first and subsequent clock-ins,
clock-outs, and short-session discards can then be queued offline. Synchronization
runs while the app is open and connected. Pending events are retained across days;
a new day does not require clearing them. The device clock affects recorded times.

The worker clock, cached pickers, local history, status indicator and foreground
synchronization are connected to the IndexedDB queue. The browser test exercises
two offline identities, reopening, and synchronization against an isolated
replica set. Further acceptance and security work remains; do not deploy or rely
on this implementation for production attendance yet.

The browser scenario covers a persistent-profile browser-process restart,
service-worker update with a pending event, simulated quota failure, a two-device
overlap, response loss and reauthentication. Further tests remain necessary,
including actual storage exhaustion, device loss, and DST boundary sessions.
The sync coordinator runs while the app is open; Background Sync is not
implemented. The external Google font is not cached, so offline use falls back
to a system font.

The sync endpoint requires a device UUID, a device-local sequence beginning at
zero, and a session UUID on each event. Each device stream is serialized inside
the account attendance transaction. The server rejects gaps, backwards device
timestamps, overlapping attendance, and clock-outs that do not refer to an
accepted clock-in from the same device. A conflicting event blocks subsequent
events in that stream until it is resolved. Streams from different devices do
not establish a global order; overlapping work is rejected for review.

This protocol is incompatible with the earlier experimental event format.
Previously queued events must be preserved and a reviewed migration or recovery
flow tested before deployment; do not clear IndexedDB to upgrade. Complete,
unambiguous legacy pairs can be converted from the worker status bar. Original
records are retained in a separate backup store and can be exported. Matching
old server acknowledgements are adopted transactionally; unmatched, mixed or
ambiguous records remain queued and are quarantined for manual review.
An online session can be closed from the queue using its exact server entry ID;
an offline-origin session must use its original device and session ID.
An administrator can verify a virtual legacy identity's current rate in Manage
→ Workers. The baseline takes effect at verification time and does not establish
earlier rates or alter past snapshots. Workers must refresh online before using
that identity offline. Short local sessions can be discarded without counting worked time. The discard is retained and synchronized as an audited void. The endpoint changes and new unique index require a coordinated rollout
and verification of existing data and index creation on a transaction-capable
MongoDB deployment.

Complete historical pairs are validated as closed intervals in an account
transaction. An isolated historical clock-in that precedes a later entry is
staged without acknowledgment until its matching clock-out is available.

Admins can review conflicts separately from resolving them. Resolution currently
supports complete, matching rejected event pairs where an audited correction
covers both timestamps and matches the worker identity, work details and verified
rate. It records the resolution and acknowledgments in one transaction. The
worker's next sync receives the resolution IDs, and acknowledged originals are
archived in IndexedDB version 3. A resolved correction is locked against later
edits. An admin can reverse it with a reason; the entry is voided with an audit
record and the original event acknowledgments remain retained. A separately
created, audited replacement can be linked after validation. Worker clients
refresh archived resolution status while online. Conflicts can also be
closed individually by an administrator with a reason, without creating worked
time. Exact-hash retries receive a durable closed event acknowledgement, and
the device archives that outcome. Closing one event does not close its pair.
When the stored hash is missing or the device sequence has a gap, the event
cannot be automatically acknowledged and requires manual recovery. Single-event
conflicts and cases requiring a different correction cannot use the correction
resolution action.
The panel supports server-side pagination and filters. New acknowledgments retain
the server entry ID in the device archive, and worker history displays archived
events as corrected or synced alongside separately displayed server history.
Older archived acknowledgments may not contain an entry ID. Browser-level
reconciliation and pagination coverage is incomplete. These are
remaining production blockers; do not treat the implementation as ready.

Validation on 2026-11-25: a clean serial server rerun passed 104 tests and the
client suite passed 16 tests. Both TypeScript checks and production builds
passed. The server reconciliation test was rerun after the resolved-review
guard was added. These results do not establish missing-payload browser closure
or production environment readiness.
An earlier run concurrent with builds had one identity-test timeout; the clean
rerun passed without changing test assertions or timeouts.
The existing offline browser regression passed with cached MongoDB 8.2.6 and
local Chrome. It closes both events of a two-device conflict through the admin
panel, drops the first closure response, and verifies retry and acknowledgment
history after reload. A subsequent browser run also created a correction in the
admin UI, linked it, reversed it, created and linked a replacement, and checked
worker history after reload. A browser-process restart for the replacement and
the remaining exceptional recovery scenarios are not yet verified.

Browser storage can be evicted or removed, background execution is not
guaranteed, and server-side revocation cannot be checked while disconnected.
An offline access design must explain these limitations to workers, preserve
pending records across sign-out and account changes, and require the correct
account to authenticate before uploading them.

The offline identity marker is a local convenience, not server authentication;
it exposes cached worker data to anyone with access to that browser profile.
Deactivation and expiry cannot be checked until the API is reachable. Sign-out
requires connectivity so the server session can be invalidated. Pending events
are kept in IndexedDB; signing in to the same account restores their queue.
Browser data clearing, eviction, private browsing and device loss may destroy
local records. Keep the device's data until the status says synchronized.

For the browser test, build both applications, install the client dependencies
and a Playwright Chromium browser (`npx playwright install chromium`), then run
`npm run test:e2e` in `client`. The test starts an isolated in-memory MongoDB
replica set and may need a cached MongoDB binary or network access to download
one. `PLAYWRIGHT_CHROMIUM_EXECUTABLE` can point to a local compatible browser;
`MONGOMS_VERSION` can select an already-cached MongoDB binary.

The discard event extends the synchronization protocol. Deploy the server before
the updated client. Older servers reject discard events, leaving them queued until
the server is updated. Browser storage remains vulnerable to eviction and device
loss; a device that remains offline cannot guarantee delivery.

Task switches use the same queue, sequence numbers and sync endpoint (event action
`switch`). A complete offline workday commits atomically; an incomplete one waits
as staged events. The retry delay resets when the connection returns. See
[TASK_SWITCHING_ROLLOUT.md](TASK_SWITCHING_ROLLOUT.md) for rollout order, rollback
and limits. The earlier statements in this file about production readiness still apply.
