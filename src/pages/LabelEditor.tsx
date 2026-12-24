import { AlignCenterHorizontal, ArrowLeft, Barcode, Copy, Download, FileText, QrCode, Redo2, Save, Square, Trash2, Type, Undo2 } from 'lucide-react'
import { useDeferredValue, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { Link, useBlocker, useNavigate, useParams } from 'react-router'

import { ElementFields } from '../components/ElementFields'
import { LabelCanvas, elementName } from '../components/LabelCanvas'
import { NumberField } from '../components/LayoutFields'
import { ListsPageSkeleton } from '../components/Skeleton'
import { DensityField, ZplHelp } from '../components/Thermal'
import { Notice, button, card, dangerButton, field, primaryButton, smallButton } from '../components/ui'
import { ApiError, type SavedLabel, api } from '../lib/api'
import { downloadPdf, downloadZpl, fileBase, measureInBrowser, openPdf } from '../lib/browser'
import {
  type Design, type DesignElement, MAX_ELEMENTS, MAX_LABEL_HEIGHT, MAX_LABEL_WIDTH, MIN_LABEL_INCHES, addressDesign, blankDesign, clamp,
  designSize, newElement, parseDesign, round, storageBoxDesign,
} from '../lib/design'
import { MAX_NAME_LENGTH, newEntryId } from '../lib/entries'
import { type History, type HistoryEvent, historyReducer, newHistory } from '../lib/history'
import { signInHref, useMe } from '../lib/me'
import { useDensity } from '../lib/printer'
import { renderPdf } from '../lib/renderPdf'
import { zplPng } from '../lib/renderZpl'
import { SHEETS, describeSheet } from '../lib/sheets'
import { designZpl } from '../lib/zpl'

/** Holds an unsaved label across the trip to sign in, in this tab only. */
const SIGN_IN_KEY = 'labelmerge.label.signin'

function fromSignIn(): { name: string, design: Design } | null {
  try {
    const stored = JSON.parse(sessionStorage.getItem(SIGN_IN_KEY) ?? 'null') as { name?: unknown, design?: unknown } | null
    const design = parseDesign(stored?.design)

    return design && { name: typeof stored?.name === 'string' ? stored.name : '', design }
  } catch {
    return null
  }
}

/** Draw one label and print it; signed in, save it to come back to. */
export function LabelEditor() {
  const { id } = useParams()

  return id === undefined ? <NewLabel /> : <SavedLabelEditor key={id} id={id} />
}

function NewLabel() {
  const [restored] = useState(fromSignIn)
  useEffect(() => {
    try {
      sessionStorage.removeItem(SIGN_IN_KEY)
    } catch {
      // Storage is off, so there was nothing to restore either.
    }
  }, [])

  return <Editor restored={restored} />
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

  return label ? <Editor label={label} /> : <ListsPageSkeleton title="Single labels" />
}

function BackLink() {
  return (
    <Link to="/labels" className="inline-flex items-center gap-1 self-start text-sm text-blue-700 hover:underline dark:text-blue-400">
      <ArrowLeft className="size-4" aria-hidden />All labels
    </Link>
  )
}

const ADD: { type: DesignElement['type'], label: string, icon: typeof Type }[] = [
  { type: 'text', label: 'Text', icon: Type },
  { type: 'barcode', label: 'Barcode', icon: Barcode },
  { type: 'qr', label: 'QR code', icon: QrCode },
  { type: 'box', label: 'Box or line', icon: Square },
]

function Editor({ label, restored = null }: { label?: SavedLabel, restored?: { name: string, design: Design } | null }) {
  const { me } = useMe()
  const navigate = useNavigate()
  const [density] = useDensity()
  const [initial] = useState<Design>(() => label?.design ?? blankDesign())
  const [history, dispatch] = useReducer(historyReducer as (state: History<Design>, event: HistoryEvent<Design>) => History<Design>, restored?.design ?? initial, newHistory)
  const design = history.present
  const [name, setName] = useState(label?.name ?? restored?.name ?? '')
  const [saved, setSaved] = useState({ name: label?.name ?? '', design: initial, version: label?.version ?? 0 })
  const [selectedId, setSelected] = useState<string | null>(null)
  const [copies, setCopies] = useState(1)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const textRef = useRef<HTMLTextAreaElement>(null)
  const focusText = useRef(false)
  const leaving = useRef(false)

  const drawn = useDeferredValue(design)
  const preview = useMemo(() => designZpl(drawn, density, measureInBrowser), [drawn, density])
  const { bounds, problems } = useMemo(() => designZpl(design, density, measureInBrowser), [design, density])
  const selected = design.elements.find((element) => element.id === selectedId) ?? null
  const size = designSize(design)
  const filename = fileBase(name || 'label')
  const dirty = design !== saved.design || name !== saved.name

  const change = (update: (design: Design) => Design, group?: string) => dispatch({ type: 'change', change: update, group })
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

  useEffect(() => {
    if (!dirty) {
      return
    }
    const warn = (event: BeforeUnloadEvent) => {
      if (!leaving.current) {
        event.preventDefault()
      }
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && !leaving.current && currentLocation.pathname !== nextLocation.pathname)
  useEffect(() => {
    if (blocker.state === 'blocked') {
      if (window.confirm('This label has changes that are not saved. Leave and lose them?')) {
        blocker.proceed()
      } else {
        blocker.reset()
      }
    }
  }, [blocker])

  async function run(action: () => Promise<void>, failed: string) {
    setBusy(true)
    setProblem(null)
    try {
      await action()
    } catch (cause) {
      setConflict(cause instanceof ApiError && cause.code === 'conflict')
      setProblem(cause instanceof ApiError ? cause.message : cause instanceof Error ? `${failed} ${cause.message}` : failed)
    } finally {
      setBusy(false)
    }
  }

  const save = (asNew: boolean) => run(async () => {
    if (label && !asNew) {
      const result = await api.saveLabel(label.id, { name, design, version: saved.version })
      setName(result.name)
      setSaved({ name: result.name, design, version: result.version })
      setConflict(false)
      return
    }
    const created = await api.createLabel({ name, design })
    leaving.current = true
    await navigate(`/labels/${created.id}`, { replace: !asNew })
  }, 'Could not save the label.')

  const makePdf = async () => {
    const png = await zplPng(designZpl(design, density, measureInBrowser).zpl, density)

    return (await renderPdf({ type: 'image', png, width: design.width, height: design.height })).bytes
  }

  function signIn() {
    try {
      sessionStorage.setItem(SIGN_IN_KEY, JSON.stringify({ name, design }))
      leaving.current = true
    } catch {
      // The browser asks before leaving instead.
    }
  }

  const presets = Object.entries(SHEETS).filter(([, spec]) => spec.thermal)
  const preset = presets.find(([, spec]) => spec.labelWidth === design.width && spec.labelHeight === design.height)?.[0]
  const [custom, setCustom] = useState(preset === undefined)
  const empty = design.elements.length === 0

  return (
    <main className="mx-auto grid max-w-7xl grid-cols-[minmax(0,1fr)] gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-4">
        {me?.user && <BackLink />}
        <h1 className="text-xl font-semibold">{label ? 'Edit label' : 'New label'}</h1>

        <form
          className={`${card} flex flex-wrap items-end gap-2`}
          onSubmit={(event) => {
            event.preventDefault()
            void save(false)
          }}
        >
          <label className="min-w-0 grow text-sm">
            Label name
            <input className={field} maxLength={MAX_NAME_LENGTH} value={name} placeholder="Garage box 1" onChange={(event) => setName(event.target.value)} />
          </label>
          {me?.user && (
            <button type="submit" className={primaryButton} disabled={busy || !dirty || name.trim() === ''}>
              <Save className="size-4" aria-hidden />Save
            </button>
          )}
          {me && !me.user && me.signInAvailable && <a href={signInHref('/labels/new')} className={button} onClick={signIn}><Save className="size-4" aria-hidden />Sign in to save this label</a>}
          <p role="status" className="basis-full text-xs text-slate-600 dark:text-slate-400">
            {!me?.user ? 'This label stays in this tab. Nothing is sent anywhere.'
              : dirty ? (name.trim() === '' ? 'Not saved. Give the label a name to save it.' : 'Changes not saved.')
              : label ? 'Saved to your account.' : ''}
          </p>
        </form>
        {problem && (
          <div className="flex flex-col items-start gap-2">
            <Notice tone="error">{problem}</Notice>
            {conflict && <button type="button" className={button} disabled={busy} onClick={() => void save(true)}>Save mine as a new label</button>}
          </div>
        )}

        <section aria-labelledby="size-heading" className={card}>
          <h2 id="size-heading" className="text-sm font-semibold">Label</h2>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <label className="text-sm">
              Size
              <select
                className={field}
                value={custom ? 'custom' : preset ?? 'custom'}
                onChange={(event) => {
                  const spec = SHEETS[event.target.value]
                  setCustom(!spec)
                  if (spec) {
                    setDesign({ width: spec.labelWidth, height: spec.labelHeight })
                  }
                }}
              >
                {presets.map(([sheet]) => <option key={sheet} value={sheet}>{describeSheet(sheet)}</option>)}
                <option value="custom">Custom size</option>
              </select>
            </label>
            <DensityField />
            {(custom || preset === undefined) && (
              <>
                <label className="text-sm">
                  Width (in)
                  <NumberField inputMode="decimal" commitOnBlur min={MIN_LABEL_INCHES} max={MAX_LABEL_WIDTH} step={0.01} value={design.width} onChange={(width) => setDesign({ width: round(clamp(width, MIN_LABEL_INCHES, MAX_LABEL_WIDTH)) })} />
                </label>
                <label className="text-sm">
                  Height (in)
                  <NumberField inputMode="decimal" commitOnBlur min={MIN_LABEL_INCHES} max={MAX_LABEL_HEIGHT} step={0.01} value={design.height} onChange={(height) => setDesign({ height: round(clamp(height, MIN_LABEL_INCHES, MAX_LABEL_HEIGHT)) })} />
                </label>
              </>
            )}
            <label className="col-span-2 flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4" checked={design.landscape} onChange={(event) => setDesign({ landscape: event.target.checked })} />
              Sideways (landscape)
            </label>
          </div>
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
              <ElementFields key={selected.id} element={selected} textRef={textRef} onChange={(patch, group) => changeElement(selected.id, patch, group)} onSettle={settle} />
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
            <label className="w-24 text-sm">
              Copies
              <NumberField inputMode="numeric" min={1} max={999} value={copies} onChange={(value) => setCopies(clamp(Math.trunc(value), 1, 999))} />
            </label>
            <button type="button" className={primaryButton} disabled={empty} onClick={() => downloadZpl(designZpl(design, density, measureInBrowser, copies).zpl, `${filename}.zpl`)}>
              <Download className="size-4" aria-hidden />Download ZPL
            </button>
            <button type="button" className={button} disabled={empty || busy} onClick={() => void run(() => openPdf(makePdf, `${filename}.pdf`), 'Could not make the PDF.')}>
              <FileText className="size-4" aria-hidden />Open PDF
            </button>
            <button type="button" className={button} disabled={empty || busy} onClick={() => void run(() => downloadPdf(makePdf, `${filename}.pdf`), 'Could not make the PDF.')}>
              <Download className="size-4" aria-hidden />Download PDF
            </button>
          </div>
          <ZplHelp filename={`${filename}.zpl`} />
        </section>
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
          Drag to move, pull the corner to resize, or use the arrow keys. This shows the ZPL; your printer’s own font may look slightly different.
        </p>
      </section>
    </main>
  )
}
