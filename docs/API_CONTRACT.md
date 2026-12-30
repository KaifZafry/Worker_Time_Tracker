# API contract

Base path `/api`. JSON only. Session is the HTTP-only cookie `wt_session`.
All errors: `{ "error": { "code": string, "message": string, "details"?: any } }`.

## Phase 1 (implemented)
| Method | Path | Auth | Body | Success |
|--------|------|------|------|---------|
| GET | /health | none | | 200 `{ok:true}` |
| POST | /auth/login | none (rate-limited 20/15min) | `{email, password}` | 200 `{user}` + Set-Cookie; 401 generic on any failure |
| POST | /auth/logout | none | | 204, cookie cleared |
| GET | /auth/me | any | | 200 `{user:{id,name,email,role}}` |
| * | /admin/** | role `admin` | | 403 for workers |
| * | /worker/** | role `worker` | | 403 for admins |

## Phase 2 (implemented, all admin-only)
| Method | Path | Notes |
|--------|------|-------|
| GET/POST | /admin/work-types | `{name}`; duplicate names allowed (Q12) |
| PATCH | /admin/work-types/:id | `{name?, isActive?}` |
| GET/POST | /admin/workers | create: `{name,email,password(min 8),phone?,hourlyRate?}`; rate in dollars on the wire, cents in DB; 409 on duplicate email |
| PATCH | /admin/workers/:id | `{name?,email?,phone?,hourlyRate?|null,sickDaysAllowed?}` |
| POST | /admin/workers/:id/reset-password | `{password}`; 204; revokes the worker's sessions |
| POST | /admin/workers/:id/deactivate, /activate | deactivate revokes sessions |
| DELETE | /admin/workers/:id | 409 if the worker has time entries |
| GET/POST | /admin/zones | GET returns `{zones, travelTimes}`; names unique case-insensitively |
| PATCH/DELETE | /admin/zones/:id | delete 409 if jobs use it; removes its travel times |
| PUT | /admin/travel-times | `{zoneAId,zoneBId,minutes|null}`; symmetric, null clears (Q15) |
| GET/POST | /admin/holidays | `{date:'YYYY-MM-DD',label}`; 409 on duplicate date |
| DELETE | /admin/holidays/:id | |
| POST | /admin/holidays/prefill-bc | `{year}`; idempotent |

## Phase 3 (implemented, admin-only)
| Method | Path | Notes |
|--------|------|-------|
| GET | /admin/jobs?status=active\|completed\|all&q= | q matches name/address (case-insensitive, escaped). Returns `stats {labourHours, travelHours, loads, workers}` |
| POST | /admin/jobs | `{name, zoneId, address?, contractValue?, isCamp?}`; zone must exist |
| PATCH | /admin/jobs/:id | any of the above; `contractValue:null` clears |
| POST | /admin/jobs/:id/complete, /reopen | manual status change |

Stats come from `timeentries` (`jobId, workerId, startedAt, endedAt`): finished entries only. `travelHours` and `loads` are 0 until Q4/Q5.
`contractValue` is admin-only and must never be returned by worker endpoints. `isCamp` has no rule attached yet.

## Phase 4 (implemented, worker-only)
| Method | Path | Notes |
|--------|------|-------|
| GET | /worker/clock | `{serverNow, active|null, sick{allowed,used,remaining,recordedToday}}`; timer = serverNow - active.startedAt |
| POST | /worker/clock/in | `{jobId, workTypeId, isTailgate?}` 201 returns status. No time fields accepted. 409 if already clocked in / job completed / type inactive |
| POST | /worker/clock/out | atomic; 409 if not clocked in |
| GET | /worker/jobs | active jobs, recently used first; no contract data |
| GET | /worker/work-types | active types |
| POST | /worker/sick-days | unpaid, today only, one per day, within yearly allowance, not while clocked in |

Admin `GET /admin/workers` now includes `sickDaysUsed`.
`TimeEntry`: `workerId, jobId, workTypeId, zoneId, startedAt, endedAt|null, isTailgate, hourlyRateCentsSnapshot, travelMinutes`. Partial unique index `one_active_entry_per_worker` on `{workerId}` where `endedAt` is null.

## Phase 5 (implemented)
Times in requests are wall-clock `YYYY-MM-DDTHH:mm` in the organization timezone; responses carry both UTC ISO instants and `startedLocal`/`endedLocal`, plus `timezone`. Date filters are `YYYY-MM-DD`, inclusive, in the organization timezone.

| Method | Path | Notes |
|--------|------|-------|
| GET | /admin/timesheets | filters: `workerId, jobId, workTypeId, from, to, edited=true`; paging: `page` (1-based, default 1), `pageSize` (default 50, max 200). Default range: last 14 days. Newest first. Returns `{timezone, range, count, page, pageSize, totalPages, totalHours, entries[]}`; `count` and `totalHours` cover the whole filter across all pages (not just `entries`); `totalHours` is labour of finished entries only |
| POST | /admin/timesheets | `{workerId, jobId, workTypeId, startedAt, endedAt, isTailgate?, travelMinutes?}`; rejects overlaps, future times, end <= start, > 7 days. Snapshots the worker's current rate. Writes an audit record |
| PATCH | /admin/timesheets/:id | any of `jobId, workTypeId, startedAt, endedAt, isTailgate, travelMinutes, reason`; can close an open entry; 400 if nothing changed; 409 on overlap or concurrent change. Marks the entry Edited and writes field-level audit |
| GET | /admin/timesheets/:id/audit | newest first: `{action, at, editedBy, reason, changes[{field,from,to}]}` |
| GET | /worker/history | `?days=` (default 90, max 366). `{timezone, weekMinutes, period{from,to,minutes}, days[{date,totalMinutes,entries[]}]}`; own entries only, no pay data. Week starts Monday; `period` is a rolling 14 days |

Entry `hourlyRate` is the snapshot taken when the entry was created. Editing job/start/end does not recalculate `travelMinutes`.

## Reports and exports (admin-only)
`GET /admin/reports/export?type=job|timecard|entries&format=csv|xlsx&from&to&jobId&workerId&workTypeId` returns an attachment (`Cache-Control: no-store`, ASCII-safe file name). `from`/`to` are inclusive org-timezone dates (default: last 14 days). Only finished, non-voided entries are included. All user-controlled text is protected against spreadsheet formula injection.

| `type` | Required | Filters used | Layout |
|--------|----------|--------------|--------|
| `job` | `jobId` | `from`, `to` | Job name + period, then Date / Worker / Time In / Time Out / Hours Worked / Travel Time per entry, a per-worker Hours/Travel summary, and a TOTAL bar |
| `timecard` | — | `workerId` (omit for one card per worker with activity), `from`, `to` | "<Organization name> Time Card" with Period Ending, week blocks (daily rows, STAT holiday rows, unpaid Sick rows, Week Total with `Reg / D-OT 1.5× / D-OT 2×` breakdown), Totals, Pay Stub, base-rate footnote. Excel: one sheet per worker; CSV: cards separated by a blank line |
| `entries` | — | `workerId`, `jobId`, `workTypeId`, `from`, `to` | Worker / Job / Work Type / Clock In / Clock Out / Hours / Camp Nights / Camp $ (newest first) + Total |

Excel output is styled like the reference sheets (navy header bands, light week bands, slate total bar, `0.00` and `$#,##0.00` number formats). CSV pads every row to the same column count and uses 2-decimal numbers without currency symbols.

### Pay rules used by the time card
Derived from the reference time card and verified to reproduce it exactly (`server/src/services/reports/payRules.ts`, `tests/payrules.test.ts`):
- Hours are grouped by the local day an entry **started** on, then split per day: first **10.00 h** regular, **10–12 h at 1.5×**, beyond **12 h at 2×**.
- **Original rounding:** each entry's hours are rounded to 2 decimals **before** rates are applied (the reference's $129.60 and $1,288.80 require this); money is integer cents.
- **Exact rounding:** elapsed time is summed exactly and only the final amounts are rounded. It applies to workdays on or after `PAYROLL_EXACT_FROM`, and always to workdays with a task switch. Unset means original rounding for all other days.
- **Stat pay** = 8.00 h × the worker's current rate for each statutory holiday (Settings) inside the period.
- **Travel** is paid at the regular rate. **Sick days** are shown but unpaid.
- Each day is priced at the rate snapshot of its first entry; if rates differ within the period the stub shows one set of lines per rate.
- Weeks run Monday–Sunday. Camp and Notes columns are present but blank (no rule yet).

## Phase 6 (implemented)

### Short sessions (`SHORT_ENTRY_MINUTES`, default 15; a legacy discard and alert threshold only)
| Method | Path | Notes |
|--------|------|-------|
| POST | /worker/clock/out | saves a session of any length |
| POST | /worker/clock/discard | voids the open session as uncounted. Only while it is still under the minimum (else 409), so real work cannot be erased. The entry is kept with `voidedAt` and an audit record (`action: "void"`) |

`GET /worker/clock` `active` now includes `minimumMinutes` and `canClockOutAt`. Voided entries are excluded from timesheets, history, exports, job statistics, overlap checks, travel calculation and edits.

### Incidents
| Method | Path | Notes |
|--------|------|-------|
| POST | /worker/incidents | `multipart/form-data`: `description` (1–2000, required), `jobId?`, `photos` (0–5 files, each ≤ 5 MB). Photos are validated by magic bytes (JPEG/PNG/WebP), not by the declared type, and stored under server-generated names. Defaults the job to the worker's active job. Rate limited |
| GET | /admin/incidents | `?from&to` (org-timezone dates, default today) → `{timezone, range, incidents[{id, worker, job, description, createdAt, status, acknowledgedBy, photos[urls]}]}` |
| GET | /admin/incidents/:id/photos/:index | admin-only image stream (`Content-Security-Policy: sandbox`, `nosniff`); photos are never publicly served |
| POST | /admin/incidents/:id/acknowledge | idempotent; 204 |

### Dashboard
| Method | Path | Notes |
|--------|------|-------|
| GET | /admin/dashboard | `{timezone, serverNow, today, stats{activeNow, workersToday, hoursToday, hoursWeek}, attention[], currentlyWorking[], activity[], entryCountToday}`. Hours include still-running entries up to now; the week starts Monday |
| POST | /admin/alerts/dismiss | `{kind:"short-entry"|"clock-in"|"clock-out"|"discarded", refId}` (refId = entry id); global (all admins); 204 |

`attention[]` = open incidents + today's clock-in (still working), clock-out and discarded-session events, open sessions running over 12 h (`long-running`, clears on clock-out, not dismissable) + finished, non-voided entries under the minimum from the last 7 days that nobody dismissed. Each item: `{kind, refId, at, message}`. Incident alerts clear when acknowledged.

### Realtime (Socket.IO, same origin, path `/socket.io`)
Authenticated with the same session cookie (unauthenticated or revoked sessions are rejected). Events carry **no data**, only a signal to refetch:
- `dashboard:changed` → admins only (clock in/out/discard, timesheet add/edit, incident create/acknowledge, alert dismiss)
- `clock:changed` → the affected worker's devices

Production reverse proxies must forward WebSocket upgrades on `/socket.io`.

## Continuous workday, task switching and corrections

One clock-in, any number of task switches and one clock-out form a **workday**. Each task is its own `TimeEntry`. The first has `workdayId: null`; later ones carry `workdayId` (the first entry's id) and `workdayStartedAt`. There is no parent record. A switch ends one entry and starts the next at the same instant, keeping the identity and rate snapshot. A workday belongs to the organization-local day it started on.

| Method | Path | Notes |
|--------|------|-------|
| POST | /worker/clock/switch-task | `{jobId, workTypeId, expectedEntryId, transitionId}`. Atomic. Repeating a `transitionId` returns the original result. 409 if the worker is not on `expectedEntryId`, or the task is unchanged or unavailable. Refused while `TASK_SWITCH_ENABLED` is off |
| PATCH | /worker/history/:entryId/task | `{jobId, workTypeId, reason, expectedVersion}`; own finished entries only. 200 `{status:"applied"}`, or 202 `{status:"pending"}` when payroll is finalized. 409 on a stale version. Any other field, such as a time or rate, is rejected with 400 |
| GET | /admin/task-corrections | corrections awaiting a decision |
| POST | /admin/task-corrections/:id/approve, /reject | `{note}` |
| GET/PUT | /admin/payroll-lock | PUT `{lockedThrough: 'YYYY-MM-DD'\|null, note}`; each change is kept in the history. Entries in a finalized period cannot be added or edited |

`GET /worker/clock` adds `taskSwitchEnabled` and, on `active`, `taskStartedAt` and `deviceTracked`; `active.startedAt` is the start of the workday. `GET /worker/history` adds `days[].workdays[]` and, per entry, `version`, `canCorrect`, `needsApproval` and `correction`. `GET /admin/timesheets` adds `totalMinutes` and, per entry, `workdayId`, `workdayStartedLocal` and `isSwitched`.

`POST /worker/clock/sync` accepts the action `switch`; its `jobId`/`workTypeId` are the **new** task. It names the task being left with either `predecessorId` (the event that started it) or `serverEntryId` (a task started on the server). A complete offline workday is committed in one transaction.

## Planned (routers mount under `/admin` and `/worker`)
- Nothing further planned for the API beyond Phase 7 (hardening and deployment).

## Planned collections
Organization, User, WorkType, Zone, TravelTime, Job, TimeEntry (partial unique index `{workerId}` where `endedAt: null`; `hourlyRateCentsSnapshot`), TimeEntryAudit, SickDay, Holiday. All exist as of Phase 5.
