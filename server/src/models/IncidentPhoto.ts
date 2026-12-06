import { Schema, model } from 'mongoose';

// Uploads are limited to 5 MB each, below MongoDB's 16 MB document limit.
// Store each photo separately so a five-photo report cannot exceed that limit.
const incidentPhotoSchema = new Schema(
  {
    data: { type: Buffer, required: true, select: false },
    contentType: { type: String, required: true },
  },
  { timestamps: true },
);

export const IncidentPhoto = model('IncidentPhoto', incidentPhotoSchema);
