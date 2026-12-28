import { calibrationPdf, imagePdf, labelsPdf, repeatPdf } from './pdf'
import type { PdfRequest, PdfResponse } from './renderPdf'
import { returnSpec, sheetKey } from './returnSheet'
import { loadNotoSans } from './unicodeFonts'

self.onmessage = async ({ data }: MessageEvent<PdfRequest>) => {
  try {
    const result: PdfResponse = data.type === 'labels'
      ? await labelsPdf(data.job, loadNotoSans, data.letterProof, data.offset)
      : {
          bytes: data.type === 'image'
            ? await imagePdf(data.pngs, data.width, data.height, data.letterProof, data.offset)
            : data.type === 'repeat'
              ? await repeatPdf(data.png, data.sheet, data.count, data.offset, data.skip)
              : await calibrationPdf(sheetKey(data.sheet), returnSpec(data.sheet), data.offset),
          replacedLabels: [],
        }
    self.postMessage(result, { transfer: [result.bytes.buffer] })
  } catch (cause) {
    self.postMessage({ error: cause instanceof Error ? cause.message : 'PDF generation failed.' } satisfies PdfResponse)
  }
}
