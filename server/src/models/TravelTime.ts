import { Schema, model } from 'mongoose';

/** Symmetric: stored once per pair with zoneAId < zoneBId (string order). Missing doc = unknown. */
const travelTimeSchema = new Schema(
  {
    zoneAId: { type: Schema.Types.ObjectId, ref: 'Zone', required: true },
    zoneBId: { type: Schema.Types.ObjectId, ref: 'Zone', required: true },
    minutes: { type: Number, required: true, min: 0, max: 1440 },
  },
  { timestamps: true },
);
travelTimeSchema.index({ zoneAId: 1, zoneBId: 1 }, { unique: true });

export const TravelTime = model('TravelTime', travelTimeSchema);
