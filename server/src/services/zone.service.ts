import mongoose from 'mongoose';
import { TravelTime } from '../models/TravelTime.js';
import { Zone } from '../models/Zone.js';
import { AppError } from '../utils/AppError.js';

const toDto = (z: InstanceType<typeof Zone>) => ({ id: z.id as string, name: z.name });
/** Canonical order so (A,B) and (B,A) are the same record. */
const pair = (a: string, b: string) => (a < b ? [a, b] : [b, a]) as [string, string];

/** Zones in creation order (matches the matrix row/column order) plus all known travel times. */
export async function listZonesWithTravel() {
  const [zones, times] = await Promise.all([Zone.find().sort({ _id: 1 }), TravelTime.find()]);
  return {
    zones: zones.map(toDto),
    travelTimes: times.map((t) => ({ zoneAId: t.zoneAId.toString(), zoneBId: t.zoneBId.toString(), minutes: t.minutes })),
  };
}

export async function createZone(name: string) {
  return toDto(await Zone.create({ name }));
}

export async function renameZone(id: string, name: string) {
  const z = await Zone.findByIdAndUpdate(id, { name }, { new: true, runValidators: true });
  if (!z) throw AppError.notFound('Zone not found');
  return toDto(z);
}

export async function deleteZone(id: string) {
  const inUse = await mongoose.connection
    .collection('jobs')
    .countDocuments({ zoneId: new mongoose.Types.ObjectId(id) }, { limit: 1 });
  if (inUse) throw AppError.conflict('Zone is used by jobs');
  const z = await Zone.findByIdAndDelete(id);
  if (!z) throw AppError.notFound('Zone not found');
  await TravelTime.deleteMany({ $or: [{ zoneAId: id }, { zoneBId: id }] });
}

/** minutes=null clears the pair (unknown). */
export async function setTravelTime(a: string, b: string, minutes: number | null) {
  if (a === b) throw AppError.badRequest('A zone cannot have travel time to itself');
  const [lo, hi] = pair(a, b);
  const count = await Zone.countDocuments({ _id: { $in: [lo, hi] } });
  if (count !== 2) throw AppError.notFound('Zone not found');
  if (minutes === null) await TravelTime.deleteOne({ zoneAId: lo, zoneBId: hi });
  else await TravelTime.updateOne({ zoneAId: lo, zoneBId: hi }, { $set: { minutes } }, { upsert: true });
  return { zoneAId: lo, zoneBId: hi, minutes };
}
