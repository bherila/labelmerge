import { Copy, Plus, Trash2, Upload } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'

import { ListRowsSkeleton } from '../components/Skeleton'
import { Notice, button, card, formatWhen, primaryButton, smallButton } from '../components/ui'
import { ApiError, type LabelSummary, api } from '../lib/api'

/** The labels this person designed and saved. */
export function Labels() {
  const [labels, setLabels] = useState<LabelSummary[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    api.labels().then(setLabels).catch((cause: unknown) => setProblem(cause instanceof ApiError ? cause.message : 'Could not load your labels.'))
  }, [])
  useEffect(load, [load])

  async function act(action: () => Promise<unknown>) {
    setBusy(true)
    setProblem(null)
    try {
      await action()
      load()
    } catch (cause) {
      setProblem(cause instanceof ApiError ? cause.message : 'That did not work. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  async function copy(id: string) {
    const { name, design } = await api.label(id)
    await api.createLabel({ name: `${name.slice(0, 113)} (copy)`, design })
  }

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Single labels</h1>
        <div className="flex flex-wrap gap-2">
          <Link to="/labels/upload" className={button}><Upload className="size-4" aria-hidden />Upload ZPL</Link>
          <Link to="/labels/new?mode=return" className={button}>Return address labels</Link>
          <Link to="/labels/new" className={primaryButton}><Plus className="size-4" aria-hidden />New label</Link>
        </div>
      </div>
      {problem && <Notice tone="error">{problem}</Notice>}
      {labels === null && !problem && <ListRowsSkeleton />}
      {labels !== null && (
        <section className={card} aria-labelledby="saved">
          <h2 id="saved" className="text-sm font-semibold">Your labels</h2>
          {labels.length === 0 && <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">None yet. Make a label for a storage box, a parcel or anything else, and save it to print again later.</p>}
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {labels.map((label) => (
              <li key={label.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div className="min-w-0">
                  <Link to={`/labels/${label.id}`} className="font-medium break-words text-blue-700 hover:underline dark:text-blue-400">{label.name}</Link>
                  <p className="text-xs text-slate-600 dark:text-slate-400">{label.width}" × {label.height}"{label.zpl && ' · ZPL file'} · changed {formatWhen(label.updatedAt)}</p>
                </div>
                <div className="flex gap-1">
                  <button type="button" className={smallButton} disabled={busy} aria-label={`Copy ${label.name}`} onClick={() => void act(() => copy(label.id))}>
                    <Copy className="size-3.5" aria-hidden />Copy
                  </button>
                  <button
                    type="button"
                    className={`${smallButton} text-red-700 dark:text-red-400`}
                    disabled={busy}
                    aria-label={`Delete ${label.name}`}
                    onClick={() => {
                      if (window.confirm(`Delete “${label.name}”? This cannot be undone.`)) {
                        void act(() => api.removeLabel(label.id))
                      }
                    }}
                  >
                    <Trash2 className="size-3.5" aria-hidden />Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="text-xs text-slate-500">You can save up to 200 labels.</p>
    </main>
  )
}
