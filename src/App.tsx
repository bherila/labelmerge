import { Download, FileText, LogIn, LogOut, Printer, Upload } from 'lucide-react'
import { useDeferredValue, useEffect, useMemo, useState } from 'react'

import { Preview } from './components/Preview'
import { type CurrentList, SavedLists } from './components/SavedLists'
import { ApiError, type Me, type SavedList, api } from './lib/api'
import { downloadPdf, openPdf, readStored, writeStored } from './lib/browser'
import { DEFAULT_SETTINGS, type LabelSettings, MAX_FONT_SIZE, MAX_LABELS, MIN_FONT_SIZE, buildJob, normalizeSettings } from './lib/layout'
import { SHEETS, describeSheet, labelsPerPage, sheetFor } from './lib/sheets'

const DRAFT_KEY = 'labelmerge.draft.v1'

interface Draft {
  addresses: string
  settings: LabelSettings
  current: CurrentList | null
  /** What was last saved or opened, to tell whether there are unsaved changes. */
  baseline: string | null
}

function fingerprint(addresses: string, settings: LabelSettings): string {
  return JSON.stringify([addresses, normalizeSettings(settings)])
}

function loadDraft(): Draft {
  const stored = readStored<Partial<Draft>>(DRAFT_KEY)

  return {
    addresses: typeof stored?.addresses === 'string' ? stored.addresses : '',
    settings: normalizeSettings(stored?.settings ?? DEFAULT_SETTINGS),
    current: stored?.current ?? null,
    baseline: typeof stored?.baseline === 'string' ? stored.baseline : null,
  }
}

const SIGN_IN_MESSAGES: Record<string, string> = {
  expired: 'Sign-in took too long. Please try again.',
  denied: 'Sign-in was cancelled.',
  failed: 'Sign-in did not complete. Please try again.',
}

const field = 'mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950'

