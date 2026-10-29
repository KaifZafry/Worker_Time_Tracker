import { WorkType } from '../models/WorkType.js';
import { AppError } from '../utils/AppError.js';

const toDto = (w: InstanceType<typeof WorkType>) => ({ id: w.id as string, name: w.name, isActive: w.isActive });

export async function listWorkTypes() {
  const docs = await WorkType.find().collation({ locale: 'en', strength: 2 }).sort({ name: 1, _id: 1 });
  return docs.map(toDto);
}

export async function createWorkType(name: string) {
  return toDto(await WorkType.create({ name }));
}

export async function updateWorkType(id: string, patch: { name?: string; isActive?: boolean }) {
  const doc = await WorkType.findByIdAndUpdate(id, { $set: patch }, { new: true, runValidators: true });
  if (!doc) throw AppError.notFound('Work type not found');
  return toDto(doc);
}
