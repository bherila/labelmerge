/**
 * Label stock geometry, in inches: Avery sheets, US Letter (8.5" x 11") or A4 (210 x 297 mm), and
 * single thermal labels from a roll, where each label is its own page.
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
  /** Absent for a rectangle. A round label's width and height are both its diameter. */
  shape?: 'round'
}

export const PAGE_WIDTH_INCHES = 8.5
export const PAGE_HEIGHT_INCHES = 11

/** A grid centred on its page, in any one unit. */
function grid(pageWidth: number, pageHeight: number, labelWidth: number, labelHeight: number, columns: number, rows: number, hPitch = labelWidth, vPitch = labelHeight): SheetSpec {
  const leftMargin = (pageWidth - labelWidth - (columns - 1) * hPitch) / 2
  const topMargin = (pageHeight - labelHeight - (rows - 1) * vPitch) / 2
  return { labelWidth, labelHeight, columns, rows, hPitch, vPitch, leftMargin, topMargin, pageWidth, pageHeight, thermal: false }
}

type Grid = [labelWidth: number, labelHeight: number, columns: number, rows: number, hPitch?: number, vPitch?: number]

const letter = (...stock: Grid) => grid(PAGE_WIDTH_INCHES, PAGE_HEIGHT_INCHES, ...stock)

const MM_PER_INCH = 25.4

/** Measured in millimetres, and only converted once the grid is worked out. */
function a4(...stock: Grid): SheetSpec {
  const spec = grid(210, 297, ...stock)
  for (const key of ['labelWidth', 'labelHeight', 'hPitch', 'vPitch', 'leftMargin', 'topMargin', 'pageWidth', 'pageHeight'] as const) {
    spec[key] /= MM_PER_INCH
  }
  return spec
}

const circles = (spec: SheetSpec, topMargin = spec.topMargin): SheetSpec => ({ ...spec, topMargin, shape: 'round' })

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
  // Circles measured in the PDF template on each product's page. Two of the grids sit a little high.
  // Avery sells the 1.625″ circle as 1-2/3″.
  { purpose: 'Round', spec: circles(letter(1, 1, 7, 9, 13 / 12, 1.125)), products: '6450 94066'.split(' ') },
  { purpose: 'Round', spec: circles(letter(1.5, 1.5, 4, 5, 2, 2)), products: ['94506'] },
  { purpose: 'Round', spec: circles(letter(1.5, 1.5, 5, 6, 1.625, 1.625)), products: ['94091'] },
  { purpose: '1-2/3″ round', spec: circles(letter(1.625, 1.625, 4, 6, 2, 5 / 3), 0.5), products: '5293 4330'.split(' ') },
  { purpose: 'Round', spec: circles(letter(2, 2, 3, 4, 2.625, 31 / 12)), products: '22807 22205 22612 22817 22825 22877 22923 22933 40105 41464 41494 5657 5907 64502 92807 94501'.split(' ') },
  { purpose: 'Round', spec: circles(letter(2.5, 2.5, 3, 3, 2.6875, 3.625)), products: '22830 22562 22808 22818 22856 22924 22962 27953 41462 41493 5639 72830'.split(' ') },
  { purpose: 'Round', spec: circles(letter(2.5, 2.5, 3, 4, 2.75, 81 / 32), 0.4375), products: '5294 45294'.split(' ') },
  { purpose: 'Round', spec: circles(letter(3, 3, 2, 3, 4.25, 3.375)), products: ['94513'] },
  // A4, in millimetres. Sizes: https://www.avery.co.uk/template-<product> and avery-zweckform.com.
  // Grids: LibreOffice's labels.xml, checked against https://www.labelplanet.co.uk/label-templates/.
  { purpose: 'Address', spec: a4(63.5, 38.1, 3, 7, 66.04), products: ['L7160'] },
  { purpose: 'Address', spec: a4(63.5, 33.86, 3, 8, 66.04), products: ['L7159'] },
  { purpose: 'Address', spec: a4(63.5, 46.56, 3, 6, 66.04), products: ['L7161'] },
  { purpose: 'Address', spec: a4(63.5, 71.97, 3, 4, 66.04), products: ['L7164'] },
  { purpose: 'Address', spec: a4(99.06, 33.87, 2, 8, 101.6), products: ['L7162'] },
  { purpose: 'Address', spec: a4(99.06, 38.1, 2, 7, 101.6), products: ['L7163'] },
  { purpose: 'Address', spec: a4(99.06, 42.33, 2, 6, 101.6), products: ['L7177'] },
  { purpose: 'Address', spec: a4(99.06, 57, 2, 5, 101.6), products: ['L7173'] },
  { purpose: 'Return address', spec: a4(38.1, 21.17, 5, 13, 40.64), products: ['L7651'] },
  { purpose: 'Shipping', spec: a4(99.06, 67.73, 2, 4, 101.6), products: ['L7165'] },
  { purpose: 'Shipping', spec: a4(99.06, 93.13, 2, 3, 101.6), products: ['L7166'] },
  { purpose: 'Shipping', spec: a4(99.06, 139, 2, 2, 101.6), products: ['L7169'] },
  { purpose: 'Shipping · half sheet', spec: a4(199.6, 143.53, 1, 2), products: ['L7168'] },
  { purpose: 'Shipping · half sheet', spec: a4(210, 148.5, 1, 2), products: ['3655'] },
  { purpose: 'Ring binder', spec: a4(100, 30, 2, 9, 102.54), products: ['L7172'] },
  { purpose: 'Lever arch file', spec: a4(200, 60, 1, 4), products: ['L7171'] },
  { purpose: 'Multipurpose', spec: a4(45.72, 25.4, 4, 10, 48.26), products: ['L7654'] },
  { purpose: 'Multipurpose', spec: a4(70, 36, 3, 8), products: ['3475'] },
  { purpose: 'Multipurpose', spec: a4(70, 37.125, 3, 8), products: ['3474'] },
  { purpose: 'Multipurpose', spec: a4(105, 74.25, 2, 4), products: ['3427'] },
  { purpose: 'Full sheet', spec: a4(199.6, 289.05, 1, 1), products: ['L7167'] },
  { purpose: 'Full sheet', spec: a4(210, 297, 1, 1), products: ['3478'] },
  { purpose: 'Round', spec: circles(a4(40, 40, 4, 6, 46, 46)), products: 'L3415 L7780'.split(' ') },
  { purpose: 'Round', spec: circles(a4(60, 60, 3, 4, 67, 67)), products: 'L3416 L7106'.split(' ') },
  { purpose: 'Round', spec: circles(a4(63.5, 63.5, 3, 4, 68, 68)), products: 'L7630 L7670'.split(' ') },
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

