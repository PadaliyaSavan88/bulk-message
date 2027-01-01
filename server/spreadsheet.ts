import * as XLSX from 'xlsx';
import type { ParsedUpload, Person } from '../shared/types.ts';
import { parseNumbers } from './phone.ts';

export interface Table { worksheets: string[]; worksheet: string; columns: string[]; rows: string[][] }

function cellText(cell: XLSX.CellObject | undefined): string {
  if (!cell || cell.v === undefined || cell.v === null) return '';
  // Long numbers are often displayed as 9.88E+09, so use the stored value.
  if (cell.t === 'n' && !XLSX.SSF.is_date(String(cell.z ?? ''))) return String(cell.v);
  return String(cell.w ?? cell.v).trim();
}

export function readTable(buffer: Buffer, filename: string, wanted?: string): Table {
  const isCsv = /\.csv$/i.test(filename);
  let book: XLSX.WorkBook;
  try {
    book = isCsv
      ? XLSX.read(buffer.toString('utf8').replace(/^\uFEFF/, ''), { type: 'string', raw: true })
      : XLSX.read(buffer, { type: 'buffer', cellNF: true });
  } catch {
    throw new Error("That file couldn't be read. Save it as .xlsx or .csv and try again.");
  }

  const grids = book.SheetNames.map((name) => ({ name, grid: toGrid(book.Sheets[name]) })).filter((s) => s.grid.length > 0);
  if (grids.length === 0) throw new Error('That file has no rows in it.');
  const { name, grid } = grids.find((s) => s.name === wanted) ?? grids[0];

  const width = Math.max(...grid.map((r) => r.length));
  // A phone number in the first row means there is no header row.
  const hasHeader = !grid[0].some((v) => parseNumbers(v).length > 0);
  const columns = uniqueNames(Array.from({ length: width }, (_, i) =>
    (hasHeader && cleanHeader(grid[0][i])) || `Column ${XLSX.utils.encode_col(i)}`));
  const rows = (hasHeader ? grid.slice(1) : grid).map((r) => columns.map((_, i) => r[i] ?? ''));
  if (rows.length === 0) throw new Error('That file has a header row but no people under it.');
  return { worksheets: grids.map((s) => s.name), worksheet: name, columns, rows };
}

// Braces and line breaks would break the {column} placeholders.
const cleanHeader = (v = '') => v.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();

function toGrid(ws: XLSX.WorkSheet): string[][] {
  if (!ws?.['!ref']) return [];
  const range = XLSX.utils.decode_range(ws['!ref']);
  const grid: string[][] = [];
  for (let r = range.s.r; r <= range.e.r; r++) {
    const row: string[] = [];
    for (let c = range.s.c; c <= range.e.c; c++) row.push(cellText(ws[XLSX.utils.encode_cell({ r, c })]));
    while (row.length && !row[row.length - 1]) row.pop();
    if (row.length) grid.push(row);
  }
  return grid;
}

function uniqueNames(names: string[]): string[] {
  const seen = new Set<string>();
  return names.map((name) => {
    let candidate = name;
    for (let n = 2; seen.has(candidate.toLowerCase()); n++) candidate = `${name} ${n}`;
    seen.add(candidate.toLowerCase());
    return candidate;
  });
}

export function describeTable(t: Table): ParsedUpload {
  const hits = t.columns.map((_, i) => t.rows.filter((r) => parseNumbers(r[i]).length > 0).length);
  const best = Math.max(...hits);
  const phoneCol = best > 0 ? t.columns[hits.indexOf(best)] : null;
  const others = t.columns.filter((c) => c !== phoneCol);
  const nameCol =
    others.find((c) => /^(full )?name$/i.test(c)) ??
    others.find((c) => /name|naam|member/i.test(c)) ??
    others.find((c) => t.rows.some((r) => /\p{L}{2,}/u.test(r[t.columns.indexOf(c)]))) ??
    null;
  return {
    worksheets: t.worksheets, worksheet: t.worksheet, columns: t.columns,
    rowCount: t.rows.length, sample: t.rows.slice(0, 5), guess: { nameCol, phoneCol },
  };
}

/** Everyone who can't be messaged, as an Excel file for calling or texting instead. */
export function exportUnreachable(people: Person[]): Buffer {
  const rows = people
    .filter((p) => p.status === 'not_on' || p.status === 'invalid')
    .map((p) => [p.name, p.phoneRaw, p.status === 'not_on' ? 'Not on WhatsApp' : 'Invalid number']);
  const ws = XLSX.utils.aoa_to_sheet([['Name', 'Number', 'Status'], ...rows]);
  ws['!cols'] = [{ wch: 28 }, { wch: 24 }, { wch: 18 }];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, ws, 'Not reachable');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}
