# Offline attendance deployment checklist

This checklist is preparation, not authorization to deploy. The current review
workflow can reconcile certain complete event pairs to a covering audited
correction, but other conflict types and browser acceptance coverage remain
incomplete. Do not deploy this as production-ready until the remaining blockers
in OFFLINE_IMPLEMENTATION_STATUS.md are completed.

Replica-set health, production backup restoration, existing production indexes,
and rollout and rollback procedures have not been verified by this checklist.
They require evidence from the target environment before staging or deployment.

## Before deployment

- Verify MongoDB is a healthy replica set or sharded cluster supporting
  transactions. Confirm write concern, primary election and monitoring.
- Back up MongoDB, uploaded files and deployment configuration. Restore the
  backup into an isolated environment and verify users, attendance, rates,
  acknowledgements and exports. Record the recovery point and procedure.
- Inventory legacy virtual identities and experimental device queues. Do not
  clear browser storage. Obtain an account-scoped JSON backup of each old queue
  before attempting conversion; incomplete, mixed or ambiguous streams remain
  quarantined. Verify the backup can be opened and associated with its worker.
- Test the application and a production build against a staging replica set with
  representative legacy accounts, historical snapshots, multiple devices and
  rate gaps. Use test data, never a production database, for destructive tests.
- Inspect index builds and resolve existing duplicate data before enabling
  writes. Confirm `one_active_entry_per_worker`,
  `attendance_event_idempotency`, `attendance_device_sequence`,
  `one_legacy_identity_per_account`, and the unique account/event/kind index
  on offline reviews. Verify baseline-audit and review collections and indexes
  are present and writable. Verify unique account/device and account/event
  indexes on pending clock-ins and unique account/device/session and entry
  indexes on offline resolutions. Do not modify the production topology.
- Review the new nullable `attendanceevents.entryId` and `outcome` field before
  rollout. Closed events have no time entry; update every external consumer that
  assumes an entry is present. Existing rows without `outcome` remain accepted.
  Deploy compatible readers before any administrator uses closure, and retain
  compatible API code during rollback. Test against a restored staging copy.
- Reversal changes the time-entry reference associated with a resolution. Older
  clients do not refresh archived resolution status and can show a stale
  correction. Upgrade worker clients and verify their status refresh before
  enabling reversal; retain the compatible API during rollback.

## Rollout

- Deploy the compatible API before clients. Keep the old experimental protocol
  disabled until its queue has been backed up and recovered. The v2 endpoint
  supports matching old acknowledgements only after a safe local conversion.
- An administrator verifies each legacy worker's currently configured rate in
  Manage → Workers. The baseline starts at verification time; it must never be
  backdated. Review the reported earlier-history gap. Existing entries and
  payroll snapshots must not be rewritten. Workers refresh online after this
  step to cache the new identity before starting offline work.
- Serve the PWA over HTTPS with a stable origin and a revalidated service-worker
  script. Confirm the service worker, manifest and static assets are available.
  IndexedDB is separate from the shell cache. Version 3 adds an acknowledgment archive;
  old app tabs may need to close before the upgrade can proceed.
- Recover only eligible complete legacy pairs. Preserve originals and exported
  backups until reconciliation and payroll review are complete. Manually review
  rejected or incomplete events rather than guessing or clearing the queue.

## Smoke tests and rollback

- With a staging worker, verify online sign-in, cached identities and pickers,
  offline clock-in/out, reopening, pending labels, reconnection and exactly-once
  sync. Check actual timestamps, rates, identity, admin timesheets, history,
  dashboard, exports and the review panel. Test an expired session and an
  intentional conflict. Confirm the worker sees the correct pending state.
- Monitor sync conflicts, flags, database transactions, duplicate-key errors,
  authentication failures and worker reports after rollout. Assign an owner to
  review the queue daily. Preserve original device and server receipt times.
- Keep the forward-compatible sync API available while rolling back frontend
  assets: an older API cannot safely process the new device/sequence/session
  protocol. Older clients may not open the upgraded IndexedDB schema. Do not
  clear storage or replace the database to make a rollback appear successful.
  Export pending records, retain the new API or pause clocking, and use a
  tested forward fix. Restore MongoDB only under the approved recovery plan;
  restoring a backup can lose later acknowledgements and attendance writes.
