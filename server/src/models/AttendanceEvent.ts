import { Schema, model } from 'mongoose';

const schema = new Schema({
  accountId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  eventId: { type: String, required: true, maxlength: 100 },
  deviceId: { type: String },
  sessionId: { type: String },
  sequence: { type: Number, min: 0 },
  payloadHash: { type: String, required: true },
  resolutionId: { type: Schema.Types.ObjectId, ref: 'OfflineResolution', default: null },
  action: { type: String, enum: ['in', 'switch', 'out', 'discard'], required: true },
  recordedAt: { type: Date, required: true },
  receivedAt: { type: Date, required: true },
  entryId: { type: Schema.Types.ObjectId, ref: 'TimeEntry', default: null },
  outcome: { type: String, enum: ['accepted', 'closed'], default: 'accepted' },
  flags: { type: [String], default: [] },
});
schema.index({ accountId: 1, eventId: 1 }, { unique: true, name: 'attendance_event_idempotency' });
schema.index({ accountId: 1, deviceId: 1, sequence: 1 }, { unique: true, partialFilterExpression: { deviceId: { $type: 'string' }, sequence: { $type: 'number' } }, name: 'attendance_device_sequence' });
// Finds the segment a device session is currently on.
schema.index({ accountId: 1, sessionId: 1, sequence: -1 }, { name: 'attendance_session_events' });
export const AttendanceEvent = model('AttendanceEvent', schema);
