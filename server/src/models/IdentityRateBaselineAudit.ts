import { Schema, model } from 'mongoose';

// Records the administrator's verification, without backdating rate history.
const schema = new Schema({
  accountId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  identityId: { type: Schema.Types.ObjectId, ref: 'WorkerIdentity', required: true },
  verifiedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  effectiveAt: { type: Date, required: true },
  hourlyRateCents: { type: Number, default: null, min: 0 },
}, { timestamps: { createdAt: true, updatedAt: false } });
schema.index({ identityId: 1, effectiveAt: 1 });
export const IdentityRateBaselineAudit = model('IdentityRateBaselineAudit', schema);
