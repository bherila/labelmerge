import type { Offset } from './calibration'
import type { Density } from './density'
import { type Design, type DesignElement, type TextElement, MIN_TEXT_SIZE, designSize, isRound } from './design'
import { type Job, type Measure, placeLabel } from './layout'
import type { Label } from './parser'

/**
 * ZPL II for thermal printers, from a saved list or a designed label. Text uses the printer's own
 * scalable font (`^A0`), codes use its barcode commands, and nothing here changes a setting the
 * printer keeps: no darkness, speed or media commands.
 */

export const DENSITIES: readonly { density: Density, label: string }[] = [
  { density: 8, label: '203 dpi (most desktop printers)' },
  { density: 12, label: '300 dpi' },
  { density: 24, label: '600 dpi' },
]

function dots(inches: number, density: Density): number {
  return Math.round(inches * 25.4 * density)
}

/** The label's own size, rounded down so the printer is never asked for a dot past the edge. */
function labelDots(inches: number, density: Density): number {
  return Math.floor(inches * 25.4 * density)
}

/**
 * Font 0 is a condensed bold face. Its widths are 0.80 to 0.91 of Helvetica Bold's for ordinary
 * text, so measuring at 0.9 wraps and shrinks a little early instead of running over the edge.
 */
const FONT_0_WIDTH = 0.9

export function printerMeasure(measure: Measure): Measure {
  return (text, size) => measure(text, size, true) * FONT_0_WIDTH
}

/**
 * Field data as `^FH` hex escapes. `^` and `~` start printer commands, so an address holding one
 * could otherwise end the label and reconfigure the printer.
 */
export function fieldData(text: string): string {
  const safe = text.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[_^~\\]/g, (character) => `_${character.charCodeAt(0).toString(16).toUpperCase()}`)

  return `^FH^FD${safe}^FS`
}

