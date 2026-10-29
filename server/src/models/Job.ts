import { Schema, model } from 'mongoose';

export const JOB_STATUSES = ['active', 'completed'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

const jobSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    address: { type: String, trim: true, maxlength: 200, default: '' },
    zoneId: { type: Schema.Types.ObjectId, ref: 'Zone', required: true, index: true },
    // Admin-only, informational. Integer cents; null = not set.
    contractValueCents: { type: Number, min: 0, default: null },
    // Camp / off-island job: a campsite off the road. No pay or travel rule is attached yet.
    isCamp: { type: Boolean, default: false },
    status: { type: String, enum: JOB_STATUSES, default: 'active', index: true },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

export const Job = model('Job', jobSchema);
