import { Schema, model, type InferSchemaType } from 'mongoose';

const workTypeSchema = new Schema(
  {
    // Not unique: the reference data contains two "Painting" types (OPEN_QUESTIONS Q12).
    name: { type: String, required: true, trim: true, maxlength: 80 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);

export type WorkTypeDoc = InferSchemaType<typeof workTypeSchema>;
export const WorkType = model('WorkType', workTypeSchema);