/** Characters every firmware's font 0 has: Western European. Others depend on the printer. */
const PRINTER_FONT = /^[\u0020-\u007e\u00a0-\u00ff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*$/

export function printerFontCovers(text: string): boolean {
  return PRINTER_FONT.test(text.normalize('NFC').replace(/\s/g, ' '))
}

function format(width: number, height: number, density: Density, fields: string[], quantity: number): string {
  return [
    '^XA', '^CI28', `^PW${labelDots(width, density)}`, `^LL${labelDots(height, density)}`, '^LH0,0',
    ...fields,
    ...(quantity > 1 ? [`^PQ${quantity}`] : []),
    '^XZ', '',
  ].join('\n')
}

/** Move only the origins we generate. Never parse or rewrite user-supplied ZPL. */
function origins(width: number, height: number, density: Density, offset?: Offset) {
  const delta = (mm: number) => Math.sign(mm) * Math.round(Math.abs(mm) * density)
  const dx = delta(offset?.x ?? 0)
  const dy = delta(offset?.y ?? 0)
  const w = labelDots(width, density)
  const h = labelDots(height, density)
  return (x: number, y: number) => {
    const left = x + dx
    const top = y + dy
    if ((dx || dy) && (left < 0 || left >= w || top < 0 || top >= h)) {
      throw new Error('Printer calibration moves a field outside the label. Reduce the correction or select No correction.')
    }
    return `^FO${left},${top}`
  }
}

/** A single label with a centred cross. No persistent printer settings. */
export function calibrationZpl(width: number, height: number, density: Density, offset?: Offset): string {
  const origin = origins(width, height, density, offset)
  const w = labelDots(width, density)
  const h = labelDots(height, density)
  const inset = Math.round(5.5 * density)
  const stroke = density / 4
  const lines = [
    `${origin(inset, Math.floor((h - stroke) / 2))}^GB${w - 2 * inset},${stroke},${stroke}^FS`,
    `${origin(Math.floor((w - stroke) / 2), inset)}^GB${stroke},${h - 2 * inset},${stroke}^FS`,
  ]

  return format(width, height, density, lines, 1)
}

// --- Address lists

interface ListLabel {
  zpl: string
  /** A line is too long, or there are too many, even at the smallest size. */
  cut: boolean
  unsupported: boolean
}

export function addressZpl(lines: Label, job: Job, density: Density, measure: Measure, quantity = 1, offset?: Offset): ListLabel {
  const origin = origins(job.spec.pageWidth, job.spec.pageHeight, density, offset)
  const fontMeasure = printerMeasure(measure)
  const placed = placeLabel(lines, 0, job, fontMeasure)
  const fields: string[] = []
  let cut = false
  for (const line of placed.lines) {
    if (line.text === '') {
      continue
    }
    cut ||= fontMeasure(line.text, line.size, true) > line.roomPoints + 0.01 || line.top + placed.lineHeight > placed.height + 0.001
    const size = dots(line.size / 72, density)
    const x = dots(line.left, density)
    const y = dots(line.top + (placed.lineHeight - line.size / 72) / 2, density)
    const field = (left: number) => `${origin(left, y)}^A0N,${size},${size}${fieldData(line.text)}`
    fields.push(field(x))
    if (line.bold) {
      // Font 0 has one weight. Printing it again a hair to the right makes the line heavier.
      fields.push(field(x + Math.max(1, Math.round(size / 24))))
    }
  }

  return {
    zpl: format(job.spec.pageWidth, job.spec.pageHeight, density, fields, quantity),
    cut,
    unsupported: lines.some((line) => !printerFontCovers(line)),
  }
}

/** Every label of a job in one file. Copies of the first label are a print quantity. */
export function jobZpl(job: Job, density: Density, measure: Measure, offset?: Offset): { zpl: string, cut: number[], unsupported: number[] } {
  const labels = job.slots.filter((slot) => slot !== null)
  const { copies } = job.settings
  const cut: number[] = []
  const unsupported: number[] = []
  let zpl = ''
  for (let index = 0; index < labels.length; index += index === 0 ? copies : 1) {
    const label = addressZpl(labels[index]!, job, density, measure, index === 0 ? copies : 1, offset)
    zpl += label.zpl
    if (label.cut) cut.push(index + 1)
    if (label.unsupported) unsupported.push(index + 1)
  }

  return { zpl, cut, unsupported }
}

// --- Designed labels

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface DesignZpl {
  zpl: string
  /** Where each element prints, in inches on the label as it is read. */
  bounds: Map<string, Rect>
  problems: { id: string, message: string }[]
}

export const TEXT_LINE_HEIGHT = 1.2
const CAPTION_POINTS = 9
const CAPTION_GAP = 0.04

/** Break text into lines no wider than `width` points: at spaces, or inside a word too long for one. */
export function wrapText(text: string, size: number, width: number, measure: Measure): string[] {
  const fits = (line: string) => measure(line, size, true) <= width
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    let line = ''
    for (const word of paragraph.trimEnd().split(' ')) {
      const joined = line === '' ? word : `${line} ${word}`
      if (fits(joined)) {
        line = joined
        continue
      }
      if (line !== '') {
        lines.push(line)
      }
      line = ''
      for (const character of word) {
        if (line !== '' && !fits(line + character)) {
          lines.push(line)
          line = ''
        }
        line += character
      }
    }
    lines.push(line)
  }

  return lines
}

/** Byte capacity of QR versions 1 to 40 at error correction level M. */
const QR_BYTES_M = [
  14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 251, 287, 331, 362, 412, 450, 504, 560, 624, 666,
  711, 779, 857, 911, 997, 1059, 1125, 1190, 1264, 1370, 1452, 1538, 1628, 1722, 1809, 1911, 1989, 2099, 2213, 2331,
]
/** Older printers, the GC420 among them, stop at this magnification. */
const MAX_QR_MAGNIFICATION = 10

export function qrModules(bytes: number): number {
  return 21 + 4 * QR_BYTES_M.findIndex((capacity) => capacity >= bytes)
}

