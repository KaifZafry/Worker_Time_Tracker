import { Schema, model } from 'mongoose';

const schema = new Schema({
  accountId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  eventId: { type: String, required: true, maxlength: 100 },
  payloadHash: { type: String, required: true },
  action: { type: String, enum: ['in', 'out'], required: true },
  recordedAt: { type: Date, required: true },
  receivedAt: { type: Date, required: true },
  entryId: { type: Schema.Types.ObjectId, ref: 'TimeEntry', required: true },
  flags: { type: [String], default: [] },
});
schema.index({ accountId: 1, eventId: 1 }, { unique: true, name: 'attendance_event_idempotency' });
export const AttendanceEvent = model('AttendanceEvent', schema);
