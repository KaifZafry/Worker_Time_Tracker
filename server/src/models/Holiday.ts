import { Schema, model } from 'mongoose';

const holidaySchema = new Schema(
  {
    // Calendar date in the organization timezone, "YYYY-MM-DD" (not an instant).
    date: { type: String, required: true, unique: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    label: { type: String, required: true, trim: true, maxlength: 100 },
  },
  { timestamps: true },
);

export const Holiday = model('Holiday', holidaySchema);