export function isA4(spec: SheetSpec): boolean {
  return spec.pageHeight === 297 / MM_PER_INCH
}

function formatInches(value: number): string {
  return value.toLocaleString('en-US', { maximumFractionDigits: 3 })
}

/** Millimetres to one decimal place on A4, inches on everything else. */
function dimensions(spec: SheetSpec): [string, string] {
  const format = isA4(spec) ? (inches: number) => (inches * MM_PER_INCH).toLocaleString('en-US', { maximumFractionDigits: 1 }) : formatInches
  return [format(spec.labelWidth), format(spec.labelHeight)]
}

/** The label's size as its packet gives it: `2.625" × 1"`, `63.5 × 38.1 mm` or `2" round`. */
export function sheetSize(spec: SheetSpec): string {
  const [w, h] = dimensions(spec)
  if (isA4(spec)) return spec.shape ? `${w} mm round` : `${w} × ${h} mm`
  return spec.shape ? `${w}" round` : `${w}" × ${h}"`
}

/** What to call the stock in a sentence: `Avery 5160`, `Avery L7160 (A4)`, or `4" × 6" thermal`. */
export function sheetName(sheetNumber: string): string {
  if (sheetNumber.startsWith('custom-')) return 'Custom sheet'
  const spec = sheetFor(sheetNumber)

  return spec.thermal ? `${sheetSize(spec)} thermal` : `Avery ${sheetNumber}${isA4(spec) ? ' (A4)' : ''}`
}

/** For file names: `avery-5160` or `thermal-4x6`. */
export function sheetSlug(sheetNumber: string): string {
  return sheetFor(sheetNumber).thermal ? sheetNumber : `avery-${sheetNumber}`
}

export function describeSheet(sheetNumber: string): string {
  const spec = sheetFor(sheetNumber)
  if (spec.thermal) {
    return sheetSize(spec)
  }

  return `${sheetName(sheetNumber)} — ${sheetSize(spec)} (${labelsPerPage(spec)} per page)`
}

/** Leave half an inch on each edge for cut marks and the printer's margins. */
export function fitsLetterProof(width: number, height: number): boolean {
  return width > 0 && height > 0 && width <= PAGE_WIDTH_INCHES - 1 && height <= PAGE_HEIGHT_INCHES - 1
}

function normalizeQuery(query: string): string {
  return query.toLowerCase().replace(/avery|["″]|\bin(ches)?\b|\ba4\b|mm\b/g, '').replace(/[×✕]/g, 'x').replace(/(\d),(\d)/g, '$1.$2')
    .replace(/[½⅓⅔¼¾⅜⅝⅞]/g, (c) => ' ' + (['1/2', '1/3', '2/3', '1/4', '3/4', '3/8', '5/8', '7/8']['½⅓⅔¼¾⅜⅝⅞'.indexOf(c)] ?? ''))
    .replace(/(?:(\d+)[ -]+)?(\d+)\/(\d+)/g, (_, whole, n, d) => formatInches(Number(whole ?? 0) + Number(n) / Number(d)))
    .replace(/\s*x\s*/g, 'x').replace(/\s+/g, ' ').trim()
}

/** One result per layout, selecting the product number the person actually entered. */
export function findTemplates(query: string) {
  const term = normalizeQuery(query)
  const a4Only = /\ba4\b|\dmm\b|\bmm\b/i.test(query)
  return AVERY.flatMap(({ purpose, spec, products }) => {
    if (a4Only && !isA4(spec)) return []
    const [w, h] = dimensions(spec)
    const known = (match: (id: string) => boolean) => products.find((id) => match(id.toLowerCase()) || match(id.replace('L', '')))
    const product = known((id) => id === term) ?? known((id) => id.startsWith(term))
    const text = `${normalizeQuery(purpose)} ${spec.shape ? `${w} round` : `${w}x${h} ${h}x${w}`} ${labelsPerPage(spec)}-up`
    // Millimetres and diameters match from their first digit, so 1 × 2 inches is not found in 38.1 × 21.2 mm.
    if (!product && !(isA4(spec) || spec.shape ? ` ${text}`.includes(` ${term}`) : text.includes(term))) return []
    return [{ sheet: product ?? products[0]!, spec, purpose }]
  })
}
