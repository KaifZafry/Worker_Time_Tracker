import { Schema, model } from 'mongoose';

const schema = new Schema({
  accountId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  eventId: { type: String, required: true },
  payloadHash: { type: String },
  // The exact client payload is retained for later audited reconciliation.
  originalPayload: { type: Schema.Types.Mixed },
  kind: { type: String, enum: ['conflict', 'flag'], required: true },
  identityId: { type: Schema.Types.ObjectId, ref: 'WorkerIdentity', required: true },
  jobId: { type: Schema.Types.ObjectId, ref: 'Job', required: true },
  workTypeId: { type: Schema.Types.ObjectId, ref: 'WorkType', required: true },
  action: { type: String, enum: ['in', 'switch', 'out', 'discard'], required: true },
  recordedAt: { type: Date, required: true },
  receivedAt: { type: Date, required: true },
  reason: { type: String, required: true },
  entryId: { type: Schema.Types.ObjectId, ref: 'TimeEntry', default: null },
  reviewedAt: { type: Date, default: null },
  reviewedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  reviewNote: { type: String, default: null },
  correctionAuditId: { type: Schema.Types.ObjectId, ref: 'TimeEntryAudit', default: null },
  closedAt: { type: Date, default: null },
  closedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  closureNote: { type: String, default: null },
}, { timestamps: true });
schema.index({ accountId: 1, eventId: 1, kind: 1 }, { unique: true });
schema.index({ reviewedAt: 1, receivedAt: -1 });
export const OfflineReview = model('OfflineReview', schema);
