import { Schema, model } from 'mongoose';

/** An admin dismissed an attention alert. Global (shared by all admins), not per-user. */
const dismissalSchema = new Schema(
  {
    kind: { type: String, enum: ['short-entry', 'clock-in', 'clock-out', 'discarded'], required: true },
    refId: { type: Schema.Types.ObjectId, required: true },
    dismissedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
dismissalSchema.index({ kind: 1, refId: 1 }, { unique: true });

export const AlertDismissal = model('AlertDismissal', dismissalSchema);
