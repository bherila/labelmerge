import { type Label, type ParserMode, isParserMode, parseLabels } from './parser'
import { DEFAULT_SHEET, type SheetSpec, isSheetNumber, labelsPerPage, sheetFor } from './sheets'

export const MAX_LABELS = 3000
export const MAX_LINES_PER_LABEL = 12
export const MAX_INPUT_CHARACTERS = 200_000
export const MIN_FONT_SIZE = 7
export const MAX_FONT_SIZE = 14
/** A 4" x 6" thermal label has room for much larger text than a sheet label. */
export const MAX_THERMAL_FONT_SIZE = 72
/** Lines that still overflow at the minimum size are shrunk down to this, never below. */
export const FLOOR_FONT_SIZE = 4
export const LABEL_PADDING_INCHES = 0.08
// Leave room for text even on the smallest supported sheet.
export const MAX_HORIZONTAL_MARGIN = 1
export const MAX_VERTICAL_MARGIN = 0.35
export const LINE_HEIGHT_FACTOR = 1.35

export type VerticalAlign = 'top' | 'center'

export interface LabelSettings {
  sheet: string
  parserMode: ParserMode
  fontSize: number
  /** Extra inches on each side, in addition to the standard label padding. */
  horizontalMargin: number
  verticalMargin: number
  verticalAlign: VerticalAlign
  boldFirstLine: boolean
  /** Labels to leave empty at the start of the first sheet (a partly used sheet). */
  skip: number
  /** How many times the first label is printed; the other labels print once. */
  copies: number
}

export const DEFAULT_SETTINGS: LabelSettings = {
  sheet: DEFAULT_SHEET,
  parserMode: 'auto',
  fontSize: 11,
  horizontalMargin: 0,
  verticalMargin: 0,
  verticalAlign: 'top',
  boldFirstLine: false,
  skip: 0,
  copies: 1,
}

function clampInteger(value: unknown, min: number, max: number, fallback: number): number {
  const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN

  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.trunc(number))) : fallback
}

function margin(value: unknown, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : 0
}

export function maxFontSize(sheet: string): number {
  return sheetFor(sheet).thermal ? MAX_THERMAL_FONT_SIZE : MAX_FONT_SIZE
}

/** Coerce anything (stored JSON, form state) into valid settings, falling back per field. */
export function normalizeSettings(value: unknown): LabelSettings {
  const input = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const sheet = isSheetNumber(input.sheet) ? input.sheet : DEFAULT_SETTINGS.sheet
  const fontSize = typeof input.fontSize === 'number' && Number.isFinite(input.fontSize)
    ? Math.min(maxFontSize(sheet), Math.max(MIN_FONT_SIZE, Math.round(input.fontSize * 2) / 2))
    : DEFAULT_SETTINGS.fontSize

  return {
    sheet,
    parserMode: isParserMode(input.parserMode) ? input.parserMode : DEFAULT_SETTINGS.parserMode,
    fontSize,
    horizontalMargin: margin(input.horizontalMargin, MAX_HORIZONTAL_MARGIN),
    verticalMargin: margin(input.verticalMargin, MAX_VERTICAL_MARGIN),
    verticalAlign: input.verticalAlign === 'center' ? 'center' : 'top',
    boldFirstLine: input.boldFirstLine === true,
    skip: clampInteger(input.skip, 0, labelsPerPage(sheetFor(sheet)) - 1, 0),
    copies: clampInteger(input.copies, 1, MAX_LABELS, 1),
  }
}

export interface Job {
  spec: SheetSpec
  settings: LabelSettings
  /** Every label slot from the first one on the first sheet; `null` is a skipped slot. */
  slots: (Label | null)[]
  labelCount: number
  pageCount: number
  error: string | null
}

export function buildJob(addresses: string, settingsInput: LabelSettings): Job {
  const settings = normalizeSettings(settingsInput)
  const spec = sheetFor(settings.sheet)
  const empty = (error: string | null): Job => ({ spec, settings, slots: [], labelCount: 0, pageCount: 0, error })

  if (addresses.length > MAX_INPUT_CHARACTERS) {
    return empty(`The address list is longer than ${MAX_INPUT_CHARACTERS.toLocaleString('en-US')} characters.`)
  }

  return buildJobFromLabels(parseLabels(addresses, settings.parserMode), settings)
}

/** A print job from labels already split into lines (a saved list's ticked entries). */
export function buildJobFromLabels(parsed: Label[], settingsInput: LabelSettings): Job {
  const settings = normalizeSettings(settingsInput)
  const spec = sheetFor(settings.sheet)
  const empty = (error: string | null): Job => ({ spec, settings, slots: [], labelCount: 0, pageCount: 0, error })

  if (parsed.length === 0) {
    return empty(null)
  }

  const tooLong = parsed.findIndex((label) => label.length > MAX_LINES_PER_LABEL)
  if (tooLong !== -1) {
    return empty(`Label ${tooLong + 1} has ${parsed[tooLong]?.length ?? 0} lines; a label can have at most ${MAX_LINES_PER_LABEL}.`)
  }

  if (spec.labelWidth <= 2 * (LABEL_PADDING_INCHES + settings.horizontalMargin)) {
    return empty('Reduce the horizontal margin to leave space for text.')
  }
  const height = spec.labelHeight - 2 * (LABEL_PADDING_INCHES + settings.verticalMargin)
  const overflow = parsed.findIndex((label) => label.length * lineHeightInches(FLOOR_FONT_SIZE) > height + 1e-9
    || lineRooms(spec, settings, label.length, FLOOR_FONT_SIZE).some((room) => room <= 0))
  if (overflow !== -1) {
    return empty(`Label ${overflow + 1} is too tall. Reduce the ${spec.shape ? 'margins' : 'vertical margin'} or use fewer lines.`)
  }

  const labelCount = parsed.length + settings.copies - 1
  if (labelCount > MAX_LABELS) {
    return empty(`That makes ${labelCount.toLocaleString('en-US')} labels; the limit is ${MAX_LABELS.toLocaleString('en-US')}.`)
  }

  const [first, ...rest] = parsed as [Label, ...Label[]]
  const labels = [...Array.from({ length: settings.copies }, () => first), ...rest]
  const slots = [...Array.from<null>({ length: settings.skip }).fill(null), ...labels]

  return { spec, settings, slots, labelCount, pageCount: Math.ceil(slots.length / labelsPerPage(spec)), error: null }
}

