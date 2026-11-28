import { Schema, model } from 'mongoose';

// A deferred clock-in is not an attendance entry or an acknowledgement.
const schema = new Schema({
  accountId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  eventId: { type: String, required: true },
  deviceId: { type: String, required: true },
  sessionId: { type: String, required: true },
  sequence: { type: Number, required: true },
  payloadHash: { type: String, required: true },
  payload: { type: Schema.Types.Mixed, required: true },
  receivedAt: { type: Date, required: true },
});
schema.index({ accountId: 1, eventId: 1 }, { unique: true });
schema.index({ accountId: 1, deviceId: 1 }, { unique: true });
export const PendingAttendanceIn = model('PendingAttendanceIn', schema);
