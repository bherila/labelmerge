import { type ReturnSheet, returnSpec, validSheetCount, validSkip } from './returnSheet'
import { PDFDocument, type PDFFont, type PDFPage, StandardFonts, appendBezierCurve, clip, concatTransformationMatrix, endPath, moveTo, popGraphicsState, pushGraphicsState, rectangle, rgb } from 'pdf-lib'

import type { Offset } from './calibration'
import { type Job, type Measure, pagesOf, placeLabel } from './layout'
import { PAGE_HEIGHT_INCHES, PAGE_WIDTH_INCHES, type SheetSpec, fitsLetterProof, labelsPerPage, sheetName } from './sheets'

const POINTS = 72
const PAGE_WIDTH = PAGE_WIDTH_INCHES * POINTS
const PAGE_HEIGHT = PAGE_HEIGHT_INCHES * POINTS

interface Fonts {
  regular: PDFFont
  bold: PDFFont
}

/** Regular and bold TrueType bytes of a font that covers more scripts than Helvetica. */
export type LoadUnicodeFont = (weight: 'regular' | 'bold') => Promise<Uint8Array>

type Supported = (character: string) => boolean

/**
 * The PDF uses the standard Helvetica fonts when it can: every viewer and printer has them, so
 * nothing is embedded and the file stays small. They cover Latin-1 and the Windows-1252 extras
 * (curly quotes, dashes, €) only. When a label needs anything else, the whole document switches to
 * the fonts from `loadUnicodeFont` (Noto Sans in the app: Latin, Greek, Cyrillic, Vietnamese),
 * embedded whole: pdf-lib's subsetting drops glyphs from Noto Sans. A character neither covers is
 * printed as "?" and reported back to the caller. The on-screen preview still measures with
 * Helvetica's metrics, so a line that only just fits may shrink a little differently in such a PDF.
 */
function standardSupport(fonts: Fonts): Supported {
  return (character) => {
    try {
      fonts.regular.encodeText(character)
      fonts.bold.encodeText(character)
      return true
    } catch {
      return false
    }
  }
}

function embeddedSupport(fonts: Fonts): Supported {
  const regular = new Set(fonts.regular.getCharacterSet())
  const bold = fonts.bold === fonts.regular ? regular : new Set(fonts.bold.getCharacterSet())

  return (character) => {
    const code = character.codePointAt(0)!
    return regular.has(code) && bold.has(code)
  }
}

function encodable(isSupported: Supported): (text: string) => { text: string, replaced: boolean } {
  const cache = new Map<string, boolean>()
  const supported = (character: string) => {
    let ok = cache.get(character)
    if (ok === undefined) {
      ok = isSupported(character)
      cache.set(character, ok)
    }

    return ok
  }

  return (input) => {
    let replaced = false
    let text = ''
    for (const character of input.normalize('NFC')) {
      if (supported(character)) {
        text += character
      } else {
        text += '?'
        replaced = true
      }
    }

    return { text, replaced }
  }
}

async function newDocument(title: string): Promise<PDFDocument> {
  const pdf = await PDFDocument.create()
  pdf.setTitle(title)
  pdf.setProducer('labelmerge')
  pdf.setCreator('labelmerge')

  return pdf
}

async function standardFonts(pdf: PDFDocument): Promise<Fonts> {
  return { regular: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold) }
}

export interface LabelsPdf {
  bytes: Uint8Array
  /** 1-based numbers of the labels where a character was replaced with "?". */
  replacedLabels: number[]
}

/** Whether every character of every label can be drawn with `supported`. */
function allSupported(job: Job, supported: Supported): boolean {
  return job.slots.every((label) => !label || label.every((line) => [...line.normalize('NFC')].every(supported)))
}

async function embedUnicodeFonts(pdf: PDFDocument, load: LoadUnicodeFont, useBold: boolean): Promise<Fonts> {
  const [{ default: fontkit }, regularBytes, boldBytes] = await Promise.all([
    import('@pdf-lib/fontkit'), load('regular'), useBold ? load('bold') : undefined,
  ])
  pdf.registerFontkit(fontkit)
  const regular = await pdf.embedFont(regularBytes, { subset: false })
  const bold = boldBytes ? await pdf.embedFont(boldBytes, { subset: false }) : regular

  return { regular, bold }
}

function applyOffset(page: PDFPage, offset?: Offset): void {
  if (offset) {
    const points = POINTS / 25.4
    page.pushOperators(concatTransformationMatrix(1, 0, 0, 1, offset.x * points, -offset.y * points))
  }
}

