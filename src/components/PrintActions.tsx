import { Download, FileText, Printer } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { downloadPdf, downloadZpl, fileBase, measureInBrowser, openPdf } from '../lib/browser'
import type { Job } from '../lib/layout'
import { useDensity } from '../lib/printer'
import { renderPdf } from '../lib/renderPdf'
import { sheetName, sheetSlug } from '../lib/sheets'
import { jobZpl } from '../lib/zpl'
import { CalibrationPanel, useCalibration } from './Calibration'
import { LetterProof, ZplHelp } from './Thermal'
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
  const { thermal } = job.spec
  const [density] = useDensity()
  const calibration = useCalibration(thermal ? { width: job.spec.labelWidth, height: job.spec.labelHeight, density } : { sheet })
  const base = `${fileBase(name)}-${sheetSlug(sheet)}`

  async function makePdf(letterProof = false): Promise<Uint8Array> {
    const result = await renderPdf({ type: 'labels', job, letterProof, offset: calibration.offset })
    const count = result.replacedLabels.length
    setWarning(count === 0 ? null
      : `Some characters can't be printed with the label font and were replaced with "?" (${labelNumbers(result.replacedLabels)}). Latin, Greek, Cyrillic and Vietnamese print; scripts such as Chinese, Japanese, Korean or Arabic do not yet.`)

    return result.bytes
  }

  function makeZpl() {
    try {
      prepareZpl()
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not make the ZPL.')
    }
  }

  function prepareZpl() {
    setProblem(null)
    const { zpl, cut, unsupported } = jobZpl(job, density, measureInBrowser, calibration.offset)
    const warnings = [
      cut.length > 0 && `Some text does not fit and will be cut off (${labelNumbers(cut)}). Choose a larger label or shorten the lines.`,
      unsupported.length > 0 && `Some characters may be missing from the printer’s built-in font (${labelNumbers(unsupported)}). Check the first print, or use the PDF.`,
    ].filter(Boolean)
    setWarning(warnings.length > 0 ? warnings.join(' ') : null)
    downloadZpl(zpl, `${base}.zpl`)
  }

  async function makeCalibration(): Promise<Uint8Array> {
    return (await renderPdf({ type: 'calibration', sheet, offset: calibration.offset })).bytes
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
  const filename = `${base}.pdf`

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
          {canPrint || busy ? `Ready to print: ${jobSummary(job)} on ${sheetName(sheet)}. ${thermal ? 'Download the ZPL for a Zebra-compatible printer, or open the PDF.' : 'Open the PDF, then print it.'}` : jobSummary(job)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {thermal && (
          <button ref={openButton} type="button" className={primaryButton} disabled={!canPrint} onClick={makeZpl}>
            <Download className="size-4" aria-hidden />
            Download ZPL
          </button>
        )}
        <button ref={thermal ? undefined : openButton} type="button" className={thermal ? button : primaryButton} disabled={!canPrint} onClick={() => void run(() => openPdf(makePdf, filename))}>
          <FileText className="size-4" aria-hidden />
          Open PDF
        </button>
        <button type="button" className={button} disabled={!canPrint} onClick={() => void run(() => downloadPdf(makePdf, filename))}>
          <Download className="size-4" aria-hidden />
          Download PDF
        </button>
        {!thermal && (
          <button type="button" className={button} disabled={busy} onClick={() => void run(() => openPdf(makeCalibration, `calibration-avery-${sheet}.pdf`))}>
            <Printer className="size-4" aria-hidden />
            Calibration sheet
          </button>
        )}
      </div>
      {thermal && (
        <LetterProof width={job.spec.labelWidth} height={job.spec.labelHeight} disabled={!canPrint}
          onClick={() => void run(() => downloadPdf(() => makePdf(true), `${base}-letter-proof.pdf`))} />
      )}
      <CalibrationPanel calibration={calibration} />
      {busy && <p role="status" className="text-sm">Preparing PDF…</p>}
      {(problem || warning) && (
        <p role="alert" className={`text-sm ${problem ? 'text-red-700 dark:text-red-400' : 'text-amber-800 dark:text-amber-300'}`}>{problem ?? warning}</p>
      )}
      {thermal ? <ZplHelp filename={`${base}.zpl`} /> : (
        <p className="text-xs text-slate-600 dark:text-slate-400">
          Print at 100% (“Actual size”), not “Fit to page”. Print the calibration sheet on plain paper first and hold it against a label sheet to check the alignment.
        </p>
      )}
    </div>
  )
}

function labelNumbers(numbers: number[]): string {
  return `label${numbers.length === 1 ? '' : 's'} ${numbers.slice(0, 10).join(', ')}${numbers.length > 10 ? '…' : ''}`
}

export function jobSummary(job: Job): string {
  if (job.error) {
    return job.error
  }
  const labels = `${job.labelCount.toLocaleString('en-US')} ${job.labelCount === 1 ? 'label' : 'labels'}`

  return job.spec.thermal ? labels : `${labels} · ${job.pageCount} ${job.pageCount === 1 ? 'page' : 'pages'}`
}