export function pagesOf(job: Job): (Label | null)[][] {
  const perPage = labelsPerPage(job.spec)
  const pages: (Label | null)[][] = []
  for (let start = 0; start < job.slots.length; start += perPage) {
    pages.push(job.slots.slice(start, start + perPage))
  }

  return pages
}

/** Width of `text` in points at `size` points. */
export type Measure = (text: string, size: number, bold: boolean) => number

export function lineHeightInches(fontSize: number): number {
  return (fontSize / 72) * LINE_HEIGHT_FACTOR
}

/**
 * How wide each line may be, in points, when `count` lines are set at `size`. On a round label the
 * block is centred, and a line's box has to fit inside the circle, so the outer lines get less.
 */
function lineRooms(spec: SheetSpec, settings: LabelSettings, count: number, size: number): number[] {
  const insetX = LABEL_PADDING_INCHES + settings.horizontalMargin
  if (!spec.shape) {
    return Array.from({ length: count }, () => (spec.labelWidth - insetX * 2) * 72)
  }
  const radius = spec.labelWidth / 2 - LABEL_PADDING_INCHES
  const lineHeight = lineHeightInches(size)

  return Array.from({ length: count }, (_, index) => {
    const fromCentre = (Math.abs(index - (count - 1) / 2) + 0.5) * lineHeight
    const halfChord = Math.sqrt(Math.max(0, radius ** 2 - fromCentre ** 2))
    return Math.max(0, halfChord - settings.horizontalMargin) * 2 * 72
  })
}

export interface PlacedLine {
  text: string
  bold: boolean
  size: number
  /** Top of the line's box, in inches from the top of the page. */
  top: number
  /** Left edge of the text, in inches from the left of the page. */
  left: number
  /** The widest this line may be, in points. */
  roomPoints: number
}

export interface PlacedLabel {
  left: number
  top: number
  width: number
  height: number
  /** Distance between baselines, shared by every line of the label. */
  lineHeight: number
  lines: PlacedLine[]
}

/**
 * Position one label's lines. The label's font starts at the chosen size and steps down by half a
 * point until every line fits the label's width and the lines fit its height, stopping at
 * `MIN_FONT_SIZE`. A line still too wide at that size is shrunk on its own (down to
 * `FLOOR_FONT_SIZE`) and additional vertical margins can shrink the block to the same floor.
 * Text on a round label is centred both ways, whatever the vertical alignment.
 */
export function placeLabel(lines: Label, slot: number, job: Job, measure: Measure): PlacedLabel {
  const { spec, settings } = job
  const column = slot % spec.columns
  const row = Math.floor(slot / spec.columns) % spec.rows
  const left = spec.leftMargin + column * spec.hPitch
  const top = spec.topMargin + row * spec.vPitch
  const insetX = LABEL_PADDING_INCHES + settings.horizontalMargin
  const insetY = LABEL_PADDING_INCHES + settings.verticalMargin
  const innerHeight = spec.labelHeight - insetY * 2
  const bold = (index: number) => settings.boldFirstLine && index === 0

  /** Whether the block fits when its lines are printed no smaller than `lineSize`. */
  const fits = (size: number, lineSize = size) => {
    const rooms = lineRooms(spec, settings, lines.length, size)
    return lines.length * lineHeightInches(size) <= innerHeight
      && lines.every((line, index) => measure(line, lineSize, bold(index)) <= rooms[index]!)
  }

  let size = Math.max(MIN_FONT_SIZE, settings.fontSize)
  while (size > MIN_FONT_SIZE && !fits(size)) {
    size -= 0.5
  }

  // A reduced height can require a smaller block even when each line fits horizontally.
  // On a round label it also widens the outer lines, so shrink until each can fit at the floor.
  while (size > FLOOR_FONT_SIZE && (spec.shape ? !fits(size, FLOOR_FONT_SIZE) : lines.length * lineHeightInches(size) > innerHeight)) {
    size -= 0.5
  }
  const lineHeight = lineHeightInches(size)
  const blockHeight = lines.length * lineHeight
  const rooms = lineRooms(spec, settings, lines.length, size)
  const startTop = top + insetY
    + (spec.shape || settings.verticalAlign === 'center' ? Math.max(0, (innerHeight - blockHeight) / 2) : 0)

  return {
    left,
    top,
    width: spec.labelWidth,
    height: spec.labelHeight,
    lineHeight,
    lines: lines.map((text, index) => {
      const width = measure(text, size, bold(index))
      const roomPoints = rooms[index]!
      const lineSize = width > roomPoints ? Math.max(FLOOR_FONT_SIZE, (size * roomPoints) / width) : size
      const lineLeft = spec.shape ? left + (spec.labelWidth - measure(text, lineSize, bold(index)) / 72) / 2 : left + insetX

      return { text, bold: bold(index), size: lineSize, top: startTop + index * lineHeight, left: lineLeft, roomPoints }
    }),
  }
}