/** Draw in the original label coordinate system. Clip overflow just as a native page would. */
function labelPage(pdf: PDFDocument, width: number, height: number, letterProof: boolean, offset?: Offset): PDFPage {
  const w = width * POINTS
  const h = height * POINTS
  if (!letterProof) {
    const page = pdf.addPage([w, h])
    applyOffset(page, offset)
    return page
  }
  if (!fitsLetterProof(width, height)) throw new Error('Label too large for an actual-size US Letter proof.')

  const page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT])
  const left = (PAGE_WIDTH - w) / 2
  const bottom = (PAGE_HEIGHT - h) / 2
  page.setTrimBox(left, bottom, w, h)
  for (const dx of [-1, 1]) {
    for (const dy of [-1, 1]) {
      const x = dx < 0 ? left : left + w
      const y = dy < 0 ? bottom : bottom + h
      page.drawLine({ start: { x: x + dx * 4, y }, end: { x: x + dx * 14, y }, thickness: 0.5 })
      page.drawLine({ start: { x, y: y + dy * 4 }, end: { x, y: y + dy * 14 }, thickness: 0.5 })
    }
  }
  page.pushOperators(concatTransformationMatrix(1, 0, 0, 1, left, bottom), rectangle(0, 0, w, h), clip(), endPath())

  return page
}

export async function labelsPdf(job: Job, loadUnicodeFont?: LoadUnicodeFont, letterProof = false, offset?: Offset): Promise<LabelsPdf & { embeddedFonts: boolean }> {
  const pdf = await newDocument(`${sheetName(job.settings.sheet)} labels`)
  // Checked in a scratch document, so a PDF that switches fonts carries no unused Helvetica.
  const embeddedFonts = loadUnicodeFont !== undefined && !allSupported(job, standardSupport(await standardFonts(await PDFDocument.create())))
  const fonts = embeddedFonts ? await embedUnicodeFonts(pdf, loadUnicodeFont, job.settings.boldFirstLine) : await standardFonts(pdf)
  const clean = encodable(embeddedFonts ? embeddedSupport(fonts) : standardSupport(fonts))
  const replaced = new Set<number>()
  const fontFor = (bold: boolean) => (bold ? fonts.bold : fonts.regular)
  const skip = job.settings.skip

  // Sanitize first so text is measured exactly as it will be drawn.
  const slots = job.slots.map((label, slot) => label?.map((line) => {
    const result = clean(line)
    if (result.replaced) {
      replaced.add(slot - skip + 1)
    }

    return result.text
  }) ?? null)
  const cleanJob: Job = { ...job, slots }
  const measure: Measure = (text, size, bold) => fontFor(bold).widthOfTextAtSize(text, size)

  const perPage = labelsPerPage(job.spec)
  const pageHeight = job.spec.pageHeight * POINTS
  pagesOf(cleanJob).forEach((page, pageIndex) => {
    const pdfPage = labelPage(pdf, job.spec.pageWidth, job.spec.pageHeight, letterProof, offset)
    page.forEach((lines, index) => {
      if (!lines || lines.length === 0) {
        return
      }

      const placed = placeLabel(lines, pageIndex * perPage + index, cleanJob, measure)
      for (const line of placed.lines) {
        if (line.text === '') {
          continue
        }
        if (measure(line.text, line.size, line.bold) > line.roomPoints + 0.001) {
          const number = pageIndex * perPage + index - skip + 1
          throw new Error(`Label ${number} is too wide. Reduce the horizontal margin or shorten the line.`)
        }
        const font = fontFor(line.bold)
        // Centre the glyphs vertically in the line's box, as the original renderer did.
        const glyphHeight = font.heightAtSize(line.size)
        const ascent = font.heightAtSize(line.size, { descender: false })
        const baselineFromTop = line.top * POINTS + (placed.lineHeight * POINTS - glyphHeight) / 2 + ascent
        pdfPage.drawText(line.text, { x: line.left * POINTS, y: pageHeight - baselineFromTop, size: line.size, font })
      }
    })
  })

  return { bytes: await pdf.save(), replacedLabels: [...replaced].sort((a, b) => a - b), embeddedFonts }
}

/** A page per picture, the size of the label, holding the printer's own dots, so a PDF matches its ZPL. */
export async function imagePdf(pngs: Uint8Array[], width: number, height: number, letterProof = false, offset?: Offset): Promise<Uint8Array> {
  const pdf = await newDocument('Label')
  for (const png of pngs) {
    const page = labelPage(pdf, width, height, letterProof, offset)
    const image = await pdf.embedPng(png)
    page.drawImage(image, { x: 0, y: 0, width: width * POINTS, height: height * POINTS })
  }

  return pdf.save()
}

/** Keep what is drawn next, until `popGraphicsState`, inside a circle. In points. */
function clipToCircle(page: PDFPage, x: number, y: number, r: number): void {
  const k = r * 0.5522847498 // How far a cubic curve's handles reach to draw a quarter circle.
  page.pushOperators(
    pushGraphicsState(), moveTo(x + r, y),
    appendBezierCurve(x + r, y + k, x + k, y + r, x, y + r), appendBezierCurve(x - k, y + r, x - r, y + k, x - r, y),
    appendBezierCurve(x - r, y - k, x - k, y - r, x, y - r), appendBezierCurve(x + k, y - r, x + r, y - k, x + r, y),
    clip(), endPath(),
  )
}

