import { Schema, model } from 'mongoose';

/** Unpaid sick day (Q3). Consumes the worker's allowance; creates no time entry and no pay. */
const sickDaySchema = new Schema(
  {
    workerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    // Calendar date in the organization timezone, "YYYY-MM-DD".
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  },
  { timestamps: true },
);
sickDaySchema.index({ workerId: 1, date: 1 }, { unique: true });

export const SickDay = model('SickDay', sickDaySchema);
