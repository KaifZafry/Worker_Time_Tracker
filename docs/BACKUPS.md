# Backups and restore

Everything the app owns lives in MongoDB (time entries, audit trail, workers, jobs, incident metadata, and new incident photos in `incidentphotos`). Include that collection in database backups. Older incident **photos** with UUID file keys still live in `UPLOAD_DIR` on the API host and must be backed up separately; existing files are not migrated automatically.

## 1. Managed backups (recommended: MongoDB Atlas)

1. Atlas → your cluster → **Backup** → enable **Continuous Cloud Backup** (point-in-time restore) on M10+, or **Cloud Backup snapshots** on the free/shared tiers where available.
2. Set the snapshot schedule to at least daily and retention to at least 30 days.
3. Restrict who can restore or delete snapshots (Atlas → Access Manager).

Time entries are payroll evidence, so aim for a recovery point of 24 hours or better.

## 2. Independent logical backup (any MongoDB)

Run from a machine with the [MongoDB Database Tools](https://www.mongodb.com/docs/database-tools/) installed. Never commit the URI; it contains credentials.

```bash
# Compressed single-file archive, dated
mongodump --uri "$MONGODB_URI" --archive="timetracker-$(date +%F).gz" --gzip

# Photos (only if UPLOAD_DIR is on a disk you control)
tar czf "uploads-$(date +%F).tgz" -C server uploads
```

PowerShell equivalent:

```powershell
mongodump --uri $env:MONGODB_URI --archive="timetracker-$(Get-Date -Format yyyy-MM-dd).gz" --gzip
```

Schedule it (cron / Task Scheduler / a scheduled CI job) and copy the archive somewhere other than the database host. Keep the last 7 daily and 4 weekly copies.

## 3. Restore drill (do this once, then quarterly)

An untested backup is not a backup. Always restore into a **scratch database first**, never straight over production.

```bash
# 1. Restore into a throwaway database
mongorestore --uri "$SCRATCH_MONGODB_URI" --archive=timetracker-2026-11-02.gz --gzip \
  --nsFrom 'timetracker.*' --nsTo 'restore_test.*'

# 2. Point a local API at it and check it works
cd server && MONGODB_URI="$SCRATCH_MONGODB_URI/restore_test" npm run dev
#    - an admin can sign in
#    - Timesheets for a known week shows the expected entry count and total hours
#    - the Worker Time Card for that week matches the last report you exported
```

Recovering production: restore into a new cluster/database, verify as above, then switch `MONGODB_URI` and redeploy. Bump `tokenVersion` for all users afterwards if the incident involved leaked credentials, so existing sessions are revoked.

## 4. After a restore

- Indexes are recreated by Mongoose on startup; the partial unique index `one_active_entry_per_worker` guarantees one open session per worker.
- Sessions that were open at backup time are still open. Review **Dashboard → Currently working** and fix stale ones from Timesheets.
