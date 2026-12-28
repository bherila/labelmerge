import { newEntryId } from './entries'
import { type ReturnSheet, parseSheet, returnSpec } from './returnSheet'

/**
 * One label drawn in the editor: the stock it is for and the things on it. Measurements are in
 * inches (text size in points) from the top left of the label as the person reads it, so a design
 * does not depend on a printer's resolution. The Worker checks saved designs with the same
 * `parseDesign` the browser uses.
 */
export interface Design {
  v: 1
  returnSheet?: ReturnSheet
  /** The label as it leaves the printer. `landscape` turns the design a quarter turn on it. */
  width: number
  height: number
  landscape: boolean
  elements: DesignElement[]
}

interface Base {
  id: string
  x: number
  y: number
  w: number
}

export type TextAlign = 'left' | 'center' | 'right'

export interface TextElement extends Base {
  type: 'text'
  text: string
  size: number
  align: TextAlign
}

/** Code 128. The bars are as wide as whole printer dots allow inside `w`. */
export interface BarcodeElement extends Base {
  type: 'barcode'
  h: number
  text: string
  caption: boolean
}

export interface QrElement extends Base {
  type: 'qr'
  text: string
}

export interface BoxElement extends Base {
  type: 'box'
  h: number
  /** Border width in inches. */
  thickness: number
  filled: boolean
}

export type DesignElement = TextElement | BarcodeElement | QrElement | BoxElement

export const MAX_ELEMENTS = 60
export const MAX_TEXT = 2000
export const MAX_BARCODE_TEXT = 80
export const MAX_QR_TEXT = 500
export const MIN_LABEL_INCHES = 0.5
export const MAX_LABEL_WIDTH = 8.5
export const MAX_LABEL_HEIGHT = 12
export const MIN_TEXT_SIZE = 5
export const MAX_TEXT_SIZE = 250
export const MIN_ELEMENT_INCHES = 0.02
/** Codes smaller than this cannot be scanned. */
export const MIN_CODE_INCHES = 0.3
export const MIN_THICKNESS = 0.005
export const MAX_THICKNESS = 1

const ELEMENT_ID = /^[A-Za-z0-9_-]{8,32}$/

/** Width and height as the person reads the label. */
export function designSize(design: Pick<Design, 'width' | 'height' | 'landscape'>): { width: number, height: number } {
  return design.landscape ? { width: design.height, height: design.width } : { width: design.width, height: design.height }
}

