import { Schema, model } from 'mongoose';

/**
 * A worker's correction of the job/work type on their own completed segment. 'applied' rows took effect
 * immediately; 'pending' rows target finalized payroll and change nothing until an admin approves them.
 */
const schema = new Schema(
  {
    entryId: { type: Schema.Types.ObjectId, ref: 'TimeEntry', required: true },
    accountId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    fromJobId: { type: Schema.Types.ObjectId, ref: 'Job', required: true },
    fromWorkTypeId: { type: Schema.Types.ObjectId, ref: 'WorkType', required: true },
    toJobId: { type: Schema.Types.ObjectId, ref: 'Job', required: true },
    toWorkTypeId: { type: Schema.Types.ObjectId, ref: 'WorkType', required: true },
    reason: { type: String, required: true, trim: true, maxlength: 200 },
    status: { type: String, enum: ['applied', 'pending', 'approved', 'rejected'], required: true },
    decidedAt: { type: Date, default: null },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    decisionNote: { type: String, default: null, maxlength: 200 },
    // The field-level audit row written when the change took effect.
    auditId: { type: Schema.Types.ObjectId, ref: 'TimeEntryAudit', default: null },
  },
  { timestamps: true },
);
schema.index({ entryId: 1, createdAt: -1 });
schema.index({ entryId: 1 }, { unique: true, partialFilterExpression: { status: 'pending' }, name: 'one_pending_correction_per_entry' });
schema.index({ status: 1, createdAt: -1 });
export const TaskCorrection = model('TaskCorrection', schema);
