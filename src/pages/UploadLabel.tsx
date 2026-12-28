import { ChevronLeft, ChevronRight, Download, FileText, Upload } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { CalibrationPanel, useCalibration } from '../components/Calibration'
import { NumberField } from '../components/NumberField'
import { PX, useWidth } from '../components/Preview'
import { BackLink, SaveLabelForm, useLabelSaving, useRestored } from '../components/SaveLabel'
import { DensitySelect, LetterProof, SizeFields, ZplHelp } from '../components/Thermal'
import { Notice, button, card, field, primaryButton, smallButton } from '../components/ui'
import type { SavedLabel } from '../lib/api'
import { downloadPdf, downloadZpl, fileBase, openPdf } from '../lib/browser'
import { clamp } from '../lib/design'
import { useMe } from '../lib/me'
import { renderPdf } from '../lib/renderPdf'
import { canvasPng, drawRaster } from '../lib/renderZpl'
import { MAX_SAVED_ZPL, type ZplUpload, decodeZpl, encodeZpl, isUpload } from '../lib/upload'
import type { LabelPage, SettingsGroup, ZplFile } from '../lib/zplFile'

const MAX_FILE_BYTES = 5_000_000

interface Start {
  fromShippo?: boolean
  name: string
  design: ZplUpload
  /** The file does not say how big its label is, so 4" × 6" is a guess. */
  sizeUnknown?: boolean
}

/** Read a chosen file, or say why it cannot be used. */
export async function openFile(file: File): Promise<Start> {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error('This file is over 5 MB, which is more than this page can open.')
  }
  const { zpl, bytes } = decodeZpl(new Uint8Array(await file.arrayBuffer()))
  const { MAX_FILE_LABELS, guessDensity, readZplFile, sizeOf } = await import('../lib/zplFile')
  const read = readZplFile(zpl)
  if (!read) {
    throw new Error('No ZPL label was found in this file. A ZPL label starts with ^XA and ends with ^XZ.')
  }
  if (read.labels.length > MAX_FILE_LABELS) {
    throw new Error(`This file has ${read.labels.length.toLocaleString('en-US')} labels. This page can open up to ${MAX_FILE_LABELS}.`)
  }
  const density = guessDensity(read)
  const size = sizeOf(read, density)

  return {
    name: file.name.replace(/\.[^.]*$/, '').slice(0, 120),
    design: { v: 1, kind: 'zpl', zpl, bytes, density, ...size ?? { width: 4, height: 6 }, leaveOut: false },
    sizeUnknown: size === null,
  }
}

/** Open a ZPL file made elsewhere: see it, print it, and save it to the account. */
export function UploadLabel() {
  const { me } = useMe()
  const restored = useRestored()
  const [opened, setOpened] = useState<{ start: Start, count: number } | null>(() => (
    restored && isUpload(restored.design) ? { start: { name: restored.name, design: restored.design }, count: 0 } : null
  ))
  const [problem, setProblem] = useState<string | null>(null)

  async function open(file: File | undefined) {
    if (!file) {
      return
    }
    setProblem(null)
    try {
      const start = await openFile(file)
      setOpened((before) => ({ start, count: (before?.count ?? 0) + 1 }))
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : 'This file could not be read.')
    }
  }

  const picker = (
    <div
      className="flex flex-col items-start gap-2 rounded-lg border-2 border-dashed border-slate-300 p-4 dark:border-slate-700"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault()
        void open(event.dataTransfer.files[0])
      }}
    >
      <label className={`${opened ? button : primaryButton} cursor-pointer focus-within:ring-2 focus-within:ring-blue-500`}>
        <Upload className="size-4" aria-hidden />{opened ? 'Choose another file' : 'Choose a ZPL file'}
        <input
          type="file"
          accept=".zpl,.zpl2,.txt,.prn,.lbl,.raw,text/plain"
          className="sr-only"
          onChange={(event) => {
            void open(event.target.files?.[0])
            // So that choosing the same file again, after changing it, opens it again.
            event.target.value = ''
          }}
        />
      </label>
      {!opened && <p className="text-sm text-slate-600 dark:text-slate-400">Or drop it here. The file is read in your browser and is not sent anywhere unless you save it.</p>}
      {problem && <Notice tone="error">{problem}</Notice>}
    </div>
  )

  return opened
    ? <UploadedLabel key={opened.count} start={opened.start} picker={picker} />
    : (
      <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-6 sm:px-6">
        {me?.user && <BackLink />}
        <h1 className="text-xl font-semibold">Upload a ZPL label</h1>
        {picker}
      </main>
    )
}

