import { calibrationPdf, imagePdf, labelsPdf } from './pdf'
import type { PdfRequest, PdfResponse } from './renderPdf'
import { sheetFor } from './sheets'
import { loadNotoSans } from './unicodeFonts'

self.onmessage = async ({ data }: MessageEvent<PdfRequest>) => {
  try {
    const result: PdfResponse = data.type === 'labels'
      ? await labelsPdf(data.job, loadNotoSans, data.letterProof)
      : {
          bytes: data.type === 'image' ? await imagePdf(data.pngs, data.width, data.height, data.letterProof) : await calibrationPdf(data.sheet, sheetFor(data.sheet)),
          replacedLabels: [],
        }
    self.postMessage(result, { transfer: [result.bytes.buffer] })
  } catch (cause) {
    self.postMessage({ error: cause instanceof Error ? cause.message : 'PDF generation failed.' } satisfies PdfResponse)
  }
}
