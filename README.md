# WSN TimeTracker

A worker time-management system for field crews. Workers clock in and out from their phones against jobs and work types; administrators manage workers, jobs, zones and travel times, review and correct timesheets, and export them.

Built with the MERN stack in TypeScript. Time is stored authoritatively on the server in UTC and reported in the organization's timezone.

> **Status:** under active, phased development. See [Roadmap](#roadmap) for what is implemented and what is not.

---

## Contents

- [Features](#features)
- [Tech stack](#tech-stack)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Scripts](#scripts)
- [Testing](#testing)
- [Architecture notes](#architecture-notes)
- [Security](#security)
- [API](#api)
- [Roadmap](#roadmap)
- [Open requirements](#open-requirements)
- [Backups](docs/BACKUPS.md)

## Features

**Worker app** (mobile-first, dark theme)
- Large circular **Clock In / Clock Out** button with job selection, work-type selection and a Tailgate / Safety Meeting toggle
- Live working timer that survives refreshes, reconnects and device changes (state is read from the server)
- **Continuous workday**: clock in once, use **Switch Task** to change job or work type during the day, clock out once. Works offline too.
- **Short sessions**: workers can clock out without a 15-minute minimum. Existing discarded records remain voided and auditable.
- **Incident reports** with a description and up to 5 photos (compressed on the device before upload)
- Confirmation before clocking out, and haptic feedback on supported phones
- **History** grouped by workday, with an audited **Edit Task** correction for a wrong job or work type, a this-week total and a rolling 14-day total

**Admin app** (light theme, navy sidebar)
- **Dashboard**: active workers, hours today / this week, attention alerts (open incidents, very short entries), incident reports with date range and photos, currently working with live timers, today's activity — updated live over Socket.IO
- **Manage**: work types, workers (hourly rate, password reset, deactivate / activate, delete), zones with a symmetric travel-time matrix, statutory holidays (BC pre-fill)
- **Jobs**: create / edit, active / completed lifecycle, search, per-job labour, travel and worker statistics
- **Timesheets**: filter by worker, job, work type, date range and *Edited*; paged (50 per page) with totals across the whole filter; add and edit entries; per-entry audit history
- **Payroll lock**: finalize payroll through a date; later worker corrections in that period need approval
- **Reports** (CSV and Excel): a **Job report** (hours and travel per worker), a **Worker Time Card** (weekly blocks, daily overtime, stat holidays, unpaid sick days and a pay stub) and a **Detailed entries** export

## Tech stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 18, Vite, TypeScript, Tailwind CSS, TanStack Query, React Router |
| Backend | Node.js, Express, TypeScript, Zod |
| Database | MongoDB with Mongoose |
| Auth | HTTP-only cookie session (JWT), bcrypt password hashing, role-based access control |
| Realtime | Socket.IO (signals only; data always comes from the REST API) |
| Uploads | `multer` with content-based image validation, MongoDB photo storage |
| Reports | CSV and Excel (`exceljs`), rendered from one neutral sheet model |
| Tests | Vitest, Supertest, in-memory MongoDB |


## Project structure

```
.
├── client/                 React single-page app
│   └── src/
│       ├── auth/           Auth context and role guard
│       ├── components/     Shared UI
│       ├── layouts/        AdminLayout (sidebar) and WorkerLayout (bottom tabs)
│       ├── lib/            API client, data hooks, formatting
│       └── pages/          admin/ and worker/ screens
├── server/
│   ├── src/
│   │   ├── config/         Environment validation, database connection
│   │   ├── models/         Mongoose schemas
│   │   ├── services/       Business logic (no HTTP concerns)
│   │   ├── controllers/    Thin request/response handlers
│   │   ├── validators/     Zod request schemas
│   │   ├── routes/         Route tables and role gates
│   │   ├── middleware/     Auth, validation, centralized error handling
│   │   ├── utils/          Time/timezone helpers, errors
│   │   └── scripts/        Seed script
│   └── tests/              Integration tests
└── docs/
    ├── API_CONTRACT.md     Endpoint reference
    └── OPEN_QUESTIONS.md   Unresolved business rules and assumptions
```

## Getting started

**Prerequisites:** Node.js 20+ and a MongoDB instance (local, Docker or Atlas).

Attendance writes require MongoDB transactions. For local development, start a
single-node replica set (the volume persists when the container stops):

```powershell
docker compose -f compose.mongo.yml up -d
docker compose -f compose.mongo.yml exec mongo mongosh --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]})"
```

Set `MONGODB_URI=mongodb://127.0.0.1:27017/timetracker?replicaSet=rs0` in
`server/.env`. Wait for the member to become primary before starting the API.
The `rs.initiate` command is for a fresh local volume only. For production use
a properly secured replica set or sharded deployment with transaction support;
do not run the local initiation command against an existing deployment. A
standalone MongoDB server cannot process transactional attendance writes.

```bash
# 1. Backend
cd server
cp .env.example .env          # then edit: JWT_SECRET, MONGODB_URI, seed admin credentials
npm install
npm run seed                  # creates the organization and the first admin
npm run dev                   # API on http://localhost:4000

# 2. Frontend (new terminal)
cd client
npm install
npm run dev                   # App on http://localhost:5173 (proxies /api to :4000)
```

Sign in with the admin account you seeded. Create workers under **Manage → Workers**; workers sign in at the same login page and are routed to the worker app.

> Change the placeholder `SEED_ADMIN_PASSWORD` in `.env.example` before seeding any shared or deployed environment.

## Configuration

All server settings are validated at startup (`server/src/config/env.ts`); the process exits with a clear message if they are invalid.

| Variable | Description | Default |
|----------|-------------|---------|
| `NODE_ENV` | `development`, `test` or `production` | `development` |
| `PORT` | API port | `4000` |
| `MONGODB_URI` | MongoDB connection string | *required* |
| `JWT_SECRET` | Session signing secret, at least 32 characters | *required* |
| `SESSION_HOURS` | Session lifetime in hours | `168` |
| `CLIENT_ORIGIN` | Allowed CORS origin for the web app | `http://localhost:5173` |
| `SHORT_ENTRY_MINUTES` | Legacy short-session discard and alert threshold; it does not restrict clock-out | `15` |
| `TASK_SWITCH_ENABLED` | Employee Switch Task (`true`/`false`). Turning it off never blocks finishing or syncing existing workdays | on; **off in production** |
| `PAYROLL_EXACT_FROM` | First workday (`YYYY-MM-DD`) paid from exact elapsed time; needs client approval, see Q25 in the open questions | unset (original rounding) |
| `UPLOAD_DIR` | Legacy disk photo directory (private); new incident photos are stored in MongoDB | `./uploads` |
| `SEED_ORG_NAME` / `SEED_ORG_TIMEZONE` | Organization created by `npm run seed`; timezone is an IANA name | `WSN` / `America/Vancouver` |
| `SEED_ADMIN_NAME` / `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` | First admin created by `npm run seed` (password ≥ 10 chars) | — |

Generate a secret with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`.

## Scripts

| Where | Command | Purpose |
|-------|---------|---------|
| `server` | `npm run dev` | Start the API with reload |
| `server` | `npm run build` / `npm start` | Compile to `dist/` and run |
| `server` | `npm run typecheck` | Type-check without emitting |
| `server` | `npm run seed` | Create organization and first admin (idempotent) |
| `server` | `npm test` | Run the integration test suite |
| `client` | `npm run dev` | Start Vite dev server |
| `client` | `npm run build` | Type-check and build for production |
| `client` | `npm test` | Run the component tests |

## Testing

```bash
cd server && npm test
```

The suite runs against an in-memory MongoDB (downloaded on first run), so no database setup is needed. It covers authentication and role enforcement, master-data CRUD, the one-active-session guarantee under concurrent requests, travel and sick-day rules, the short-session rule, timezone and DST handling, timesheet editing with audit, report generation (including the reference time card reproduced to the cent), incident upload validation, the dashboard, and Socket.IO authentication and event delivery.

```bash
cd client && npm test
```

The client suite (Vitest, Testing Library, jsdom) runs against a mocked `fetch`. It covers the clock flow end to end (job -> work type -> clock in, confirmed clock-out, short sessions, task switching), History corrections, the shared modal's focus and keyboard behaviour, and the formatting helpers. The client is also verified by type-checking and building.

An experimental offline attendance flow and its browser test are documented in
[Offline implementation status](docs/OFFLINE_IMPLEMENTATION_STATUS.md). Review
the documented recovery and deployment limitations before using it for attendance.

## Architecture notes

- **Server-authoritative time.** Clock-in and clock-out instants are set by the server; clients cannot supply them. The worker timer is computed from the server's `startedAt` and `serverNow`, corrected for device clock skew.
- **One active session per worker.** Enforced by a MongoDB *partial unique index* on `timeentries({ workerId })` where `endedAt` is `null`. Clock and manual timesheet writes also serialize per account in transactions before checking for overlapping entries; MongoDB must support transactions.
- **UTC storage, organization-timezone reporting.** Instants are stored in UTC. Calendar days (daily grouping, report ranges, sick days, holidays) are computed in the organization's IANA timezone, with DST-safe helpers in `server/src/utils/time.ts`. Admin timesheet inputs are wall-clock times in that timezone.
- **Overtime and pay.** The Worker Time Card applies daily overtime (first 10 h regular, 10-12 h at 1.5x, beyond 12 h at 2x), stat-holiday pay and travel using integer arithmetic. The rules live in one module, `server/src/services/reports/payRules.ts`, and were derived from the reference time card; see [docs/API_CONTRACT.md](docs/API_CONTRACT.md#pay-rules-used-by-the-time-card) and the open questions for what is still assumed.
- **Pay-rate snapshots.** Each time entry stores the worker's hourly rate at the time it was created, so later rate changes never rewrite history. Money is stored as integer cents.
- **Audit trail.** Manual timesheet creates and edits write an append-only `TimeEntryAudit` record with field-level before/after values, the editor and an optional reason. Edits use optimistic concurrency so a concurrent clock-out is never silently overwritten.
- **Continuous workday.** Each task is one `TimeEntry`; entries after the first point to it with `workdayId`. A switch closes one entry and opens the next at the same instant in one transaction. See [Task switching rollout](docs/TASK_SWITCHING_ROLLOUT.md).
- **Short sessions.** Sessions of any length can be saved. Discarding is only possible while a session is still under `SHORT_ENTRY_MINUTES`, so completed work cannot be erased; discarded sessions are voided (not deleted) and excluded from every total, export and check.
- **Realtime.** Socket.IO events carry no data, only a signal to refetch, so authorization is always enforced by the REST API. Sockets use the same session cookie and revocation rules; admins and workers are in separate rooms.
- **Layering.** Routes → validators → controllers → services → models. Controllers contain no business logic; every error is returned through one handler as `{ error: { code, message, details? } }`.

## Security

- Passwords hashed with bcrypt; login timing does not reveal whether an email exists and failures return a generic message.
- Session in an `HttpOnly`, `SameSite=Lax` (and `Secure` in production) cookie. Sessions are revoked immediately on password reset or deactivation via a per-user token version.
- Roles enforced on the server for every `/api/admin/**` and `/api/worker/**` route; the client route guard is a convenience only.
- Request bodies validated with Zod; unknown fields are stripped. Login is rate limited. `helmet` and a locked-down CORS origin are enabled.
- Contract values and pay rates are never returned by worker endpoints.
- Incident photos are validated by magic bytes (JPEG/PNG/WebP only), size- and count-limited, stored under server-generated names (no client-controlled paths), and only streamed to authenticated admins with a sandboxing `Content-Security-Policy`. Uploading is rate limited.
- CSV/Excel exports neutralize spreadsheet formula injection.

## API

See [docs/API_CONTRACT.md](docs/API_CONTRACT.md) for the endpoint reference.

## Roadmap

| Phase | Scope | Status |
|-------|-------|--------|
| 1 | Project setup, database, authentication, layouts | Done |
| 2 | Admin master data: work types, workers, zones and travel times, holidays | Done |
| 3 | Jobs | Done |
| 4 | Worker clock in/out, pickers, sick days | Done |
| 5 | Timesheets, history, audit, export | Done |
| 6 | Dashboard, incident reports with photos, short-session rule, live updates (Socket.IO) | Done |
| 7 | Hardening and deployment configuration (security review, production build, Docker/CI) | Planned |

## Open requirements

Several business rules are not specified by the reference designs and are **deliberately not implemented** until confirmed. They are tracked, with the assumptions currently in force, in [docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md): weekly overtime and pay-period rules, the start date for exact-minute pay, camp pay, load slips, and the exact fields and notification rules for incident reports.