/** Code 128 set B: a start, one symbol per character, a checksum (11 modules each) and a 13-module stop. */
export function code128Modules(text: string): number {
  return 11 * (text.length + 2) + 13
}

/**
 * Lay a design out on the printer's dots. A landscape design is turned a quarter turn clockwise,
 * so `place` maps a rectangle on the label as read to the label as fed.
 */
export function designZpl(design: Design, density: Density, measure: Measure, quantity = 1, offset?: Offset): DesignZpl {
  const origin = origins(design.width, design.height, density, offset)
  const fontMeasure = printerMeasure(measure)
  const page = designSize(design)
  const feedWidth = labelDots(design.width, density)
  const inch = 25.4 * density
  const rotation = design.landscape ? 'R' : 'N'
  const fields: string[] = []
  const bounds = new Map<string, Rect>()
  const problems: DesignZpl['problems'] = []

  const radius = isRound(design) ? labelDots(page.width, density) / 2 : null
  /** Whether a rectangle in dots, inside the square around a round label, is also inside the circle. */
  const inCircle = (x: number, y: number, w: number, h: number) => radius === null
    || Math.hypot(Math.max(Math.abs(x - radius), Math.abs(x + w - radius)), Math.max(Math.abs(y - radius), Math.abs(y + h - radius))) <= radius + 0.007 * inch

  /** `^FO` for a rectangle given in dots on the label as read. */
  const place = (x: number, y: number, h: number) => design.landscape
    ? origin(Math.max(0, feedWidth - y - h), x)
    : origin(x, y)

  const textLine = (text: string, x: number, y: number, w: number, size: number, align: TextElement['align']) => {
    // Inside a field block a backslash is an escape of its own, so it is doubled there.
    const block = align === 'left' ? '' : `^FB${w},1,0,${align === 'center' ? 'C' : 'R'}`
    fields.push(`${place(x, y, size)}^A0${rotation},${size},${size}${block}${fieldData(block ? text.replaceAll('\\', '\\\\') : text)}`)
  }

  const draw = (element: DesignElement): Rect => {
    const problem = (message: string) => problems.push({ id: element.id, message })
    const x = dots(element.x, density)
    const y = dots(element.y, density)
    const w = Math.max(1, dots(element.w, density))

    switch (element.type) {
      case 'text': {
        const layout = (points: number) => {
          const size = dots(points / 72, density)
          const step = Math.round(size * TEXT_LINE_HEIGHT)
          const lines = wrapText(element.text, points, element.w * 72, fontMeasure)
          return { points, size, step, lines, height: step * (lines.length - 1) + size }
        }
        const fits = ({ points, size, step, lines, height }: ReturnType<typeof layout>) => y + height <= labelDots(page.height, density)
          && lines.every((line, index) => {
            const width = (fontMeasure(line, points, true) / 72) * inch
            const left = element.align === 'left' ? x : element.align === 'center' ? x + (w - width) / 2 : x + w - width
            return line === '' || inCircle(left, y + index * step, width, size)
          })
        let fitted = layout(element.size)
        if (design.returnSheet && !fits(fitted)) {
          // Find the largest half-point size that fits, including rounding to printer dots.
          let low = MIN_TEXT_SIZE * 2
          let high = Math.floor(element.size * 2)
          fitted = layout(MIN_TEXT_SIZE)
          while (low <= high) {
            const mid = Math.floor((low + high) / 2)
            const candidate = layout(mid / 2)
            if (fits(candidate)) {
              fitted = candidate
              low = mid + 1
            } else high = mid - 1
          }
        }
        const { size, step, lines } = fitted
        if (radius !== null && !fits(fitted)) {
          problem('Part of this is outside the round label.')
        }
        lines.forEach((line, index) => {
          if (line !== '') {
            textLine(line, x, y + index * step, w, size, element.align)
          }
        })
        if (!printerFontCovers(element.text)) {
          problem('Some characters may be missing from the printer’s built-in font. Check the first print.')
        }
        return { x, y, w, h: step * (lines.length - 1) + size }
      }
      case 'barcode': {
        const h = Math.max(1, dots(element.h, density))
        const captionSize = dots(CAPTION_POINTS / 72, density)
        const height = element.caption ? h + dots(CAPTION_GAP, density) + captionSize : h
        if (element.text === '' || !/^[\x20-\x7e]+$/.test(element.text)) {
          problem(element.text === '' ? 'Type something for the barcode to hold.' : 'A barcode can only hold unaccented letters, digits and common punctuation. Use a QR code for anything else.')
          return { x, y, w, h: height }
        }
        const module = Math.min(10, Math.floor(w / code128Modules(element.text)))
        if (module < 1) {
          problem('This barcode needs more width, or less text.')
          return { x, y, w, h: height }
        }
        if (module < 2) {
          problem('The bars are only one dot wide and may not scan. Make the barcode wider.')
        }
        const width = module * code128Modules(element.text)
        // `>` starts a code-set command inside Code 128 data; `>0` is the character itself.
        fields.push(`${place(x, y, h)}^BY${module},3,${h}^BC${rotation},${h},N,N,N,N${fieldData(element.text.replaceAll('>', '>0'))}`)
        if (element.caption) {
          const fit = Math.min(1, (width / inch) * 72 / fontMeasure(element.text, CAPTION_POINTS, true))
          textLine(element.text, x, y + h + dots(CAPTION_GAP, density), width, Math.floor(captionSize * fit), 'center')
        }
        return { x, y, w: width, h: height }
      }
      case 'qr': {
        const text = element.text.normalize('NFC')
        const bytes = new TextEncoder().encode(text).length
        if (bytes === 0) {
          problem('Type something for the QR code to hold.')
          return { x, y, w, h: w }
        }
        const modules = qrModules(bytes)
        const magnification = Math.min(MAX_QR_MAGNIFICATION, Math.floor(w / modules))
        if (magnification < 1) {
          problem('This QR code needs more room, or less text.')
          return { x, y, w, h: w }
        }
        if (magnification < 2) {
          problem('The QR code’s squares are only one dot wide and may not scan. Make it larger.')
        }
        const size = magnification * modules
        // Naming byte mode and a length keeps the size as worked out above. Readers of ZPL disagree on
        // whether that length counts bytes or characters, so text where they differ is left to the
        // printer's automatic mode. `^BY` height 1 because printers move a QR code down by that height.
        const mode = bytes === text.length ? `MM,B${String(bytes).padStart(4, '0')}` : 'MA,'
        fields.push(`${place(x, y, size)}^BY2,3,1^BQN,2,${magnification}${fieldData(text).replace('^FD', `^FD${mode}`)}`)
        return { x, y, w: size, h: size }
      }
      case 'box': {
        const h = Math.max(1, dots(element.h, density))
        const [width, height] = design.landscape ? [h, w] : [w, h]
        const thickness = element.filled ? Math.min(w, h) : Math.min(w, h, Math.max(1, dots(element.thickness, density)))
        fields.push(`${place(x, y, h)}^GB${width},${height},${thickness}^FS`)
        return { x, y, w, h }
      }
    }
  }

  for (const element of design.elements) {
    const rect = draw(element)
    const inches = { x: rect.x / inch, y: rect.y / inch, w: rect.w / inch, h: rect.h / inch }
    bounds.set(element.id, inches)
    // Half a point of slack for rounding to dots.
    // Text is checked line by line above. A box may run past the circle on purpose: it is cut off there.
    if ((element.type === 'barcode' || element.type === 'qr') && !inCircle(rect.x, rect.y, rect.w, rect.h)) {
      problems.push({ id: element.id, message: 'Part of this is outside the round label.' })
    }
    if (inches.x + inches.w > page.width + 0.007 || inches.y + inches.h > page.height + 0.007) {
      problems.push({ id: element.id, message: 'Part of this runs off the label.' })
    }
  }

  return { zpl: format(design.width, design.height, density, fields, quantity), bounds, problems }
}
