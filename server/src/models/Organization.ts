import { Schema, model, type InferSchemaType } from 'mongoose';

/** Single-tenant: exactly one Organization document. Holds the reporting timezone. */
const organizationSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    // IANA zone name; all timestamps are stored in UTC and reported in this zone.
    timezone: { type: String, required: true, default: 'America/Vancouver' },
  },
  { timestamps: true },
);

export type OrganizationDoc = InferSchemaType<typeof organizationSchema>;
export const Organization = model('Organization', organizationSchema);
