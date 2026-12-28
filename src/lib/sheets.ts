/**
 * Label stock geometry, in inches: Avery sheets, all US Letter (8.5" x 11"), and single thermal
 * labels from a roll, where each label is its own page.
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
  pageWidth: number
  pageHeight: number
  /** Fed one at a time by a thermal printer, so it can also be printed as ZPL. */
  thermal: boolean
}

export const PAGE_WIDTH_INCHES = 8.5
export const PAGE_HEIGHT_INCHES = 11

function letter(grid: Omit<SheetSpec, 'pageWidth' | 'pageHeight' | 'thermal'>): SheetSpec {
  return { ...grid, pageWidth: PAGE_WIDTH_INCHES, pageHeight: PAGE_HEIGHT_INCHES, thermal: false }
}

function thermal(width: number, height: number): SheetSpec {
  return { labelWidth: width, labelHeight: height, columns: 1, rows: 1, topMargin: 0, leftMargin: 0, hPitch: width, vPitch: height, pageWidth: width, pageHeight: height, thermal: true }
}

const LABEL_30_UP = letter({ labelWidth: 2.625, labelHeight: 1, columns: 3, rows: 10, topMargin: 0.5, leftMargin: 0.1875, hPitch: 2.75, vPitch: 1 })
const LABEL_20_UP = letter({ labelWidth: 4, labelHeight: 1, columns: 2, rows: 10, topMargin: 0.5, leftMargin: 0.15625, hPitch: 4, vPitch: 1 })
const LABEL_14_UP = letter({ labelWidth: 4, labelHeight: 1.33, columns: 2, rows: 7, topMargin: 0.83, leftMargin: 0.15625, hPitch: 4, vPitch: 1.33 })
const LABEL_10_UP = letter({ labelWidth: 4, labelHeight: 2, columns: 2, rows: 5, topMargin: 0.5, leftMargin: 0.15625, hPitch: 4, vPitch: 2 })
const LABEL_6_UP = letter({ labelWidth: 4, labelHeight: 3.33, columns: 2, rows: 3, topMargin: 0.5, leftMargin: 0.15625, hPitch: 4, vPitch: 3.33 })

/**
 * Keyed by Avery product number (products that share a layout share a spec), or by
 * `thermal-<width>x<height>`.
 */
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
  'thermal-4x6': thermal(4, 6),
  'thermal-4x4': thermal(4, 4),
  'thermal-4x3': thermal(4, 3),
  'thermal-4x2': thermal(4, 2),
  'thermal-3x2': thermal(3, 2),
  'thermal-3x1': thermal(3, 1),
  'thermal-2.25x1.25': thermal(2.25, 1.25),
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

/** What to call the stock in a sentence: `Avery 5160`, or `4" × 6" thermal`. */
export function sheetName(sheetNumber: string): string {
  const spec = sheetFor(sheetNumber)

  return spec.thermal ? `${formatInches(spec.labelWidth)}" × ${formatInches(spec.labelHeight)}" thermal` : `Avery ${sheetNumber}`
}

/** For file names: `avery-5160` or `thermal-4x6`. */
export function sheetSlug(sheetNumber: string): string {
  return sheetFor(sheetNumber).thermal ? sheetNumber : `avery-${sheetNumber}`
}

export function describeSheet(sheetNumber: string): string {
  const spec = sheetFor(sheetNumber)
  if (spec.thermal) {
    return `${formatInches(spec.labelWidth)}" × ${formatInches(spec.labelHeight)}"`
  }

  return `Avery ${sheetNumber} — ${formatInches(spec.labelHeight)}" × ${formatInches(spec.labelWidth)}" (${labelsPerPage(spec)} per page)`
}

/** Leave half an inch on each edge for cut marks and the printer's margins. */
export function fitsLetterProof(width: number, height: number): boolean {
  return width > 0 && height > 0 && width <= PAGE_WIDTH_INCHES - 1 && height <= PAGE_HEIGHT_INCHES - 1
}
