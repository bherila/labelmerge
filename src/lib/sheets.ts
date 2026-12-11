/**
 * Avery sheet geometry, in inches. Every sheet here is US Letter (8.5" x 11").
 *
 * `topMargin`/`leftMargin` locate the top-left corner of the first label; `hPitch`/`vPitch`
 * are the distances from one label's corner to the next one's, so they include any gutter.
 */
export interface SheetSpec {
  labelWidth: number
  labelHeight: number
  columns: number
  rows: number
  topMargin: number
  leftMargin: number
  hPitch: number
  vPitch: number
}

export const PAGE_WIDTH_INCHES = 8.5
export const PAGE_HEIGHT_INCHES = 11

const LABEL_30_UP: SheetSpec = { labelWidth: 2.625, labelHeight: 1, columns: 3, rows: 10, topMargin: 0.5, leftMargin: 0.1875, hPitch: 2.75, vPitch: 1 }
const LABEL_20_UP: SheetSpec = { labelWidth: 4, labelHeight: 1, columns: 2, rows: 10, topMargin: 0.5, leftMargin: 0.15625, hPitch: 4, vPitch: 1 }
const LABEL_14_UP: SheetSpec = { labelWidth: 4, labelHeight: 1.33, columns: 2, rows: 7, topMargin: 0.83, leftMargin: 0.15625, hPitch: 4, vPitch: 1.33 }
const LABEL_10_UP: SheetSpec = { labelWidth: 4, labelHeight: 2, columns: 2, rows: 5, topMargin: 0.5, leftMargin: 0.15625, hPitch: 4, vPitch: 2 }
const LABEL_6_UP: SheetSpec = { labelWidth: 4, labelHeight: 3.33, columns: 2, rows: 3, topMargin: 0.5, leftMargin: 0.15625, hPitch: 4, vPitch: 3.33 }

/** Keyed by Avery product number; products that share a layout share a spec. */
export const SHEETS: Readonly<Record<string, SheetSpec>> = {
  '5160': LABEL_30_UP,
  '8160': LABEL_30_UP,
  '5161': LABEL_20_UP,
  '8161': LABEL_20_UP,
  '5162': LABEL_14_UP,
  '8162': LABEL_14_UP,
  '5163': LABEL_10_UP,
  '8163': LABEL_10_UP,
  '48163': LABEL_10_UP,
  '5164': LABEL_6_UP,
}

export const DEFAULT_SHEET = '48163'

export function isSheetNumber(value: unknown): value is string {
  return typeof value === 'string' && Object.hasOwn(SHEETS, value)
}

export function sheetFor(sheetNumber: string): SheetSpec {
  return SHEETS[sheetNumber] ?? (SHEETS[DEFAULT_SHEET] as SheetSpec)
}

export function labelsPerPage(spec: SheetSpec): number {
  return spec.rows * spec.columns
}

function formatInches(value: number): string {
  return value.toLocaleString('en-US', { maximumFractionDigits: 3 })
}

export function describeSheet(sheetNumber: string): string {
  const spec = sheetFor(sheetNumber)

  return `Avery ${sheetNumber} — ${formatInches(spec.labelHeight)}" × ${formatInches(spec.labelWidth)}" (${labelsPerPage(spec)} per page)`
}
