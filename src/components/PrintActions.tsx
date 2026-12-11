import { Download, FileText, Printer } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { downloadPdf, openPdf } from '../lib/browser'
import type { Job } from '../lib/layout'
import { sheetFor } from '../lib/sheets'
import { button, primaryButton } from './ui'

/**
 * `ready` is for a page opened from a print link (an assistant's, say): a browser opens a PDF only
 * from a click, so instead of opening it the page points at the button that does, once.
 */
export function PrintActions({ job, name = 'labels', ready = false }: { job: Job, name?: string, ready?: boolean }) {
  const openButton = useRef<HTMLButtonElement>(null)
  const pointed = useRef(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [warning, setWarning] = useState<string | null>(null)
  const sheet = job.settings.sheet
  const base = name.replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-').toLowerCase().slice(0, 60) || 'labels'

  async function makePdf(): Promise<Uint8Array> {
    const [{ labelsPdf }, { loadNotoSans }] = await Promise.all([import('../lib/pdf'), import('../lib/unicodeFonts')])
    const result = await labelsPdf(job, loadNotoSans)
    const count = result.replacedLabels.length
    setWarning(count === 0 ? null
      : `Some characters can't be printed with the label font and were replaced with "?" (label${count === 1 ? '' : 's'} ${result.replacedLabels.slice(0, 10).join(', ')}${count > 10 ? '…' : ''}). Latin, Greek, Cyrillic and Vietnamese print; scripts such as Chinese, Japanese, Korean or Arabic do not yet.`)

    return result.bytes
  }

  async function makeCalibration(): Promise<Uint8Array> {
    const { calibrationPdf } = await import('../lib/pdf')
    return calibrationPdf(sheet, sheetFor(sheet))
  }

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setProblem(null)
    try {
      await action()
    } catch (cause) {
      setProblem(cause instanceof Error ? `Could not make the PDF: ${cause.message}` : 'Could not make the PDF.')
    } finally {
      setBusy(false)
    }
  }

  const canPrint = job.error === null && job.labelCount > 0 && !busy
  const filename = `${base}-avery-${sheet}.pdf`

  useEffect(() => {
    if (ready && canPrint && !pointed.current) {
      pointed.current = true
      openButton.current?.scrollIntoView({ block: 'center' })
      openButton.current?.focus({ preventScroll: true })
    }
  }, [ready, canPrint])

  return (
    <div className={`flex flex-col gap-2 ${ready ? 'rounded-lg border border-blue-200 bg-blue-50 p-3 dark:border-blue-900 dark:bg-blue-950/40' : ''}`}>
      {ready && (
        <p className="text-sm font-medium text-blue-900 dark:text-blue-200">
          {canPrint || busy ? `Ready to print: ${jobSummary(job)} on Avery ${sheet}. Open the PDF, then print it.` : jobSummary(job)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button ref={openButton} type="button" className={primaryButton} disabled={!canPrint} onClick={() => void run(() => openPdf(makePdf, filename))}>
          <FileText className="size-4" aria-hidden />
          Open PDF
        </button>
        <button type="button" className={button} disabled={!canPrint} onClick={() => void run(() => downloadPdf(makePdf, filename))}>
          <Download className="size-4" aria-hidden />
          Download PDF
        </button>
        <button type="button" className={button} disabled={busy} onClick={() => void run(() => openPdf(makeCalibration, `calibration-avery-${sheet}.pdf`))}>
          <Printer className="size-4" aria-hidden />
          Calibration sheet
        </button>
      </div>
      {(problem || warning) && (
        <p role="alert" className={`text-sm ${problem ? 'text-red-700 dark:text-red-400' : 'text-amber-800 dark:text-amber-300'}`}>{problem ?? warning}</p>
      )}
      <p className="text-xs text-slate-600 dark:text-slate-400">
        Print at 100% (“Actual size”), not “Fit to page”. Print the calibration sheet on plain paper first and hold it against a label sheet to check the alignment.
      </p>
    </div>
  )
}

export function jobSummary(job: Job): string {
  return job.error ?? `${job.labelCount.toLocaleString('en-US')} ${job.labelCount === 1 ? 'label' : 'labels'} · ${job.pageCount} ${job.pageCount === 1 ? 'page' : 'pages'}`
}
