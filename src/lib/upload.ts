import { type Design, MAX_LABEL_HEIGHT, MAX_LABEL_WIDTH, MIN_LABEL_INCHES, parseDesign, round } from './design'
import { type Density, isDensity } from './density'

/** A ZPL file someone uploaded, kept exactly as it was, with what is needed to show and print it. */
export interface ZplUpload {
  v: 1
  kind: 'zpl'
  /** The file. When it was not UTF-8, one character per byte, so the same bytes can be written back. */
  zpl: string
  bytes: boolean
  /** The printer resolution the file was made for. ZPL is in dots, so a file fits only one. */
  density: Density
  width: number
  height: number
  /** Print without the commands that change the printer's settings. */
  leaveOut: boolean
}

export type SavedDesign = Design | ZplUpload

/** Room for a label that is one full-size picture, while a save still fits in one request. */
export const MAX_SAVED_ZPL = 500_000

export function isUpload(design: SavedDesign): design is ZplUpload {
  return 'kind' in design
}

function inches(value: unknown, max: number): value is number {
  return typeof value === 'number' && value >= MIN_LABEL_INCHES && value <= max
}

function parseUpload(input: Record<string, unknown>): ZplUpload | null {
  const { zpl, bytes, density, width, height, leaveOut } = input
  if (input.v !== 1 || typeof zpl !== 'string' || zpl === '' || zpl.length > MAX_SAVED_ZPL || typeof bytes !== 'boolean' || typeof leaveOut !== 'boolean'
    || !isDensity(density) || !inches(width, MAX_LABEL_WIDTH) || !inches(height, MAX_LABEL_HEIGHT)) {
    return null
  }

  return { v: 1, kind: 'zpl', zpl, bytes, density, width: round(width), height: round(height), leaveOut }
}

/** Anything that can be saved as a label, with only the known fields, or null when it is not valid. */
export function parseSaved(value: unknown): SavedDesign | null {
  return typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'zpl' ? parseUpload({ ...value }) : parseDesign(value)
}

/** Read a file without losing a byte: old label software often writes other encodings, or raw pictures. */
export function decodeZpl(file: Uint8Array): { zpl: string, bytes: boolean } {
  try {
    return { zpl: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(file), bytes: false }
  } catch {
    let zpl = ''
    for (let start = 0; start < file.length; start += 8192) {
      zpl += String.fromCharCode(...file.subarray(start, start + 8192))
    }

    return { zpl, bytes: true }
  }
}

export function encodeZpl(zpl: string, bytes: boolean): Uint8Array {
  return bytes ? Uint8Array.from(zpl, (character) => character.charCodeAt(0)) : new TextEncoder().encode(zpl)
}