export function App() {
  const [draft, setDraft] = useState(loadDraft)
  const [me, setMe] = useState<Me | null>(null)
  const [meError, setMeError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [pdfWarning, setPdfWarning] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  // Numeric fields are edited as text so a half-typed value is not snapped back while typing.
  const [numbers, setNumbers] = useState(() => ({ fontSize: String(draft.settings.fontSize), skip: String(draft.settings.skip), copies: String(draft.settings.copies) }))

  const { addresses, current } = draft
  const settings = useMemo(() => normalizeSettings({
    ...draft.settings,
    fontSize: Number(numbers.fontSize),
    skip: numbers.skip === '' ? 0 : Number(numbers.skip),
    copies: numbers.copies === '' ? 1 : Number(numbers.copies),
  }), [draft.settings, numbers])
  const job = useMemo(() => buildJob(addresses, settings), [addresses, settings])
  const previewJob = useDeferredValue(job)
  const dirty = current !== null && draft.baseline !== fingerprint(addresses, settings)
  const perPage = labelsPerPage(sheetFor(settings.sheet))

  useEffect(() => {
    writeStored(DRAFT_KEY, { ...draft, settings })
  }, [draft, settings])

  useEffect(() => {
    const url = new URL(window.location.href)
    const problem = url.searchParams.get('signin')
    if (problem !== null) {
      setNotice(SIGN_IN_MESSAGES[problem] ?? SIGN_IN_MESSAGES.failed ?? null)
      url.searchParams.delete('signin')
      window.history.replaceState(null, '', url.pathname + url.search + url.hash)
    }
    api.me().then(setMe).catch((cause: unknown) => {
      setMe({ signInAvailable: true, user: null })
      setMeError(cause instanceof ApiError && cause.code === 'provider_unavailable'
        ? 'The sign-in service cannot be reached right now, so saved lists are unavailable. Everything else works.'
        : null)
    })
  }, [])

  function update(patch: Partial<Draft>) {
    setDraft((previous) => ({ ...previous, ...patch }))
  }

  function setSetting<K extends keyof LabelSettings>(key: K, value: LabelSettings[K]) {
    update({ settings: { ...settings, [key]: value } })
  }

  function adopt(list: SavedList) {
    setNumbers({ fontSize: String(list.settings.fontSize), skip: String(list.settings.skip), copies: String(list.settings.copies) })
    update({
      addresses: list.addresses,
      settings: list.settings,
      current: { id: list.id, name: list.name, version: list.version },
      baseline: fingerprint(list.addresses, list.settings),
    })
  }

  function readFile(file: File | undefined) {
    if (file) {
      void file.text().then((text) => update({ addresses: text }))
    }
  }

  async function makePdf(): Promise<Uint8Array> {
    const { labelsPdf } = await import('./lib/pdf')
    const result = await labelsPdf(job)
    setPdfWarning(result.replacedLabels.length === 0 ? null
      : `Some characters can't be printed with the label font and were replaced with "?" (label${result.replacedLabels.length === 1 ? '' : 's'} ${result.replacedLabels.slice(0, 10).join(', ')}${result.replacedLabels.length > 10 ? '…' : ''}).`)

    return result.bytes
  }

  async function makeCalibration(): Promise<Uint8Array> {
    const { calibrationPdf } = await import('./lib/pdf')
    return calibrationPdf(settings.sheet, sheetFor(settings.sheet))
  }

  async function withPdf(action: () => Promise<void>) {
    setBusy(true)
    setPdfError(null)
    try {
      await action()
    } catch (cause) {
      setPdfError(cause instanceof Error ? `Could not make the PDF: ${cause.message}` : 'Could not make the PDF.')
    } finally {
      setBusy(false)
    }
  }

  const canPrint = job.error === null && job.labelCount > 0 && !busy
  const filename = `labels-avery-${settings.sheet}.pdf`
  const button = 'inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50'

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <header className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div>
            <h1 className="text-lg font-semibold">labelmerge</h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">Address labels for Avery sheets, made in your browser.</p>
          </div>
          <Account me={me} />
        </div>
      </header>

      <main className="mx-auto grid max-w-7xl grid-cols-[minmax(0,1fr)] gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-4">
          {notice && <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">{notice}</p>}
          {meError && <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">{meError}</p>}

          {me?.user && (
            <SavedLists
              current={current}
              dirty={dirty}
              addresses={addresses}
              settings={settings}
              onOpen={adopt}
              onSaved={adopt}
              onDetach={() => update({ current: null, baseline: null })}
            />
          )}

          <section aria-labelledby="addresses-heading" className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <div
              className={`rounded-md border border-dashed p-3 ${dragging ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/30' : 'border-transparent'}`}
              onDragOver={(event) => {
                event.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault()
                setDragging(false)
                readFile(event.dataTransfer.files[0])
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="addresses-heading"><label htmlFor="addresses" className="text-sm font-semibold">Addresses</label></h2>
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800">
                  <Upload className="size-4" aria-hidden />
                  Import CSV/TSV
                  <input type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain" className="sr-only" onChange={(event) => readFile(event.target.files?.[0])} />
                </label>
              </div>
              <textarea
                id="addresses"
                rows={14}
                value={addresses}
                spellCheck={false}
                aria-describedby="addresses-help addresses-count"
                placeholder={'Jane Doe\n123 Main St\nSpringfield, IL 62701\n\nJohn Roe\n456 Oak Ave\nPortland, OR 97201'}
                onChange={(event) => update({ addresses: event.target.value })}
                className={`${field} font-mono`}
              />
              <p id="addresses-help" className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                Paste from a spreadsheet (one row per label, one cell per line), a CSV, or blocks separated by a blank line. Drop a file here to import it. Your list stays in this browser{me?.user ? ' unless you save it to your account' : ''}.
              </p>
              <p id="addresses-count" aria-live="polite" className={`mt-1 text-sm ${job.error ? 'text-red-700 dark:text-red-400' : 'text-slate-700 dark:text-slate-300'}`}>
                {job.error ?? `${job.labelCount.toLocaleString('en-US')} ${job.labelCount === 1 ? 'label' : 'labels'} · ${job.pageCount} ${job.pageCount === 1 ? 'page' : 'pages'}`}
              </p>
            </div>
          </section>

          <section aria-labelledby="layout-heading" className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <h2 id="layout-heading" className="text-sm font-semibold">Layout</h2>
            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="text-sm sm:col-span-2">
                Avery sheet
                <select className={field} value={settings.sheet} onChange={(event) => setSetting('sheet', event.target.value)}>
                  {Object.keys(SHEETS).map((sheet) => <option key={sheet} value={sheet}>{describeSheet(sheet)}</option>)}
                </select>
              </label>
              <label className="text-sm">
                Read the list as
                <select className={field} value={settings.parserMode} onChange={(event) => setSetting('parserMode', event.target.value as LabelSettings['parserMode'])}>
                  <option value="auto">Detect automatically</option>
                  <option value="delimited">Rows (CSV or spreadsheet)</option>
                  <option value="blocks">Blocks separated by blank lines</option>
                </select>
              </label>
              <label className="text-sm">
                Vertical alignment
                <select className={field} value={settings.verticalAlign} onChange={(event) => setSetting('verticalAlign', event.target.value === 'center' ? 'center' : 'top')}>
                  <option value="top">Top</option>
                  <option value="center">Center</option>
                </select>
              </label>
              <label className="text-sm">
                Font size (pt)
                <input className={field} type="number" inputMode="decimal" min={MIN_FONT_SIZE} max={MAX_FONT_SIZE} step={0.5} value={numbers.fontSize} onChange={(event) => setNumbers({ ...numbers, fontSize: event.target.value })} />
                <span className="mt-1 block text-xs text-slate-600 dark:text-slate-400">Long labels shrink to fit.</span>
              </label>
              <label className="text-sm">
                Skip labels on the first sheet
                <input className={field} type="number" inputMode="numeric" min={0} max={perPage - 1} value={numbers.skip} onChange={(event) => setNumbers({ ...numbers, skip: event.target.value })} />
                <span className="mt-1 block text-xs text-slate-600 dark:text-slate-400">For a sheet that is partly used.</span>
              </label>
              <label className="text-sm">
                Copies of the first label
                <input className={field} type="number" inputMode="numeric" min={1} max={MAX_LABELS} value={numbers.copies} onChange={(event) => setNumbers({ ...numbers, copies: event.target.value })} />
                <span className="mt-1 block text-xs text-slate-600 dark:text-slate-400">Handy for return-address labels.</span>
              </label>
              <label className="flex items-center gap-2 self-center text-sm">
                <input type="checkbox" className="size-4" checked={settings.boldFirstLine} onChange={(event) => setSetting('boldFirstLine', event.target.checked)} />
                Bold first line
              </label>
            </div>
          </section>

          <div className="flex flex-wrap gap-2">
            <button type="button" className={`${button} bg-blue-700 text-white hover:bg-blue-800`} disabled={!canPrint} onClick={() => void withPdf(() => openPdf(makePdf, filename))}>
              <FileText className="size-4" aria-hidden />
              Open PDF
            </button>
            <button type="button" className={`${button} border border-slate-300 bg-white hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800`} disabled={!canPrint} onClick={() => void withPdf(() => downloadPdf(makePdf, filename))}>
              <Download className="size-4" aria-hidden />
              Download PDF
            </button>
            <button type="button" className={`${button} border border-slate-300 bg-white hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800`} disabled={busy} onClick={() => void withPdf(() => openPdf(makeCalibration, `calibration-avery-${settings.sheet}.pdf`))}>
              <Printer className="size-4" aria-hidden />
              Calibration sheet
            </button>
          </div>
          {(pdfError || pdfWarning) && (
            <p role="alert" className={`text-sm ${pdfError ? 'text-red-700 dark:text-red-400' : 'text-amber-800 dark:text-amber-300'}`}>{pdfError ?? pdfWarning}</p>
          )}
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Print at 100% (“Actual size”), not “Fit to page”. Print the calibration sheet on plain paper first and hold it against a label sheet to check the alignment.
          </p>
        </div>

        <section aria-label="Preview" className="lg:sticky lg:top-6 lg:self-start">
          <Preview job={previewJob} />
        </section>
      </main>
    </div>
  )
}

function Account({ me }: { me: Me | null }) {
  if (!me || !me.signInAvailable) {
    return null
  }
  if (!me.user) {
    return (
      <a href="/auth/login?return=/" className="inline-flex items-center gap-2 rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800">
        <LogIn className="size-4" aria-hidden />
        Sign in to save lists
      </a>
    )
  }

  return (
    <form method="post" action="/auth/logout" className="flex items-center gap-3 text-sm">
      <span className="text-slate-700 dark:text-slate-300" title={me.user.email}>{me.user.name || me.user.email}</span>
      <button type="submit" className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800">
        <LogOut className="size-4" aria-hidden />
        Sign out
      </button>
    </form>
  )
}