const CHANGES: Record<SettingsGroup, string> = {
  speed: 'print speed or darkness',
  media: 'the label type, sensors or how labels feed',
  files: 'files stored in the printer, which it deletes',
  network: 'network or wireless settings',
  settings: 'its saved settings, or restarts it',
}

export function UploadedLabel({ label, start, picker }: { label?: SavedLabel, start: Start, picker?: React.ReactNode }) {
  const { me } = useMe()
  const [draft, setDraft] = useState<string | null>(null)
  const [editProblem, setEditProblem] = useState('')
  const [design, setDesign] = useState(start.design)
  const saving = useLabelSaving({
    label, design, initial: label ? start.design : null, startName: start.name,
    keep: label !== undefined || start.fromShippo,
    pendingEdit: draft !== null && draft !== design.zpl,
  })
  const { busy, run, name } = saving
  const [module, setModule] = useState<typeof import('../lib/zplFile') | null>(null)
  const [failed, setFailed] = useState(false)
  const [copies, setCopies] = useState(1)
  const [progress, setProgress] = useState<string | null>(null)
  const { zpl, bytes, density, width, height, leaveOut } = design
  const calibration = useCalibration({ width, height, density })
  useEffect(() => {
    import('../lib/zplFile').then(setModule).catch(() => setFailed(true))
  }, [])

  const file = useMemo(() => module?.readZplFile(zpl) ?? null, [module, zpl])
  const pages = useMemo(() => module && file ? new module.ZplPages(file, density, { width, height }) : null, [module, file, density, width, height])
  const change = (patch: Partial<ZplUpload>) => setDesign((present) => ({ ...present, ...patch }))
  const filename = fileBase(name || 'label')

  function changeDensity(next: ZplUpload['density']) {
    // The size follows, unless it was set by hand: the same dots are a smaller label at a higher resolution.
    const given = module && file ? module.sizeOf(file, density) : null
    const size = given && given.width === width && given.height === height ? module!.sizeOf(file!, next) : null
    change({ density: next, ...size })
  }

  function applyDraft() {
    if (!module || draft === null) return
    try {
      const parsed = module.readZplFile(draft)
      if (!parsed || parsed.unfinished || parsed.labels.length > module.MAX_FILE_LABELS) {
        setEditProblem('Enter complete, printable ZPL with up to 200 labels.')
        return
      }
      change({ zpl: draft, leaveOut: true })
      setDraft(null)
    } catch {
      setEditProblem('The updated ZPL could not be read.')
    }
  }

  async function makePdf(letterProof = false) {
    const canvas = document.createElement('canvas')
    const pngs: Uint8Array[] = []
    try {
      for (let index = 0; index < file!.labels.length; index += 1) {
        setProgress(`Drawing label ${index + 1} of ${file!.labels.length}…`)
        drawRaster(canvas, (await pages!.page(index)).raster)
        pngs.push(await canvasPng(canvas))
      }

      return (await renderPdf({ type: 'image', letterProof, offset: calibration.offset, pngs, width, height })).bytes
    } finally {
      setProgress(null)
    }
  }

  return (
    <main className="mx-auto grid max-w-7xl grid-cols-[minmax(0,1fr)] gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-4">
        {me?.user && <BackLink />}
        <h1 className="text-xl font-semibold">{start.fromShippo ? 'Shippo label' : label ? 'ZPL label' : 'Upload a ZPL label'}</h1>
        {picker}
        {start.fromShippo && <Notice tone="info">Save a private copy to keep it here. Changes stay in this account. For address, routing or postage changes, replace the label in Shippo.</Notice>}
        {me?.user && !bytes && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(zpl) && zpl.length <= MAX_SAVED_ZPL && (
          draft === null
            ? <button className={button + ' self-start'} disabled={!module || busy} onClick={() => { setDraft(zpl); setEditProblem('') }}>Edit ZPL</button>
            : <div className={card}>
              <label className="text-sm font-medium">ZPL source
                <textarea className={field + ' font-mono'} spellCheck={false} rows={8} maxLength={MAX_SAVED_ZPL}
                  value={draft} onChange={(event) => { setDraft(event.target.value); setEditProblem('') }} />
              </label>
              <p className="my-2 text-xs">Apply changes to update the preview and print controls. Keep carrier barcodes, addresses and postage intact.</p>
              {editProblem && <Notice tone="error">{editProblem}</Notice>}
              <div className="mt-2 flex flex-wrap gap-2">
                <button className={primaryButton} disabled={draft === zpl} onClick={applyDraft}>Apply changes</button>
                <button className={button} onClick={() => setDraft(null)}>Cancel</button>
              </div>
            </div>
        )}
        <SaveLabelForm
          saving={saving}
          returnTo="/labels/upload"
          blocked={draft !== null ? 'Apply or cancel the ZPL edit first.' : zpl.length > MAX_SAVED_ZPL ? 'This file is too large to save (over 500 KB), but you can still print it.' : null}
        />

        <section aria-labelledby="size-heading" className={card}>
          <h2 id="size-heading" className="text-sm font-semibold">Label</h2>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <DensitySelect label="Made for a printer with" className="col-span-2 text-sm" value={density} onChange={changeDensity} />
            <SizeFields width={width} height={height} onChange={change} />
          </div>
          <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">
            {start.sizeUnknown && 'This file does not say how big its label is, so check the size. '}
            {picker && 'ZPL files do not say their resolution, so this one is a guess from the label’s width. '}
            The label prints at the right size only on a printer with the same resolution.
          </p>
        </section>

        {file && file.changes.size > 0 && (
          <section aria-labelledby="changes-heading" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
            <h2 id="changes-heading" className="font-semibold">This file also changes your printer</h2>
            <p className="mt-1">These changes can stay after the label has printed:</p>
            <ul className="mt-1 list-disc pl-5">
              {[...file.changes].map(([group, commands]) => <li key={group}>{CHANGES[group]} <code>({commands.join(', ')})</code></li>)}
            </ul>
            <label className="mt-2 flex items-center gap-2">
              <input type="checkbox" className="size-4" checked={leaveOut} onChange={(event) => change({ leaveOut: event.target.checked })} />
              Leave these commands out when printing
            </label>
          </section>
        )}
        {file?.changesSyntax && <Notice>This file changes which characters the printer reads as commands. Other labels may not print until the printer is restarted.</Notice>}
        {file?.unfinished && <Notice>The last label in this file has no end (^XZ), so the file may be cut short. The printer will wait for the rest.</Notice>}
        {file?.rfid && <Notice tone="info">This file writes to RFID tags, which the preview does not show.</Notice>}

        <section aria-label="Print" className="flex flex-col gap-2">
          <div className="flex flex-wrap items-end gap-2">
            <label className="w-24 text-sm">
              Copies
              <NumberField inputMode="numeric" min={1} max={999} value={copies} onChange={(value) => setCopies(clamp(Math.trunc(value), 1, 999))} />
            </label>
            <button
              type="button"
              className={primaryButton}
              disabled={!file}
              onClick={() => downloadZpl(encodeZpl(module!.printableZpl(file!, { copies, leaveOut }), bytes), `${filename}.zpl`)}
            >
              <Download className="size-4" aria-hidden />Download ZPL
            </button>
            <button type="button" className={button} disabled={!pages || busy} onClick={() => void run(() => openPdf(makePdf, `${filename}.pdf`), 'Could not make the PDF.')}>
              <FileText className="size-4" aria-hidden />Open PDF
            </button>
            <button type="button" className={button} disabled={!pages || busy} onClick={() => void run(() => downloadPdf(makePdf, `${filename}.pdf`), 'Could not make the PDF.')}>
              <Download className="size-4" aria-hidden />Download PDF
            </button>
          </div>
          {progress && <p role="status" className="text-sm">{progress}</p>}
          <p className="text-xs text-slate-600 dark:text-slate-400">
            {file && file.labels.length > 1 && `Prints all ${file.labels.length} labels. `}The PDF is a picture of the preview, with each label once.
          </p>
          <LetterProof width={width} height={height} disabled={!pages || busy}
            onClick={() => void run(() => downloadPdf(() => makePdf(true), `${filename}-letter-proof.pdf`), 'Could not make the PDF.')} />
          <CalibrationPanel calibration={calibration} uploaded />
          <ZplHelp filename={`${filename}.zpl`} />
        </section>
      </div>

      <section aria-label="Preview" className="order-first lg:sticky lg:top-6 lg:order-none lg:self-start">
        {failed || (module && !file)
          ? <Notice tone="error">The preview could not be loaded. Reload the page to try again.</Notice>
          : <Pager key={file?.labels.length} file={file} pages={pages} width={width} height={height} />}
      </section>
    </main>
  )
}

