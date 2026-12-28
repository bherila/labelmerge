import { AlignCenterHorizontal, Barcode, Copy, Download, FileText, QrCode, Redo2, Square, Trash2, Type, Undo2 } from 'lucide-react'
import { useDeferredValue, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'

import { ReturnSheets } from '../components/ReturnSheets'
import { SheetDiagram } from '../components/SheetPicker'
import { MAX_SHEETS, type ReturnSheet, parseSheet, returnSpec, sheetKey, validSheetCount, validSkip } from '../lib/returnSheet'
import { labelsPerPage } from '../lib/sheets'
import { ElementFields } from '../components/ElementFields'
import { LabelCanvas, elementName } from '../components/LabelCanvas'
import { CalibrationPanel, useCalibration } from '../components/Calibration'
import { NumberField } from '../components/NumberField'
import { ListsPageSkeleton } from '../components/Skeleton'
import { BackLink, SaveLabelForm, useLabelSaving, useRestored } from '../components/SaveLabel'
import { DensityField, LetterProof, SizeFields, ZplHelp } from '../components/Thermal'
import { Notice, button, card, dangerButton, field, primaryButton, smallButton } from '../components/ui'
import { ApiError, type SavedLabel, api } from '../lib/api'
import { downloadPdf, downloadZpl, fileBase, measureInBrowser, openPdf } from '../lib/browser'
import { type Design, type DesignElement, MAX_ELEMENTS, MAX_LABEL_HEIGHT, MAX_TEXT, addressDesign, blankDesign, clamp, designSize, newElement, onSheet, round, storageBoxDesign } from '../lib/design'
import { newEntryId } from '../lib/entries'
import { type History, type HistoryEvent, historyReducer, newHistory } from '../lib/history'
import { useMe } from '../lib/me'
import { useDensity } from '../lib/printer'
import { renderPdf } from '../lib/renderPdf'
import { zplPng } from '../lib/renderZpl'
import { isUpload } from '../lib/upload'
import { designZpl } from '../lib/zpl'
import { UploadedLabel } from './UploadLabel'

/** Draw one label and print it; signed in, save it to come back to. */
export function LabelEditor() {
  const { id } = useParams()

  return id === undefined ? <NewLabel /> : <SavedLabelEditor key={id} id={id} />
}

function NewLabel() {
  const restored = useRestored()

  return <Editor restored={restored && !isUpload(restored.design) ? { name: restored.name, design: restored.design } : null} />
}

function SavedLabelEditor({ id }: { id: string }) {
  const [label, setLabel] = useState<SavedLabel | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    api.label(id).then(setLabel).catch((cause: unknown) => setProblem(cause instanceof ApiError && cause.status === 404 ? 'This label does not exist, or it belongs to another account.' : 'Could not load the label.'))
  }, [id])

  if (problem) {
    return <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-6 sm:px-6"><Notice tone="error">{problem}</Notice><BackLink /></main>
  }

  if (!label) {
    return <ListsPageSkeleton title="Single labels" />
  }

  return isUpload(label.design) ? <UploadedLabel label={label} start={{ name: label.name, design: label.design }} /> : <Editor label={label} drawn={label.design} />
}

const ADD: { type: DesignElement['type'], label: string, icon: typeof Type }[] = [
  { type: 'text', label: 'Text', icon: Type },
  { type: 'barcode', label: 'Barcode', icon: Barcode },
  { type: 'qr', label: 'QR code', icon: QrCode },
  { type: 'box', label: 'Box or line', icon: Square },
]

