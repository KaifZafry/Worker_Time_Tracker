import { Holiday } from '../models/Holiday.js';
import { AppError } from '../utils/AppError.js';
import { bcStatutoryHolidays } from '../utils/bcHolidays.js';

const toDto = (h: InstanceType<typeof Holiday>) => ({ id: h.id as string, date: h.date, label: h.label });

export async function listHolidays() {
  return (await Holiday.find().sort({ date: 1 })).map(toDto);
}

export async function createHoliday(date: string, label: string) {
  if (await Holiday.exists({ date })) throw AppError.conflict('A holiday already exists on that date');
  return toDto(await Holiday.create({ date, label }));
}

export async function deleteHoliday(id: string) {
  if (!(await Holiday.findByIdAndDelete(id))) throw AppError.notFound('Holiday not found');
}

/** Adds the year's BC holidays, skipping dates that already exist. */
export async function prefillBc(year: number) {
  const ops = bcStatutoryHolidays(year).map((h) => ({
    updateOne: { filter: { date: h.date }, update: { $setOnInsert: h }, upsert: true },
  }));
  await Holiday.bulkWrite(ops);
  return listHolidays();
}
