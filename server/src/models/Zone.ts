import { Schema, model } from 'mongoose';

const zoneSchema = new Schema(
  { name: { type: String, required: true, trim: true, maxlength: 80 } },
  { timestamps: true },
);
zoneSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });

export const Zone = model('Zone', zoneSchema);