function Editor({ label, drawn: savedDesign, restored = null }: { label?: SavedLabel, drawn?: Design, restored?: { name: string, design: Design } | null }) {
  const { me } = useMe()
  const [printerDensity] = useDensity()
  const [params] = useSearchParams()
  const [initial] = useState<Design>(() => savedDesign ?? (params.get('mode') === 'return'
    ? onSheet(blankDesign(), parseSheet(params.get('sheet')) ?? '5167') : blankDesign()))
  const [history, dispatch] = useReducer(historyReducer as (state: History<Design>, event: HistoryEvent<Design>) => History<Design>, restored?.design ?? initial, newHistory)
  const design = history.present
  const sheet = design.returnSheet
  const density = sheet ? 12 : printerDensity
  const calibration = useCalibration(sheet ? { sheet: sheetKey(sheet) } : { width: design.width, height: design.height, density })
  const saving = useLabelSaving({ label, design, initial, startName: label?.name ?? restored?.name ?? '' })
  const { name, busy, run } = saving
  const [selectedId, setSelected] = useState<string | null>(() => sheet ? design.elements[0]?.id ?? null : null)
  const [sheets, setSheets] = useState('1')
  const count = Number(sheets)
  // Belongs to one sheet in hand. Choosing stock clears it, and undoing to other stock ignores it.
  const [skipped, setSkipped] = useState({ stock: '', text: '0' })
  const stock = sheet ? sheetKey(sheet) : ''
  const spec = sheet && returnSpec(sheet)
  const perSheet = spec ? labelsPerPage(spec) : 0
  const skipText = skipped.stock === stock ? skipped.text : '0'
  const skip = skipText === '' ? NaN : Number(skipText)
  const skipOk = !spec || validSkip(skip, spec)
  const [copies, setCopies] = useState(1)
  const textRef = useRef<HTMLTextAreaElement>(null)
  const focusText = useRef(false)

  const drawn = useDeferredValue(design)
  const preview = useMemo(() => designZpl(drawn, density, measureInBrowser), [drawn, density])
  const { bounds, problems } = useMemo(() => designZpl(design, density, measureInBrowser), [design, density])
  const selected = design.elements.find((element) => element.id === selectedId) ?? null
  const address = sheet ? design.elements.find((element) => element.type === 'text') : undefined
  const size = designSize(design)
  const filename = fileBase(name || 'label')

  const change = (update: (design: Design) => Design, group?: string) => dispatch({ type: 'change', change: update, group })
  const chooseSheet = (stock: ReturnSheet) => {
    const next = onSheet(design, stock)
    change(() => next)
    setSelected(next.elements[0]?.id ?? null)
    setSkipped({ stock: '', text: '0' })
  }
  const settle = () => dispatch({ type: 'settle' })
  const setDesign = (patch: Partial<Design>, group?: string) => change((present) => ({ ...present, ...patch }), group)
  const changeElement = (id: string, patch: Partial<DesignElement>, group: string) => change((present) => ({
    ...present,
    elements: present.elements.map((element) => element.id === id ? { ...element, ...patch } as DesignElement : element),
  }), `${group}-${id}`)
  const remove = (id: string) => {
    change((present) => ({ ...present, elements: present.elements.filter((element) => element.id !== id) }))
    setSelected(null)
  }
  const add = (element: DesignElement) => {
    change((present) => ({ ...present, elements: [...present.elements, element] }))
    setSelected(element.id)
    focusText.current = element.type !== 'box'
  }

  // A new element's sample text is there to be typed over.
  useEffect(() => {
    if (focusText.current && textRef.current) {
      focusText.current = false
      textRef.current.focus()
      textRef.current.select()
    }
  }, [selectedId])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLElement && event.target.closest('input, textarea, select') !== null
      if (typing || event.altKey || !(event.metaKey || event.ctrlKey)) {
        return
      }
      const pressed = event.key.toLowerCase()
      if (pressed === 'z' || pressed === 'y') {
        event.preventDefault()
        dispatch({ type: pressed === 'y' || event.shiftKey ? 'redo' : 'undo' })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const makePdf = async (letterProof = false) => {
    const png = await zplPng(designZpl(design, density, measureInBrowser).zpl, density)

    if (sheet) return (await renderPdf({ type: 'repeat', sheet, count, skip, png, offset: calibration.offset })).bytes
    return (await renderPdf({ type: 'image', letterProof, offset: calibration.offset, pngs: [png], width: design.width, height: design.height })).bytes
  }

  const empty = design.elements.length === 0
  const disabled = busy || empty || Boolean(sheet && (!validSheetCount(count) || !skipOk || design.elements.every((e) => e.type !== 'box' && !e.text.trim()) || problems.length > 0))

  return (
    <main className="mx-auto grid max-w-7xl grid-cols-[minmax(0,1fr)] gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-4">
        {me?.user && <BackLink />}
        <h1 className="text-xl font-semibold">{sheet ? 'Return address label' : label ? 'Edit label' : 'New label'}</h1>

        {sheet && <p className="text-sm">Design one label to fill every space on the sheet. Type your address below, one line at a time. Text shrinks to fit.</p>}
        {!label && !sheet && <p className="text-sm">Already have a label file? <Link to="/labels/upload" className="text-blue-700 underline dark:text-blue-400">Upload ZPL</Link> to see, print and save it.</p>}
        {address && (
          <label className="text-sm font-medium">Return address
            <textarea ref={selectedId === address.id ? textRef : undefined} className={field} rows={3} maxLength={MAX_TEXT}
              placeholder={'Name\nStreet address\nCity, state and ZIP'} value={address.text} onFocus={() => setSelected(address.id)}
              onChange={(event) => changeElement(address.id, { text: event.target.value }, 'text')} onBlur={settle} />
          </label>
        )}
        {!sheet && <SaveLabelForm saving={saving} returnTo="/labels/new" />}

        <section aria-labelledby="size-heading" className={card}>
          <h2 id="size-heading" className="text-sm font-semibold">Label</h2>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className={sheet ? button : primaryButton} aria-pressed={!sheet} onClick={() => sheet && setDesign({ returnSheet: undefined })}>Single label</button>
            <button type="button" className={sheet ? primaryButton : button} aria-pressed={!!sheet} onClick={() => !sheet && chooseSheet('5167')}>Return address label</button>
          </div>
          {sheet ? <ReturnSheets sheet={sheet} onChange={chooseSheet} /> : (
            <div className="mt-3 grid grid-cols-2 gap-3">
              <SizeFields width={design.width} height={design.height} onChange={setDesign} />
              <DensityField />
              <label className="col-span-2 flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-4" checked={design.landscape} onChange={(event) => setDesign({ landscape: event.target.checked })} />
                Sideways (landscape)
              </label>
            </div>
          )}
        </section>

        <section aria-labelledby="elements-heading" className={card}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="elements-heading" className="text-sm font-semibold">On the label</h2>
            <div className="flex gap-1">
              <button type="button" className={smallButton} disabled={history.past.length === 0} onClick={() => dispatch({ type: 'undo' })}><Undo2 className="size-3.5" aria-hidden />Undo</button>
              <button type="button" className={smallButton} disabled={history.future.length === 0} onClick={() => dispatch({ type: 'redo' })}><Redo2 className="size-3.5" aria-hidden />Redo</button>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Add to the label">
            {ADD.map(({ type, label: text, icon: Icon }) => (
              <button key={type} type="button" className={button} disabled={design.elements.length >= MAX_ELEMENTS} onClick={() => add(newElement(type, design))}>
                <Icon className="size-4" aria-hidden />{text}
              </button>
            ))}
          </div>
          {empty
            ? (
              <p className="mt-3 text-sm text-slate-600 dark:text-slate-400">
                Add something above, or start from{' '}
                <button type="button" className="text-blue-700 underline dark:text-blue-400" onClick={() => change(storageBoxDesign)}>a storage box label</button> or{' '}
                <button type="button" className="text-blue-700 underline dark:text-blue-400" onClick={() => change(addressDesign)}>an address label</button>.
              </p>
            )
            : (
              <ul className="mt-3 flex flex-col">
                {design.elements.map((element) => (
                  <li key={element.id}>
                    <button
                      type="button"
                      aria-pressed={selectedId === element.id}
                      className={`w-full truncate rounded px-2 py-1 text-left text-sm ${selectedId === element.id ? 'bg-blue-100 dark:bg-blue-950' : 'hover:bg-slate-100 dark:hover:bg-slate-800'}`}
                      onClick={() => setSelected(element.id)}
                    >
                      {elementName(element)}
                    </button>
                    {problems.filter((item) => item.id === element.id).map((item) => (
                      <p key={item.message} role="alert" className="px-2 pb-1 text-xs text-amber-800 dark:text-amber-300">{item.message}</p>
                    ))}
                  </li>
                ))}
              </ul>
            )}
          {selected && (
            <div className="mt-3 border-t border-slate-200 pt-1 dark:border-slate-800">
              <ElementFields hideText={address?.id === selected.id} key={selected.id} element={selected} textRef={textRef} onChange={(patch, group) => changeElement(selected.id, patch, group)} onSettle={settle} />
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className={button} onClick={() => changeElement(selected.id, { x: round(Math.max(0, (size.width - (bounds.get(selected.id)?.w ?? selected.w)) / 2)) }, 'center')}>
                  <AlignCenterHorizontal className="size-4" aria-hidden />Center on label
                </button>
                <button type="button" className={button} disabled={design.elements.length >= MAX_ELEMENTS} onClick={() => add({ ...selected, id: newEntryId(), x: round(Math.min(selected.x + 0.1, MAX_LABEL_HEIGHT)), y: round(Math.min(selected.y + 0.1, MAX_LABEL_HEIGHT)) })}>
                  <Copy className="size-4" aria-hidden />Duplicate
                </button>
                <button type="button" className={dangerButton} onClick={() => remove(selected.id)}><Trash2 className="size-4" aria-hidden />Remove</button>
              </div>
            </div>
          )}
        </section>

        <section aria-label="Print" className="flex flex-col gap-2">
          <div className="flex flex-wrap items-end gap-2">
            {spec ? (
              <div className="flex w-full flex-wrap items-end gap-3 text-sm">
                <label className="w-32">Sheets
                  <input type="number" min={1} max={MAX_SHEETS} step={1} value={sheets} onChange={(event) => setSheets(event.target.value)} className={field} />
                </label>
                {perSheet > 1 && <>
                  <label className="w-52">Skip labels on the first sheet
                    <input type="number" min={0} max={perSheet - 1} step={1} value={skipText} aria-describedby="skip-hint" onChange={(event) => setSkipped({ stock, text: event.target.value })} className={field} />
                  </label>
                  <div className="flex w-full items-center gap-3">
                    <SheetDiagram spec={spec} used={skipOk ? skip : 0} size="h-44 w-34" />
                    <p id="skip-hint" className="text-xs text-slate-600 dark:text-slate-400">For a sheet that is partly used. Count the used labels left to right, from the top. They are gray in this diagram of the first sheet.</p>
                  </div>
                </>}
                <p aria-live="polite" className="w-full">{!validSheetCount(count)
                  ? `Sheets: enter a whole number from 1 to ${MAX_SHEETS}.`
                  : !skipOk ? `Skip labels: enter a whole number from 0 to ${perSheet - 1}.`
                    : `${count} × ${perSheet}${skip ? ` − ${skip} used` : ''} = ${count * perSheet - skip} labels`}</p>
              </div>
            ) : <>
              <label className="w-24 text-sm">
                Copies
                <NumberField inputMode="numeric" min={1} max={999} value={copies} onChange={(value) => setCopies(clamp(Math.trunc(value), 1, 999))} />
              </label>
              <button type="button" className={primaryButton} disabled={empty || busy} onClick={() => void run(async () => {
                downloadZpl(designZpl(design, density, measureInBrowser, copies, calibration.offset).zpl, `${filename}.zpl`)
              }, 'Could not make the ZPL.')}>
                <Download className="size-4" aria-hidden />Download ZPL
              </button>
            </>}
            <button type="button" className={sheet ? primaryButton : button} disabled={disabled} onClick={() => void run(() => openPdf(makePdf, `${filename}.pdf`), 'Could not make the PDF.')}>
              <FileText className="size-4" aria-hidden />Open PDF
            </button>
            <button type="button" className={button} disabled={disabled} onClick={() => void run(() => downloadPdf(makePdf, `${filename}.pdf`), 'Could not make the PDF.')}>
              <Download className="size-4" aria-hidden />Download PDF
            </button>
          </div>
          {sheet ? <div className="space-y-2 text-sm">
            <button type="button" className={button} disabled={busy} onClick={() => void run(() => openPdf(async () =>
              (await renderPdf({ type: 'calibration', sheet, offset: calibration.offset })).bytes, 'calibration.pdf'), 'Could not make the calibration sheet.')}>Calibration sheet</button>
            <p>Print at 100% (Actual size). Check alignment on plain paper first.</p>
            {problems.length > 0 && <p role="alert">Resolve the warnings on the label before printing.</p>}
          </div> : <LetterProof width={design.width} height={design.height} disabled={empty || busy}
            onClick={() => void run(() => downloadPdf(() => makePdf(true), `${filename}-letter-proof.pdf`), 'Could not make the PDF.')} />}
          <CalibrationPanel calibration={calibration} />
          {!sheet && <ZplHelp filename={`${filename}.zpl`} />}
        </section>
        {sheet && <SaveLabelForm saving={saving} returnTo="/labels/new" />}
      </div>

      <section aria-label="Label" className="order-first lg:sticky lg:top-6 lg:order-none lg:self-start">
        <LabelCanvas
          design={design}
          zpl={preview.zpl}
          bounds={bounds}
          density={density}
          selected={selectedId}
          onSelect={setSelected}
          onChange={changeElement}
          onSettle={settle}
          onRemove={remove}
          onEdit={() => textRef.current?.focus()}
        />
        <p className="mt-2 text-center text-xs text-slate-500 dark:text-slate-400">
          Drag to move, pull the corner to resize, or use the arrow keys.{!sheet && ' The printer’s own font may look slightly different.'}
        </p>
      </section>
    </main>
  )
}
