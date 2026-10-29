import { Schema, model } from 'mongoose';

/** Append-only history of manual timesheet changes. Never updated or deleted by the application. */
const auditSchema = new Schema(
  {
    entryId: { type: Schema.Types.ObjectId, ref: 'TimeEntry', required: true, index: true },
    editedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    action: { type: String, enum: ['create', 'edit', 'void'], required: true },
    // Human-readable values (names for job/work type, ISO instants for times).
    changes: [
      {
        _id: false,
        field: { type: String, required: true },
        from: { type: String, default: null },
        to: { type: String, default: null },
      },
    ],
    reason: { type: String, trim: true, maxlength: 200 },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export const TimeEntryAudit = model('TimeEntryAudit', auditSchema);
