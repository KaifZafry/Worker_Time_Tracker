import { Schema, model, type InferSchemaType } from 'mongoose';

/** Single-tenant: exactly one Organization document. Holds the reporting timezone. */
const organizationSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    // IANA zone name; all timestamps are stored in UTC and reported in this zone.
    timezone: { type: String, required: true, default: 'America/Vancouver' },
    // Payroll for workdays up to and including this organization-local date (YYYY-MM-DD) is finalized.
    payrollLockedThrough: { type: String, default: null },
    // Append-only record of who moved the lock.
    payrollLockHistory: [{
      _id: false,
      lockedThrough: { type: String, default: null },
      changedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
      changedAt: { type: Date, required: true },
      note: { type: String, required: true },
    }],
  },
  { timestamps: true },
);

export type OrganizationDoc = InferSchemaType<typeof organizationSchema>;
export const Organization = model('Organization', organizationSchema);