function Pager({ file, pages, width, height }: { file: ZplFile | null, pages: { page: (index: number) => Promise<LabelPage> } | null, width: number, height: number }) {
  const [ref, available] = useWidth<HTMLDivElement>()
  const canvas = useRef<HTMLCanvasElement>(null)
  const [index, setIndex] = useState(0)
  const [shown, setShown] = useState<{ pages: unknown, index: number, notes: string[], problem: string | null } | null>(null)
  const count = file?.labels.length ?? 1
  const scale = Math.min(PX * 1.5, 640 / height, (available || 400) / width)
  const current = shown?.pages === pages && shown?.index === index ? shown : null

  useEffect(() => {
    let wanted = true
    pages?.page(index).then(({ raster, notes }) => {
      if (wanted && canvas.current) {
        drawRaster(canvas.current, raster)
        setShown({ pages, index, notes, problem: null })
      }
    }).catch((cause: unknown) => {
      if (wanted) {
        setShown({ pages, index, notes: [], problem: cause instanceof Error ? cause.message : '' })
      }
    })

    return () => {
      wanted = false
    }
  }, [pages, index])

  return (
    <div ref={ref} className="flex w-full flex-col gap-2 p-px">
      <div className="relative mx-auto overflow-hidden rounded-md bg-white shadow-md ring-1 ring-slate-300 dark:ring-slate-700" style={{ width: width * scale, height: height * scale }}>
        <canvas ref={canvas} role="img" aria-label={`Preview of label ${index + 1}`} aria-busy={!current} className={`absolute inset-0 size-full ${current?.problem === null ? '' : 'opacity-30'}`} />
      </div>
      {count > 1 && (
        <div className="flex items-center justify-center gap-2 text-sm">
          <button type="button" className={smallButton} disabled={index === 0} onClick={() => setIndex(index - 1)}><ChevronLeft className="size-4" aria-hidden />Previous</button>
          <span role="status">Label {index + 1} of {count}</span>
          <button type="button" className={smallButton} disabled={index === count - 1} onClick={() => setIndex(index + 1)}>Next<ChevronRight className="size-4" aria-hidden /></button>
        </div>
      )}
      {current?.problem && <Notice tone="error">This label could not be drawn. {current.problem}</Notice>}
      {current && current.notes.length > 0 && (
        <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          <p>The print may differ from this preview:</p>
          <ul className="list-disc pl-5">{current.notes.map((note) => <li key={note}>{note}</li>)}</ul>
        </div>
      )}
      <p className="text-center text-xs text-slate-500 dark:text-slate-400">Your printer’s own fonts may look slightly different.</p>
    </div>
  )
}
