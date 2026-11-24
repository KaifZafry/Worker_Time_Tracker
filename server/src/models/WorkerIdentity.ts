import { Schema, model } from 'mongoose';

// Payroll identities are separate from login accounts.
const rateVersionSchema = new Schema(
  {
    effectiveAt: { type: Date, required: true },
    hourlyRateCents: { type: Number, min: 0, default: null },
  },
  { _id: false },
);
const workerIdentitySchema = new Schema(
  {
    accountId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, required: true, trim: true },
    label: { type: String, trim: true, default: '' },
    hourlyRateCents: { type: Number, min: 0, default: null },
    // A null rate is a known unset rate; absence of a version is unknown history.
    rateHistory: { type: [rateVersionSchema], default: [] },
    isActive: { type: Boolean, default: true },
    // At most one identity represents an account's pre-migration worker record.
    isLegacy: { type: Boolean, default: false },
  },
  { timestamps: true, optimisticConcurrency: true },
);

workerIdentitySchema.index(
  { accountId: 1 },
  { unique: true, partialFilterExpression: { isLegacy: true }, name: 'one_legacy_identity_per_account' },
);

export const WorkerIdentity = model('WorkerIdentity', workerIdentitySchema);
