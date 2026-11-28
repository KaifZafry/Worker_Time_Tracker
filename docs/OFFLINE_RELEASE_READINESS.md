# Offline release readiness

Status: **FAIL — not ready for staging acceptance or production.**

| Requirement | Status | Evidence or required verification |
| --- | --- | --- |
| Offline queue and multiple identities | Partial | Existing browser regression exercises both identities, offline restart, sync, and reports on an isolated replica set. |
| Administrative closure | Partial | The browser regression closes a two-device conflict through the admin panel, drops a response, and verifies archived outcomes after reload. Missing hashes, sequence gaps and staged predecessors still require manual recovery. |
| Audited correction and reversal | Partial | Matching complete pairs can be corrected, reversed and replaced; a browser run exercised these paths. Single-event correction, browser-process restart after replacement, and additional exceptional cases remain unverified. |
| Payroll and concurrency | Partial | Automated regression coverage exists; this does not establish the correctness of unsupported reconciliation cases. |
| Database indexes and migration | Unverified | Inspect indexes and test migrations against a restored staging copy; closed events may have a null entry reference and new `outcome` field. |
| Replica set and backups | Unverified | Verify the target topology, backup and isolated restore; an in-memory test replica set does not verify production. |
| Rate baselines and legacy queues | Unverified | Inventory actual accounts and pending queues, preserve exports, and verify historical baselines without inventing rates. |
| PWA upgrade and rollback | Partial | Browser regression covers a service-worker update and legacy queue retention. Test the target upgrade and forward-compatible rollback. |
| Environment, HTTPS, cookies, API and WebSocket | Unverified | Inspect the target configuration and run authenticated smoke tests. |
| Monitoring and health checks | Unverified | Verify target alerts, logs, health checks and an owner for conflict review. |

The serial server run passed 104 tests; the client run passed 16 tests. A
subsequent targeted identity run passed after adding the ledger consistency
guard. The browser flow passed with admin-created correction, reversal and
replacement, worker history after reload, a time-card export check, and the
existing offline and closure cases. Other attempts timed out loading the history
view and showing the offline queue after reload; intermittent UI/navigation
stability remains unresolved and must be investigated before release. A final
rerun against the rebuilt server passed; that rerun does not prove the intermittent
failure is fixed.

Continuation checkpoint: reversal and replacement use account-scoped
transactions, preserve prior correction details and require a verified audited
replacement. Worker clients refresh archived resolution IDs through the
account-scoped `POST /api/worker/clock/resolutions` endpoint. Verify ledger
consistency checks and repeat the browser run against the final build before
release. Single-event correction linking, missing-hash acknowledgment, sequence
gap recovery, staged-predecessor handling, the full exceptional browser matrix,
and isolated backup/restore and migration rehearsals remain open.

Next implementation steps:

1. Extend correction linking to individually verifiable clock-in and clock-out
   conflicts, including online-origin clock-outs, without inventing an interval.
   Add tests for a later-arriving counterpart and for a genuinely missing event.
2. Design and test explicit recovery for hashless records, sequence gaps and
   staged predecessors. Do not acknowledge an unverifiable device payload or
   silently skip an unknown sequence. Preserve evidence for administrative review.
3. Add browser cases for those paths, filters, pagination and an actual browser
   process restart after replacement. Confirm worker history after account switch.
4. Rehearse the migration and rollback against an isolated restored database,
   verify indexes and application startup, and test backup restoration using
   MongoDB Database Tools. Those tools were not present on this machine.
5. Run all suites and the browser test against the final built code. Record any
   failures and the exact source revision; inspect production prerequisites
   separately without accessing production data without authorization.

Do not enable administrative closure on a deployment with older ledger readers
that assume every attendance event has a time entry. Preserve device queues,
database records and a tested backup during rollout and rollback. Follow
`OFFLINE_DEPLOYMENT_CHECKLIST.md` after the blockers above have been resolved.

For local validation in PowerShell, run the server and browser suites
sequentially to avoid competing replica sets and browser processes:

```powershell
cd D:\Work_Time_Tracker\server
npm.cmd test
npm.cmd run typecheck
npm.cmd run build
cd ..\client
npm.cmd test
npm.cmd run build
$env:MONGOMS_VERSION = '8.2.6' # if this version is cached locally
$env:PLAYWRIGHT_CHROMIUM_EXECUTABLE = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
npm.cmd run test:e2e
```

Use an installed Playwright Chromium instead of the executable override where
appropriate. The MongoDB and browser paths above describe the local test machine,
not production deployment requirements.
