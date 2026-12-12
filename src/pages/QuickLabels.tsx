import { Save, Upload } from 'lucide-react'
import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'

import { LayoutFields } from '../components/LayoutFields'
import { Preview } from '../components/Preview'
import { PrintActions, jobSummary } from '../components/PrintActions'
import { card, field, primaryButton } from '../components/ui'
import { ApiError, api } from '../lib/api'
import { readStored, writeStored } from '../lib/browser'
import { cleanLines } from '../lib/entries'
import { DEFAULT_SETTINGS, type LabelSettings, buildJob, normalizeSettings } from '../lib/layout'
import { signInHref, useMe } from '../lib/me'
import { parseLabels } from '../lib/parser'
import { readQuickLinkHash } from '../lib/quickLink'

const DRAFT_KEY = 'labelmerge.draft.v1'

interface Draft {
  addresses: string
  settings: LabelSettings
}

function loadDraft(): Draft {
  const stored = readStored<Partial<Draft>>(DRAFT_KEY)

  return {
    addresses: typeof stored?.addresses === 'string' ? stored.addresses : '',
    settings: normalizeSettings(stored?.settings ?? DEFAULT_SETTINGS),
  }
}

/** Addresses from a quick-label link (`#labels=…`), which replace the draft once. */
function fromLink(): Draft | null {
  const quick = readQuickLinkHash(window.location.hash)

  return quick && {
    addresses: quick.labels.map((lines) => lines.join('\n')).join('\n\n'),
    settings: normalizeSettings({ ...DEFAULT_SETTINGS, ...quick.settings, parserMode: 'blocks' }),
  }
}

/** Paste addresses, print them. Nothing leaves the browser unless the list is saved. */
export function QuickLabels() {
  const { me } = useMe()
  const [draft, setDraft] = useState(loadDraft)
  const [linkNumber, setLinkNumber] = useState(0)
  const [dragging, setDragging] = useState(false)
  const { addresses, settings } = draft
  const job = useMemo(() => buildJob(addresses, settings), [addresses, settings])
  const previewJob = useDeferredValue(job)

  useEffect(() => {
    writeStored(DRAFT_KEY, draft)
  }, [draft])

  useEffect(() => {
    function loadLink() {
      const linked = fromLink()
      if (!linked) return
      setDraft(linked)
      setLinkNumber((n) => n + 1)
      // The addresses are in the draft now; keep them out of the address bar and history.
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
    }
    loadLink()
    window.addEventListener('hashchange', loadLink)
    return () => window.removeEventListener('hashchange', loadLink)
  }, [])

  const update = (patch: Partial<Draft>) => setDraft((previous) => ({ ...previous, ...patch }))
  const setSettings = (patch: Partial<LabelSettings>) => setDraft((previous) => ({ ...previous, settings: normalizeSettings({ ...previous.settings, ...patch }) }))

  function readFile(file: File | undefined) {
    if (file) {
      void file.text().then((text) => update({ addresses: text }))
    }
  }

  return (
    <main className="mx-auto grid max-w-7xl grid-cols-[minmax(0,1fr)] gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex flex-col gap-4">
        <section aria-labelledby="addresses-heading" className={card}>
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
              Paste from a spreadsheet (one row per label, one cell per line), a CSV, or blocks separated by a blank line. Drop a file here to import it. Your list stays in this browser unless you save it.
            </p>
            <p id="addresses-count" aria-live="polite" className={`mt-1 text-sm ${job.error ? 'text-red-700 dark:text-red-400' : 'text-slate-700 dark:text-slate-300'}`}>
              {jobSummary(job)}
            </p>
          </div>
          {me?.user
            ? <SaveAsList addresses={addresses} settings={settings} />
            : me?.signInAvailable && (
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
                <a className="font-medium text-blue-700 underline dark:text-blue-400" href={signInHref('/')}>Sign in</a> to save lists, edit them later and share them.
              </p>
            )}
        </section>

        <section aria-labelledby="layout-heading" className={card}>
          <h2 id="layout-heading" className="text-sm font-semibold">Layout</h2>
          <LayoutFields settings={settings} onSaved={setSettings} onPerPrint={setSettings} onParserMode={(parserMode) => setSettings({ parserMode })} />
        </section>

        <PrintActions key={linkNumber} job={job} ready={linkNumber > 0} />
      </div>

      <section aria-label="Preview" className="lg:sticky lg:top-6 lg:self-start">
        <Preview job={previewJob} />
      </section>
    </main>
  )
}

function SaveAsList({ addresses, settings }: { addresses: string, settings: LabelSettings }) {
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  async function save(event: React.FormEvent) {
    event.preventDefault()
    const labels = parseLabels(addresses, settings.parserMode)
    const entries = labels.map((lines) => cleanLines(lines))
    const bad = entries.findIndex((lines) => lines === null)
    if (bad !== -1) {
      setProblem(`Address ${bad + 1} has more than 12 lines or a line over 200 characters.`)
      return
    }
    setBusy(true)
    setProblem(null)
    try {
      const { sheet, fontSize, verticalAlign, boldFirstLine } = settings
      const list = await api.create({ name, settings: { sheet, fontSize, verticalAlign, boldFirstLine }, entries: entries.map((lines) => ({ lines: lines ?? [] })) })
      await navigate(`/lists/${list.id}`)
    } catch (cause) {
      setProblem(cause instanceof ApiError ? cause.message : 'Could not save the list.')
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <button type="button" className={`${primaryButton} mt-2`} disabled={addresses.trim() === ''} onClick={() => setOpen(true)}>
        <Save className="size-4" aria-hidden />
        Save as a list
      </button>
    )
  }

  return (
    <form onSubmit={(event) => void save(event)} className="mt-3 flex flex-col gap-2">
      <label className="text-sm">
        List name
        <input className={field} required maxLength={120} autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Holiday cards 2026" />
      </label>
      {problem && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{problem}</p>}
      <div className="flex gap-2">
        <button type="submit" className={primaryButton} disabled={busy || name.trim() === ''}>Save</button>
        <button type="button" className="rounded-md px-3 py-2 text-sm hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </form>
  )
}
