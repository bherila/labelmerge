import type { Offset } from './calibration'
import type { ReturnSheet } from './returnSheet'
import type { Job } from './layout'
import type { LabelsPdf } from './pdf'

export type PdfRequest = { offset?: Offset } & (
  | { type: 'labels', job: Job, letterProof?: boolean }
  | { type: 'calibration', sheet: ReturnSheet }
  | { type: 'repeat', sheet: ReturnSheet, count: number, skip: number, png: Uint8Array }
  /** Labels already drawn, one PNG each; width and height are the label's, in inches. */
  | { type: 'image', pngs: Uint8Array[], width: number, height: number, letterProof?: boolean }
)
export type PdfResponse = LabelsPdf | { error: string }

/** Each request owns its worker, so concurrent jobs cannot mix replies or retain addresses. */
export async function renderPdf(request: PdfRequest): Promise<LabelsPdf> {
  const worker = new Worker(new URL('./pdf.worker.ts', import.meta.url), { type: 'module' })
  try {
    return await new Promise<LabelsPdf>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<PdfResponse>) => {
        if ('error' in data) reject(new Error(data.error))
        else resolve(data)
      }
      worker.onerror = () => reject(new Error('PDF generator could not start. Reload the page and try again.'))
      worker.onmessageerror = () => reject(new Error('Could not read the generated PDF.'))
      worker.postMessage(request)
    })
  } finally {
    worker.terminate()
  }
}
