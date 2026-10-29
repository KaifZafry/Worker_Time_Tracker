import { AppError } from '../../utils/AppError.js';
import { buildEntriesReport } from './entriesReport.js';
import { buildJobReport } from './jobReport.js';
import { fileSafe, renderCsv, renderXlsx, type RenderedFile, type Sheet } from './sheet.js';
import { buildTimeCards } from './timeCard.js';

export const REPORT_TYPES = ['job', 'timecard', 'entries'] as const;
export type ReportType = (typeof REPORT_TYPES)[number];
export type ReportFormat = 'csv' | 'xlsx';

export interface ReportRequest {
  type: ReportType;
  format: ReportFormat;
  from?: string;
  to?: string;
  jobId?: string;
  workerId?: string;
  workTypeId?: string;
}

/** Builds the requested report as a downloadable CSV or Excel file. */
export async function buildReport(req: ReportRequest): Promise<RenderedFile> {
  let sheets: Sheet[];
  let base: string;

  if (req.type === 'job') {
    if (!req.jobId) throw AppError.badRequest('Choose a job for the job report');
    const r = await buildJobReport({ jobId: req.jobId, from: req.from, to: req.to });
    sheets = r.sheets;
    base = `job-report_${fileSafe(r.name)}_${r.from}_${r.to}`;
  } else if (req.type === 'timecard') {
    const r = await buildTimeCards({ workerId: req.workerId, from: req.from, to: req.to });
    sheets = r.sheets;
    base = `time-card_${fileSafe(r.label)}_${r.to}`;
  } else {
    const r = await buildEntriesReport(req);
    sheets = r.sheets;
    base = `time-entries_${r.from}_${r.to}`;
  }
  const filename = `${base}.${req.format}`;
  return req.format === 'xlsx' ? renderXlsx(filename, sheets) : renderCsv(filename, sheets);
}