export function round(value: number): number {
  return Math.round(value * 1000) / 1000
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function between(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

function textUpTo(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max
}

function parseElement(value: unknown): DesignElement | null {
  const input = record(value)
  if (!input || typeof input.id !== 'string' || !ELEMENT_ID.test(input.id)
    || !between(input.x, 0, MAX_LABEL_HEIGHT) || !between(input.y, 0, MAX_LABEL_HEIGHT) || !between(input.w, MIN_ELEMENT_INCHES, MAX_LABEL_HEIGHT)) {
    return null
  }
  const base = { id: input.id, x: round(input.x), y: round(input.y), w: round(input.w) }
  const { h, text } = input

  switch (input.type) {
    case 'text':
      return textUpTo(text, MAX_TEXT) && between(input.size, MIN_TEXT_SIZE, MAX_TEXT_SIZE) && (input.align === 'left' || input.align === 'center' || input.align === 'right')
        ? { ...base, type: 'text', text, size: input.size, align: input.align }
        : null
    case 'barcode':
      return textUpTo(text, MAX_BARCODE_TEXT) && between(h, MIN_ELEMENT_INCHES, MAX_LABEL_HEIGHT) && typeof input.caption === 'boolean'
        ? { ...base, type: 'barcode', h: round(h), text, caption: input.caption }
        : null
    case 'qr':
      return textUpTo(text, MAX_QR_TEXT) ? { ...base, type: 'qr', text } : null
    case 'box':
      return between(h, MIN_ELEMENT_INCHES, MAX_LABEL_HEIGHT) && between(input.thickness, MIN_THICKNESS, MAX_THICKNESS) && typeof input.filled === 'boolean'
        ? { ...base, type: 'box', h: round(h), thickness: round(input.thickness), filled: input.filled }
        : null
    default:
      return null
  }
}

/** A design with only the known fields, or null when any part of it is not valid. */
export function parseDesign(value: unknown): Design | null {
  const input = record(value)
  if (!input || input.v !== 1 || !between(input.width, MIN_LABEL_INCHES, MAX_LABEL_WIDTH) || !between(input.height, MIN_LABEL_INCHES, MAX_LABEL_HEIGHT)
    || typeof input.landscape !== 'boolean' || !Array.isArray(input.elements) || input.elements.length > MAX_ELEMENTS) {
    return null
  }
  const elements = input.elements.map(parseElement)
  if (!elements.every((element) => element !== null) || new Set(elements.map((element) => element.id)).size !== elements.length) {
    return null
  }

  const design: Design = { v: 1, width: round(input.width), height: round(input.height), landscape: input.landscape, elements }
  if (input.returnSheet !== undefined) {
    const sheet = parseSheet(input.returnSheet)
    if (!sheet || design.landscape) return null
    const spec = returnSpec(sheet)
    if (design.width !== round(spec.labelWidth) || design.height !== round(spec.labelHeight)) return null
    design.returnSheet = sheet
  }
  return design
}

export function blankDesign(width = 4, height = 6, landscape = false): Design {
  return { v: 1, width, height, landscape, elements: [] }
}

const MARGIN = 0.2

export function isRound(design: Pick<Design, 'returnSheet'>): boolean {
  return design.returnSheet !== undefined && returnSpec(design.returnSheet).shape === 'round'
}

/** Where artwork belongs: the whole label or, on a round one, the largest square inside the circle. */
function artArea(design: Design): { inset: number, width: number, height: number } {
  const { width, height } = designSize(design)
  const inset = isRound(design) ? round(width * (1 - Math.SQRT1_2) / 2) : 0
  return { inset, width: width - 2 * inset, height: height - 2 * inset }
}

export function newElement(type: DesignElement['type'], design: Design): DesignElement {
  const { width, height } = designSize(design)
  const id = newEntryId()
  const margin = artArea(design).inset || MARGIN
  const inner = round(Math.max(MIN_CODE_INCHES, width - margin * 2))
  // Below what is already there when there is room, so a new element is not hidden behind another.
  const y = round(clamp(margin + design.elements.length * 0.3, 0, height / 2))
  switch (type) {
    case 'text':
      return { id, type, x: margin, y, w: inner, text: 'Text', size: 24, align: 'left' }
    case 'barcode':
      return { id, type, x: margin, y, w: round(Math.min(inner, 2.5)), h: round(Math.min(0.6, height / 3)), text: 'ABC-123', caption: true }
    case 'qr':
      return { id, type, x: margin, y, w: round(Math.min(inner, height / 2, 1.2)), text: 'https://' }
    case 'box':
      return { id, type, x: margin, y, w: round(Math.min(inner, 2)), h: round(Math.min(1, height / 3)), thickness: 0.02, filled: false }
  }
}

/** A big heading, a rule and room for a list: what is in a storage box. */
export function storageBoxDesign(base: Design): Design {
  const { width, height } = designSize(base)
  const w = round(width - MARGIN * 2)
  const title = Math.round(clamp(height * 6, 12, 36))
  const ruleY = round(MARGIN + (title / 72) * 1.35)

  return {
    ...base,
    elements: [
      { id: newEntryId(), type: 'text', x: MARGIN, y: MARGIN, w, text: 'BOX 1', size: title, align: 'left' },
      { id: newEntryId(), type: 'box', x: MARGIN, y: ruleY, w, h: 0.03, thickness: 0.03, filled: true },
      { id: newEntryId(), type: 'text', x: MARGIN, y: round(ruleY + 0.15), w, text: 'Contents\nOne item per line', size: Math.round(title / 1.5), align: 'left' },
    ],
  }
}

export function addressDesign(base: Design): Design {
  const { width, height } = designSize(base)
  const w = round(width - MARGIN * 2)
  const size = Math.round(clamp(height * 5, 8, 24))

  return {
    ...base,
    elements: [
      { id: newEntryId(), type: 'text', x: MARGIN, y: round(height / 3), w, text: 'Jane Doe\n123 Main St\nSpringfield, IL 62701', size, align: 'left' },
    ],
  }
}

/** The empty address a new return label starts with: at the top left, or centred on a round label. */
function addressPlace(design: Design): Pick<TextElement, 'x' | 'y' | 'w' | 'size' | 'align'> {
  const { width, height } = designSize(design)
  if (isRound(design)) {
    const { inset, width: w } = artArea(design)
    // Three lines of 11 point type sit in the middle; more lines grow down and then shrink.
    return { x: inset, y: round(Math.max(inset, (height - 0.55) / 2)), w: round(w), size: 11, align: 'center' }
  }
  const inset = round(Math.min(0.1, height / 10, width / 10))
  return { x: inset, y: inset, w: round(width - 2 * inset), size: 11, align: 'left' }
}

/** Keep the artwork in the same relative position when switching sheets. */
export function onSheet(base: Design, returnSheet: ReturnSheet): Design {
  const spec = returnSpec(returnSheet)
  const next: Design = { ...blankDesign(round(spec.labelWidth), round(spec.labelHeight)), returnSheet }
  const from = artArea(base)
  const to = artArea(next)
  const sx = to.width / from.width
  const sy = to.height / from.height
  const scale = (n: number, factor: number, min = 0) => round(clamp(n * factor, min, MAX_LABEL_HEIGHT))
  const place = (n: number, factor: number) => round(clamp((n - from.inset) * factor + to.inset, 0, MAX_LABEL_HEIGHT))
  const start = base.returnSheet && Object.entries(addressPlace(base))
  const elements = base.elements.map((element, _, all) => {
    // An address nobody has moved goes where it would have started, so a square corner is never cut off by a circle.
    if (start && all.length === 1 && (isRound(base) || isRound(next)) && start.every(([key, value]) => element[key as keyof DesignElement] === value)) {
      return { ...element, ...addressPlace(next) }
    }
    return {
      ...element, x: place(element.x, sx), y: place(element.y, sy),
      w: scale(element.w, element.type === 'qr' ? Math.min(sx, sy) : sx, MIN_ELEMENT_INCHES),
      ...('h' in element ? { h: scale(element.h, sy, MIN_ELEMENT_INCHES) } : {}),
    }
  })
  if (!elements.length) {
    elements.push({ id: newEntryId(), type: 'text', text: '', ...addressPlace(next) })
  }
  return { ...next, elements }
}
