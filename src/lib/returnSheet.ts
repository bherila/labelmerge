import { type SheetSpec, isSheetNumber, labelsPerPage, sheetFor } from './sheets'

export type CustomPaper = Pick<SheetSpec, 'pageWidth' | 'pageHeight' | 'labelWidth' | 'labelHeight' | 'columns' | 'rows' | 'leftMargin' | 'topMargin'> & { gapX: number, gapY: number }
export type ReturnSheet = string | CustomPaper
export const MAX_SHEETS = 100

export function validSheetCount(count: number): boolean {
  return Number.isInteger(count) && count >= 1 && count <= MAX_SHEETS
}

/** Labels already used on the first sheet. At least one must be left to print. */
export function validSkip(skip: number, spec: SheetSpec): boolean {
  return Number.isInteger(skip) && skip >= 0 && skip < labelsPerPage(spec)
}

export function customPaper(spec: SheetSpec): CustomPaper {
  const { pageWidth, pageHeight, labelWidth, labelHeight, columns, rows, leftMargin, topMargin } = spec
  return { pageWidth, pageHeight, labelWidth, labelHeight, columns, rows, leftMargin, topMargin, gapX: spec.hPitch - labelWidth, gapY: spec.vPitch - labelHeight }
}

/** Shared by the editor, PDF worker and saved-design parser. Only retain physical dimensions. */
export function parseSheet(value: unknown): ReturnSheet | null {
  if (isSheetNumber(value)) return sheetFor(value).thermal ? null : value
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { pageWidth, pageHeight, labelWidth, labelHeight, columns, rows, leftMargin, topMargin, gapX, gapY } = value as CustomPaper
  const paper = { pageWidth, pageHeight, labelWidth, labelHeight, columns, rows, leftMargin, topMargin, gapX, gapY }
  if (!Object.values(paper).every((n) => Number.isFinite(n) && n >= 0 && n <= 24)
    || !Number.isInteger(columns) || !Number.isInteger(rows) || columns * rows < 1 || columns * rows > 256
    || labelWidth < 0.5 || labelWidth > 8.5 || labelHeight < 0.5 || labelHeight > 12
    || leftMargin + columns * labelWidth + (columns - 1) * gapX > pageWidth + 1e-8
    || topMargin + rows * labelHeight + (rows - 1) * gapY > pageHeight + 1e-8) return null
  return paper
}

export function returnSpec(sheet: ReturnSheet): SheetSpec {
  const parsed = parseSheet(sheet)
  if (!parsed) throw new Error('Invalid label sheet.')
  if (typeof parsed === 'string') return sheetFor(parsed)
  const { gapX, gapY, ...grid } = parsed
  return { ...grid, hPitch: grid.labelWidth + gapX, vPitch: grid.labelHeight + gapY, thermal: false }
}

export function sheetKey(sheet: ReturnSheet): string {
  return typeof sheet === 'string' ? sheet : 'custom-' + Object.values(customPaper(returnSpec(sheet))).join('-')
}
