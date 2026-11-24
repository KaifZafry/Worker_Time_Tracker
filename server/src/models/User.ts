import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

export const ROLES = ['admin', 'worker'] as const;
export type Role = (typeof ROLES)[number];

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true, unique: true },
    phone: { type: String, trim: true },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ROLES, required: true, default: 'worker' },
    // Integer cents avoids float drift. Null = no rate set (the admin list shows no "$x/hr" for such workers).
    hourlyRateCents: { type: Number, min: 0, default: null },
    // UI shows "5 of 5 sick days remaining" / "Sick: 0/5". Allowance is per worker; usage is derived later.
    sickDaysAllowed: { type: Number, min: 0, default: 5 },
    isActive: { type: Boolean, default: true },
    // Bumped on password reset / deactivation to invalidate outstanding session cookies.
    tokenVersion: { type: Number, default: 0 },
    // Written inside each attendance transaction to serialize account mutations.
    attendanceRevision: { type: Number, default: 0, select: false },
    lastLoginAt: { type: Date },
  },
  { timestamps: true },
);

export type UserDoc = HydratedDocument<InferSchemaType<typeof userSchema>>;
export const User = model('User', userSchema);
