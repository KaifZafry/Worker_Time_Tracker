import { Schema, model } from 'mongoose';

const timeEntrySchema = new Schema(
  {
    workerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    // Optional during the legacy migration; workerId remains the owning account.
    identityId: { type: Schema.Types.ObjectId, ref: 'WorkerIdentity', default: null },
    jobId: { type: Schema.Types.ObjectId, ref: 'Job', required: true, index: true },
    workTypeId: { type: Schema.Types.ObjectId, ref: 'WorkType', required: true },
    // Snapshot of the job's zone at clock-in, used for travel calculation.
    zoneId: { type: Schema.Types.ObjectId, ref: 'Zone', required: true },
    // UTC instants: server time for online clocks, validated device time for synchronized events.
    startedAt: { type: Date, required: true },
    endedAt: { type: Date, default: null },
    // A workday is the first segment plus every segment whose workdayId points at it. Each segment is one
    // payable interval; there is no separate parent record, so nothing can be counted twice. The first
    // segment, legacy records and manual entries leave these null (see utils/workday.ts).
    workdayId: { type: Schema.Types.ObjectId, ref: 'TimeEntry', default: null },
    workdayStartedAt: { type: Date, default: null },
    transitionId: { type: String },
    transitionFromId: { type: Schema.Types.ObjectId, ref: 'TimeEntry' },
    // Tailgate / safety meeting flag. No pay effect (Q13 default).
    isTailgate: { type: Boolean, default: false },
    // Worker's rate at clock-in, so later rate changes never rewrite history. Null = no rate set.
    hourlyRateCentsSnapshot: { type: Number, min: 0, default: null },
    // Paid at the regular rate; derived from the zone matrix at clock-in (Q4 default).
    travelMinutes: { type: Number, min: 0, default: 0 },
    // Set when an admin edits the entry; drives the "Edited" filter. Details live in TimeEntryAudit.
    editedAt: { type: Date, default: null },
    // Set when a too-short session is discarded by the worker. Voided entries are kept for the audit
    // trail but never counted, shown in timesheets/history, exported, or used for travel/overlap checks.
    voidedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// At most one open entry per worker, enforced by the database itself.
timeEntrySchema.index(
  { workerId: 1 },
  { unique: true, partialFilterExpression: { endedAt: { $type: 'null' } }, name: 'one_active_entry_per_worker' },
);
timeEntrySchema.index({ workerId: 1, startedAt: -1 });
timeEntrySchema.index({ workerId: 1, transitionId: 1 }, { unique: true, partialFilterExpression: { transitionId: { $type: 'string' } } });
// Segments belong to the day their workday started on, so date-range queries also search by this field.
timeEntrySchema.index({ workdayStartedAt: -1 }, { partialFilterExpression: { workdayStartedAt: { $type: 'date' } }, name: 'switched_segment_workday_start' });
timeEntrySchema.index({ workdayId: 1, startedAt: 1 }, { partialFilterExpression: { workdayId: { $type: 'objectId' } }, name: 'workday_segments' });
// Admin timesheet list (date range, newest first) and per-job views.
timeEntrySchema.index({ startedAt: -1 });
timeEntrySchema.index({ jobId: 1, startedAt: -1 });

export const TimeEntry = model('TimeEntry', timeEntrySchema);
