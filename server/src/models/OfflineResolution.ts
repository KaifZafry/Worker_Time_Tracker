import { Schema, model } from 'mongoose';

const schema = new Schema({
  accountId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  deviceId: { type: String, required: true },
  sessionId: { type: String, required: true },
  eventIds: { type: [String], required: true },
  entryId: { type: Schema.Types.ObjectId, ref: 'TimeEntry', required: true },
  correctionAuditId: { type: Schema.Types.ObjectId, ref: 'TimeEntryAudit', required: true },
  adminId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  note: { type: String, required: true },
  reversedAt: { type: Date, default: null },
  reversedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  reversalNote: { type: String, default: null },
  reversalAuditId: { type: Schema.Types.ObjectId, ref: 'TimeEntryAudit', default: null },
  previousCorrections: [{ _id: false, entryId: { type: Schema.Types.ObjectId, ref: 'TimeEntry', required: true }, correctionAuditId: { type: Schema.Types.ObjectId, ref: 'TimeEntryAudit', required: true }, adminId: { type: Schema.Types.ObjectId, ref: 'User', required: true }, note: { type: String, required: true }, reversedAt: { type: Date, required: true }, reversedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true }, reversalNote: { type: String, required: true }, reversalAuditId: { type: Schema.Types.ObjectId, ref: 'TimeEntryAudit', required: true } }],
}, { timestamps: true });
schema.index({ accountId: 1, deviceId: 1, sessionId: 1 }, { unique: true });
schema.index({ entryId: 1 }, { unique: true });
export const OfflineResolution = model('OfflineResolution', schema);
