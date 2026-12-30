# Task switching: migration, rollout and rollback

Status: implemented and tested locally. **Not deployed.** No production database was inspected or changed.

## Database changes

All additions; no existing document is rewritten or deleted, and no backfill is needed. A record without the
new fields is read as a workday with one task.

| Collection | Added |
|---|---|
| `timeentries` | fields `workdayId`, `workdayStartedAt`, `transitionId`, `transitionFromId`; indexes `workerId_1_transitionId_1` (unique, partial), `switched_segment_workday_start`, `workday_segments` |
| `attendanceevents` | action `switch`; index `attendance_session_events` |
| `offlinereviews` | action `switch` |
| `organizations` | `payrollLockedThrough`, `payrollLockHistory` |
| `taskcorrections` | new collection; unique partial index `one_pending_correction_per_entry` |

Mongoose creates the indexes when the server starts. IndexedDB stays at version 3; queued events in the old
format keep their hashes and still sync.

**Local migration:** build and restart the server. Then confirm the indexes with
`db.timeentries.getIndexes()`, `db.attendanceevents.getIndexes()` and `db.taskcorrections.getIndexes()`.

## Production rollout order

1. Back up MongoDB and prove the backup restores ([BACKUPS.md](BACKUPS.md)). Work through
   [OFFLINE_DEPLOYMENT_CHECKLIST.md](OFFLINE_DEPLOYMENT_CHECKLIST.md), including replica-set health.
2. Get the client's decision on `PAYROLL_EXACT_FROM` (Q25). Leave it unset until then.
3. Deploy the **server** with `TASK_SWITCH_ENABLED=false`. Check that the indexes exist, that ordinary clock-in and
   clock-out work, and that a time card for a past period is identical to one exported before the deployment.
4. Deploy the **client**. An older server rejects `switch` events, so the server must always go first.
5. Finalize already-paid periods under Timesheets, so worker corrections to them need approval.
6. Set `TASK_SWITCH_ENABLED=true` and restart the server. Pilot with one worker, online and offline, then widen.

## Rollback

- **First step:** set `TASK_SWITCH_ENABLED=false` and restart. New switches stop. Workers already on a switched
  workday can clock out, and switches queued on devices still sync. A device that is offline keeps its cached
  setting until it reconnects.
- **Client:** the previous client can be restored once no device has a pending `switch` event.
- **Server:** once any switch is recorded, do not go back to a server without this feature. It would reject queued
  switches, and would treat each task as a separate session (short-entry alerts, per-entry rounding). Fix forward.
- Leave the new fields, indexes and collection in place; they do no harm. Never clear IndexedDB or attendance
  events to make a rollback look clean.

## Known limits

- A workday recorded on one device cannot be switched from another device.
- The admin action "resolve with audited correction" does not cover switched workdays. Add one audited manual entry
  per task, then close the whole workday from the review panel.
- Payroll amounts are recalculated from entries and rate snapshots; the app does not store what was actually paid.
