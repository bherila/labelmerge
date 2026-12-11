import { PDFDocument, type PDFFont, type PDFPage, StandardFonts, rgb } from 'pdf-lib'

import { type Job, type Measure, pagesOf, placeLabel } from './layout'
import { PAGE_HEIGHT_INCHES, PAGE_WIDTH_INCHES, type SheetSpec, labelsPerPage } from './sheets'

const POINTS = 72
const PAGE_WIDTH = PAGE_WIDTH_INCHES * POINTS
const PAGE_HEIGHT = PAGE_HEIGHT_INCHES * POINTS

interface Fonts {
  regular: PDFFont
  bold: PDFFont
}

/**
 * The PDF uses the standard Helvetica fonts, which every viewer and printer has, so nothing is
 * embedded. They cover Latin-1 and the Windows-1252 extras (curly quotes, dashes, €), not every
 * script: a character they cannot show is printed as "?" and reported back to the caller.
 */
function encodable(fonts: Fonts): (text: string) => { text: string, replaced: boolean } {
  const cache = new Map<string, boolean>()
  const supported = (character: string) => {
    let ok = cache.get(character)
    if (ok === undefined) {
      try {
        fonts.regular.encodeText(character)
        fonts.bold.encodeText(character)
        ok = true
      } catch {
        ok = false
      }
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

async function newDocument(title: string): Promise<{ pdf: PDFDocument, fonts: Fonts }> {
  const pdf = await PDFDocument.create()
  pdf.setTitle(title)
  pdf.setProducer('labelmerge')
  pdf.setCreator('labelmerge')

  return { pdf, fonts: { regular: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold) } }
}

export interface LabelsPdf {
  bytes: Uint8Array
  /** 1-based numbers of the labels where a character was replaced with "?". */
  replacedLabels: number[]
}

export async function labelsPdf(job: Job): Promise<LabelsPdf> {
  const { pdf, fonts } = await newDocument(`Avery ${job.settings.sheet} labels`)
  const clean = encodable(fonts)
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
  pagesOf(cleanJob).forEach((page, pageIndex) => {
    const pdfPage = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT])
    page.forEach((lines, index) => {
      if (!lines || lines.length === 0) {
        return
      }

      const placed = placeLabel(lines, pageIndex * perPage + index, cleanJob, measure)
      for (const line of placed.lines) {
        if (line.text === '') {
          continue
        }
        const font = fontFor(line.bold)
        // Centre the glyphs vertically in the line's box, as the original renderer did.
        const glyphHeight = font.heightAtSize(line.size)
        const ascent = font.heightAtSize(line.size, { descender: false })
        const baselineFromTop = line.top * POINTS + (placed.lineHeight * POINTS - glyphHeight) / 2 + ascent
        pdfPage.drawText(line.text, { x: line.left * POINTS, y: PAGE_HEIGHT - baselineFromTop, size: line.size, font })
      }
    })
  })

  return { bytes: await pdf.save(), replacedLabels: [...replaced].sort((a, b) => a - b) }
}

function line(page: PDFPage, x1: number, y1: number, x2: number, y2: number, thickness: number, gray: number): void {
  page.drawLine({
    start: { x: x1 * POINTS, y: PAGE_HEIGHT - y1 * POINTS },
    end: { x: x2 * POINTS, y: PAGE_HEIGHT - y2 * POINTS },
    thickness: thickness * POINTS,
    color: rgb(gray, gray, gray),
  })
}

/**
 * One sheet with every label's outline, a quarter-inch grid and a red crosshair at each label's
 * corner. Print it on plain paper and hold it against a label sheet to check the printer's
 * alignment before printing labels.
 */
export async function calibrationPdf(sheetNumber: string, spec: SheetSpec): Promise<Uint8Array> {
  const { pdf } = await newDocument(`Avery ${sheetNumber} calibration`)
  const page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT])

  for (let x = 0; x <= PAGE_WIDTH_INCHES; x += 0.25) {
    line(page, x, 0, x, PAGE_HEIGHT_INCHES, 0.001, 0.9)
  }
  for (let y = 0; y <= PAGE_HEIGHT_INCHES; y += 0.25) {
    line(page, 0, y, PAGE_WIDTH_INCHES, y, 0.001, 0.9)
  }

  for (let row = 0; row < spec.rows; row += 1) {
    for (let column = 0; column < spec.columns; column += 1) {
      const x = spec.leftMargin + column * spec.hPitch
      const y = spec.topMargin + row * spec.vPitch

      for (let offset = 0.25; offset < spec.labelWidth; offset += 0.25) {
        line(page, x + offset, y, x + offset, y + spec.labelHeight, 0.002, 0.69)
      }
      for (let offset = 0.25; offset < spec.labelHeight; offset += 0.25) {
        line(page, x, y + offset, x + spec.labelWidth, y + offset, 0.002, 0.69)
      }

      page.drawRectangle({
        x: x * POINTS,
        y: PAGE_HEIGHT - (y + spec.labelHeight) * POINTS,
        width: spec.labelWidth * POINTS,
        height: spec.labelHeight * POINTS,
        borderColor: rgb(0.47, 0.47, 0.47),
        borderWidth: 0.003 * POINTS,
      })

      const red = { thickness: 0.006 * POINTS, color: rgb(0.7, 0, 0) }
      page.drawLine({ start: { x: (x - 0.08) * POINTS, y: PAGE_HEIGHT - y * POINTS }, end: { x: (x + 0.08) * POINTS, y: PAGE_HEIGHT - y * POINTS }, ...red })
      page.drawLine({ start: { x: x * POINTS, y: PAGE_HEIGHT - (y - 0.08) * POINTS }, end: { x: x * POINTS, y: PAGE_HEIGHT - (y + 0.08) * POINTS }, ...red })
    }
  }

  return pdf.save()
}
