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

function letter(labelWidth: number, labelHeight: number, columns: number, rows: number, hPitch = labelWidth, vPitch = labelHeight): SheetSpec {
  const pageWidth = PAGE_WIDTH_INCHES
  const pageHeight = PAGE_HEIGHT_INCHES
  const leftMargin = (pageWidth - labelWidth - (columns - 1) * hPitch) / 2
  const topMargin = (pageHeight - labelHeight - (rows - 1) * vPitch) / 2
  return { labelWidth, labelHeight, columns, rows, hPitch, vPitch, leftMargin, topMargin, pageWidth, pageHeight, thermal: false }
}

function thermal(width: number, height: number): SheetSpec {
  return { labelWidth: width, labelHeight: height, columns: 1, rows: 1, topMargin: 0, leftMargin: 0, hPitch: width, vPitch: height, pageWidth: width, pageHeight: height, thermal: true }
}

// Product numbers and outlines: https://www.avery.com/templates/<first product>.
// Keep fractional pitches exact through the last row. Each alias retains its own printer profile.
export const AVERY = [
  { purpose: 'Address', spec: letter(2.625, 1, 3, 10, 2.75), products: '5160 15509 15660 15700 15960 16460 16790 18160 18260 18660 22837 28660 38260 45160 48160 48460 48860 48960 5136 5260 55160 5520 55360 5620 5630 5660 58160 58660 5960 6240 6521 6525 6526 6585 80509 8160 8215 8250 8460 85560 8620 8660 88560 8860 8920 95520 95915'.split(' ') },
  { purpose: 'Address', spec: letter(4, 1, 2, 10, 4.1875), products: '5161 5261 5909 5961 8161 8461'.split(' ') },
  { purpose: 'Address', spec: letter(4, 4 / 3, 2, 7, 4.1875), products: '5162 18262 48462 5262 5522 5962 6445 6455 8162 8462 95522'.split(' ') },
  { purpose: 'Shipping', spec: letter(4, 2, 2, 5, 4.1875), products: '5163 15513 15702 16791 18163 18863 48163 48263 48363 48807 48863 5137 5263 55163 5523 55463 5613 58163 5963 6427 6527 6528 8163 8253 8363 8463 85563 8923 95523 95910 95945'.split(' ') },
  { purpose: 'Shipping', spec: letter(4, 10 / 3, 2, 3, 4.1875), products: '5164 15264 32134 48464 48864 5264 55164 5524 55464 58164 6436 8164 8254 8464 8564 95905 95940'.split(' ') },
  { purpose: 'Return address', spec: letter(1.75, 0.5, 4, 20, 2.0625), products: '5167 15667 18167 18667 22892 48267 48467 48867 5139 5267 5667 5967 64507 8167 8667 8867 8927 95667'.split(' ') },
  { purpose: 'Return address', spec: letter(1.75, 2 / 3, 4, 15, 2.0625), products: '5195 15695 18195 18294 18695 48806 5155 6430 6520 6523 6524 8195 88695'.split(' ') },
  { purpose: 'Shipping · half sheet', spec: letter(8.5, 5.5, 1, 2), products: '5126 15516 18126 48126 48808 5138 5526 5912 5917 6440 8126 8426 95526 95900 95930'.split(' ') },
  { purpose: 'Shipping', spec: letter(3.5, 5, 2, 2, 4), products: '5168 27950 8168 95935'.split(' ') },
  { purpose: 'File folder', spec: letter(3.4375, 2 / 3, 2, 15, 4), products: '5266 5066 5166 5666 5766 5866 5966 6466 6500'.split(' ') },
  { purpose: 'Name badge', spec: letter(3.375, 7 / 3, 2, 4, 3.75, 2.5), products: '5395 25395 42395 45395 48395 8395 85395 88395'.split(' ') },
  { purpose: 'Square', spec: letter(2, 2, 3, 4, 2.625, 31 / 12), products: '22806 22565 22816 22853 22960 5908 64503 64510'.split(' ') },
  { purpose: 'Full sheet', spec: letter(8.5, 11, 1, 1), products: '5165 15265 15665 18665 22512 48809 5265 5353 64506 8165 8255 8465 8665 95920'.split(' ') },
]

export const SHEETS: Readonly<Record<string, SheetSpec>> = {
  ...Object.fromEntries(AVERY.flatMap(({ products, spec }) => products.map((id) => [id, spec]))),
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
  return isSheetNumber(sheetNumber) ? SHEETS[sheetNumber]! : SHEETS[DEFAULT_SHEET]!
}

export function labelsPerPage(spec: SheetSpec): number {
  return spec.rows * spec.columns
}

function formatInches(value: number): string {
  return value.toLocaleString('en-US', { maximumFractionDigits: 3 })
}

/** What to call the stock in a sentence: `Avery 5160`, or `4" × 6" thermal`. */
export function sheetName(sheetNumber: string): string {
  if (sheetNumber.startsWith('custom-')) return 'Custom sheet'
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

  return `Avery ${sheetNumber} — ${formatInches(spec.labelWidth)}" × ${formatInches(spec.labelHeight)}" (${labelsPerPage(spec)} per page)`
}

/** Leave half an inch on each edge for cut marks and the printer's margins. */
export function fitsLetterProof(width: number, height: number): boolean {
  return width > 0 && height > 0 && width <= PAGE_WIDTH_INCHES - 1 && height <= PAGE_HEIGHT_INCHES - 1
}

function normalizeQuery(query: string): string {
  return query.toLowerCase().replace(/avery|["″]|\bin(ches)?\b/g, '').replace(/[×✕]/g, 'x')
    .replace(/[½⅓⅔¼¾⅜⅝⅞]/g, (c) => ' ' + (['1/2', '1/3', '2/3', '1/4', '3/4', '3/8', '5/8', '7/8']['½⅓⅔¼¾⅜⅝⅞'.indexOf(c)] ?? ''))
    .replace(/(?:(\d+)[ -]+)?(\d+)\/(\d+)/g, (_, whole, n, d) => formatInches(Number(whole ?? 0) + Number(n) / Number(d)))
    .replace(/\s*x\s*/g, 'x').trim()
}

/** One result per layout, selecting the product number the person actually entered. */
export function findTemplates(query: string) {
  const term = normalizeQuery(query)
  return AVERY.flatMap(({ purpose, spec, products }) => {
    const w = formatInches(spec.labelWidth)
    const h = formatInches(spec.labelHeight)
    const product = products.find((id) => id === term) ?? products.find((id) => id.startsWith(term))
    if (!product && !`${purpose.toLowerCase()} ${w}x${h} ${h}x${w} ${labelsPerPage(spec)}-up`.includes(term)) return []
    return [{ sheet: product ?? products[0]!, spec, purpose }]
  })
}