/** Embed the design once and place it at the exact stock dimensions on every sheet, after the first sheet's `skip` used labels. */
export async function repeatPdf(png: Uint8Array, sheet: ReturnSheet, count: number, offset?: Offset, skip = 0): Promise<Uint8Array> {
  if (!validSheetCount(count)) throw new Error('Invalid sheet count.')
  const spec = returnSpec(sheet)
  if (!validSkip(skip, spec)) throw new Error('Invalid number of labels to skip.')
  const pdf = await newDocument('Return address labels')
  const image = await pdf.embedPng(png)
  for (let i = 0; i < count; i++) {
    const page = pdf.addPage([spec.pageWidth * POINTS, spec.pageHeight * POINTS])
    applyOffset(page, offset)
    for (let row = 0; row < spec.rows; row++) {
      for (let col = 0; col < spec.columns; col++) {
        if (i === 0 && row * spec.columns + col < skip) continue
        const cell = {
          x: (spec.leftMargin + col * spec.hPitch) * POINTS,
          y: (spec.pageHeight - spec.topMargin - row * spec.vPitch - spec.labelHeight) * POINTS,
          width: spec.labelWidth * POINTS,
          height: spec.labelHeight * POINTS,
        }
        if (spec.shape) clipToCircle(page, cell.x + cell.width / 2, cell.y + cell.height / 2, cell.width / 2)
        page.drawImage(image, cell)
        if (spec.shape) page.pushOperators(popGraphicsState())
      }
    }
  }
  return pdf.save()
}

function line(page: PDFPage, x1: number, y1: number, x2: number, y2: number, thickness: number, gray: number): void {
  page.drawLine({
    start: { x: x1 * POINTS, y: page.getHeight() - y1 * POINTS },
    end: { x: x2 * POINTS, y: page.getHeight() - y2 * POINTS },
    thickness: thickness * POINTS,
    color: rgb(gray, gray, gray),
  })
}

/**
 * One sheet with every label's outline, a quarter-inch grid and a red crosshair at each label's
 * corner, or at the centre of a round label. Print it on plain paper and hold it against a label sheet to check the printer's
 * alignment before printing labels.
 */
export async function calibrationPdf(sheetNumber: string, spec: SheetSpec, offset?: Offset): Promise<Uint8Array> {
  const pdf = await newDocument(`${sheetName(sheetNumber)} calibration`)
  const page = pdf.addPage([spec.pageWidth * POINTS, spec.pageHeight * POINTS])

  applyOffset(page, offset)
  for (let x = 0; x <= spec.pageWidth; x += 0.25) {
    line(page, x, 0, x, spec.pageHeight, 0.001, 0.9)
  }
  for (let y = 0; y <= spec.pageHeight; y += 0.25) {
    line(page, 0, y, spec.pageWidth, y, 0.001, 0.9)
  }

  for (let row = 0; row < spec.rows; row += 1) {
    for (let column = 0; column < spec.columns; column += 1) {
      const x = spec.leftMargin + column * spec.hPitch
      const y = spec.topMargin + row * spec.vPitch

      const radius = spec.shape ? spec.labelWidth / 2 : 0
      const bottomLeft = { x: x * POINTS, y: page.getHeight() - (y + spec.labelHeight) * POINTS }
      if (radius) clipToCircle(page, bottomLeft.x + radius * POINTS, bottomLeft.y + radius * POINTS, radius * POINTS)
      for (let offset = 0.25; offset < spec.labelWidth; offset += 0.25) {
        line(page, x + offset, y, x + offset, y + spec.labelHeight, 0.002, 0.69)
      }
      for (let offset = 0.25; offset < spec.labelHeight; offset += 0.25) {
        line(page, x, y + offset, x + spec.labelWidth, y + offset, 0.002, 0.69)
      }
      if (radius) page.pushOperators(popGraphicsState())

      const outline = { borderColor: rgb(0.47, 0.47, 0.47), borderWidth: 0.003 * POINTS }
      if (radius) {
        page.drawCircle({ x: bottomLeft.x + radius * POINTS, y: bottomLeft.y + radius * POINTS, size: radius * POINTS, ...outline })
      } else {
        page.drawRectangle({ ...bottomLeft, width: spec.labelWidth * POINTS, height: spec.labelHeight * POINTS, ...outline })
      }

      const crossX = (x + radius) * POINTS
      const crossY = page.getHeight() - (y + radius) * POINTS
      const red = { thickness: 0.006 * POINTS, color: rgb(0.7, 0, 0) }
      page.drawLine({ start: { x: crossX - 0.08 * POINTS, y: crossY }, end: { x: crossX + 0.08 * POINTS, y: crossY }, ...red })
      page.drawLine({ start: { x: crossX, y: crossY + 0.08 * POINTS }, end: { x: crossX, y: crossY - 0.08 * POINTS }, ...red })
    }
  }

  return pdf.save()
}
