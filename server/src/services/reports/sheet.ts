import ExcelJS from 'exceljs';

/**
 * A report is described once as sheets of rows, then rendered to CSV or Excel. Builders never touch
 * file formats, and renderers never know about business rules.
 */
export type Fmt = 'hours' | 'money';
export type Cell =
  | string
  | number
  | null
  | { v: string | number | null; fmt?: Fmt; bold?: boolean; italic?: boolean; muted?: boolean; align?: 'left' | 'center' | 'right' };

export interface Row {
  cells: Cell[];
  /** Whole-row look: dark header band, light band, dark total bar, or a bold title. */
  kind?: 'header' | 'band' | 'total' | 'title';
  /** Excel only: merge these 1-based columns (inclusive) into one cell. */
  merge?: [number, number];
  /** Excel only: columns (1-based, inclusive) painted by `kind`; defaults to the whole sheet width. */
  fillCols?: [number, number];
}
export interface Sheet {
  name: string;
  widths: number[];
  rows: Row[];
}
export interface RenderedFile { filename: string; contentType: string; body: string | Buffer }

const NAVY = 'FF1E293B';
const SLATE = 'FF334155';
const BAND = 'FFE2E8F0';
const GOLD = 'FFB8860B';
const MUTED = 'FF64748B';

const norm = (c: Cell) => (c !== null && typeof c === 'object' ? c : { v: c });

/** Neutralizes spreadsheet formula injection from user-controlled text (names, job names). */
export const safeText = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

/** Characters Excel forbids in sheet names, max 31 chars, unique within the workbook. */
function sheetName(raw: string, used: Set<string>): string {
  const base = (raw.replace(/[\[\]:*?/\\]/g, ' ').trim() || 'Sheet').slice(0, 31);
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base.slice(0, 28)} ${i}`;
  used.add(name.toLowerCase());
  return name;
}

const csvField = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

function csvValue(c: Cell): string {
  const { v, fmt } = norm(c);
  if (v === null || v === '') return '';
  if (typeof v === 'number') return fmt ? v.toFixed(2) : String(v);
  return safeText(v);
}

/** Multiple sheets are separated by a blank line (CSV has no sheets). */
export function renderCsv(filename: string, sheets: Sheet[]): RenderedFile {
  // Every row is padded to the sheet width so all lines have the same number of columns.
  const blocks = sheets.map((s) =>
    s.rows
      .map((r) => Array.from({ length: Math.max(s.widths.length, r.cells.length) }, (_, i) => csvField(csvValue(r.cells[i] ?? null))).join(','))
      .join('\r\n'),
  );
  // BOM so Excel opens UTF-8 names correctly.
  return { filename, contentType: 'text/csv; charset=utf-8', body: `﻿${blocks.join('\r\n\r\n')}\r\n` };
}

export async function renderXlsx(filename: string, sheets: Sheet[]): Promise<RenderedFile> {
  const wb = new ExcelJS.Workbook();
  const used = new Set<string>();
  for (const sheet of sheets) {
    const ws = wb.addWorksheet(sheetName(sheet.name, used));
    sheet.widths.forEach((w, i) => (ws.getColumn(i + 1).width = w));
    const ncols = sheet.widths.length;

    for (const row of sheet.rows) {
      const r = ws.addRow(row.cells.map((c) => {
        const { v } = norm(c);
        return typeof v === 'string' ? safeText(v) : v;
      }));
      row.cells.forEach((c, i) => {
        const { fmt, bold, italic, muted, align } = norm(c) as Exclude<Cell, string | number | null>;
        const cell = r.getCell(i + 1);
        if (fmt === 'hours') cell.numFmt = '0.00';
        if (fmt === 'money') cell.numFmt = '$#,##0.00';
        cell.font = { ...(cell.font ?? {}), bold: bold || undefined, italic: italic || undefined, color: muted ? { argb: MUTED } : undefined };
        if (align) cell.alignment = { horizontal: align };
      });

      if (row.kind && row.kind !== 'title') {
        const fill = row.kind === 'header' ? NAVY : row.kind === 'total' ? SLATE : BAND;
        for (let i = row.fillCols?.[0] ?? 1; i <= (row.fillCols?.[1] ?? ncols); i++) {
          const cell = r.getCell(i);
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } };
          const dark = row.kind !== 'band';
          cell.font = { ...(cell.font ?? {}), bold: true, color: dark ? { argb: 'FFFFFFFF' } : cell.font?.color };
          if (row.kind === 'total') cell.border = { top: { style: 'medium', color: { argb: GOLD } } };
          if (row.kind === 'header' && i > 1) cell.alignment = { horizontal: 'center' };
        }
      }
      if (row.kind === 'title') r.getCell(1).font = { bold: true, size: 14 };
      if (row.merge) ws.mergeCells(r.number, row.merge[0], r.number, row.merge[1]);
    }
  }
  const body = Buffer.from(await wb.xlsx.writeBuffer());
  return { filename, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body };
}

/** ASCII-only, header-safe file name part. */
export const fileSafe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'report';
