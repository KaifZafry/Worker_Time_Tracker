import { Schema, model } from 'mongoose';

/** A work-site incident reported by a worker, with optional photos. Shown to admins as an attention alert. */
const incidentSchema = new Schema(
  {
    workerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    // The job the incident relates to (explicit, or the worker's active job at the time). Optional.
    jobId: { type: Schema.Types.ObjectId, ref: 'Job', default: null },
    description: { type: String, required: true, trim: true, maxlength: 2000 },
    photos: [
      {
        _id: false,
        key: { type: String, required: true }, // server-generated storage key, never client-supplied
        contentType: { type: String, required: true },
        size: { type: Number, required: true },
      },
    ],
    // open = needs attention; acknowledged = an admin has seen it.
    status: { type: String, enum: ['open', 'acknowledged'], default: 'open', index: true },
    acknowledgedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    acknowledgedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
incidentSchema.index({ createdAt: -1 });

export const Incident = model('Incident', incidentSchema);
