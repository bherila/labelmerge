import { FilePlus2, FolderOpen, Save, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { ApiError, type ListSummary, type SavedList, api } from '../lib/api'
import type { LabelSettings } from '../lib/layout'

export interface CurrentList {
  id: string
  name: string
  version: number
}

interface Props {
  current: CurrentList | null
  dirty: boolean
  addresses: string
  settings: LabelSettings
  onOpen: (list: SavedList) => void
  onSaved: (list: SavedList) => void
  onDetach: () => void
}

const field = 'rounded-md border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950'
const button = 'inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800'

export function SavedLists({ current, dirty, addresses, settings, onOpen, onSaved, onDetach }: Props) {
  const [lists, setLists] = useState<ListSummary[] | null>(null)
  const [name, setName] = useState(current?.name ?? '')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ tone: 'error' | 'ok', text: string } | null>(null)

  const refresh = useCallback(async () => {
    try {
      setLists(await api.lists())
    } catch (cause) {
      setMessage({ tone: 'error', text: cause instanceof Error ? cause.message : 'Could not load your lists.' })
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    setName(current?.name ?? '')
  }, [current?.id, current?.name])

  async function run(action: () => Promise<string>) {
    setBusy(true)
    setMessage(null)
    try {
      setMessage({ tone: 'ok', text: await action() })
      await refresh()
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'conflict') {
        setMessage({ tone: 'error', text: 'This list was changed in another tab or device since you opened it. Save it as a new list, or open it again to get the latest version.' })
      } else {
        setMessage({ tone: 'error', text: cause instanceof Error ? cause.message : 'Something went wrong.' })
      }
    } finally {
      setBusy(false)
    }
  }

  const listName = name.trim() || 'Untitled list'

  const save = () => run(async () => {
    if (current) {
      onSaved(await api.update(current.id, { name: listName, addresses, settings, version: current.version }))
      return 'Saved.'
    }
    onSaved(await api.create({ name: listName, addresses, settings }))
    return 'Saved to your account.'
  })

  const saveAsNew = () => run(async () => {
    onSaved(await api.create({ name: listName === current?.name ? `${listName} (copy)` : listName, addresses, settings }))
    return 'Saved as a new list.'
  })

  const open = (id: string) => {
    if (dirty && !window.confirm('Your current changes are not saved. Open the other list anyway?')) {
      return
    }
    void run(async () => {
      onOpen(await api.list(id))
      return 'Opened.'
    })
  }

  const remove = () => {
    if (!current || !window.confirm(`Delete "${current.name}" from your account? This cannot be undone.`)) {
      return
    }
    void run(async () => {
      await api.remove(current.id)
      onDetach()
      return 'Deleted. The addresses are still in the editor until you change them.'
    })
  }

  return (
    <section aria-labelledby="saved-lists-heading" className="rounded-lg border border-slate-200 p-4 dark:border-slate-800">
      <h2 id="saved-lists-heading" className="text-sm font-semibold">Saved lists</h2>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm">
          <span>Open</span>
          <select className={field} value="" disabled={busy || lists === null || lists.length === 0} onChange={(event) => event.target.value && open(event.target.value)}>
            <option value="">{lists === null ? 'Loading…' : lists.length === 0 ? 'No saved lists yet' : 'Choose a saved list…'}</option>
            {lists?.map((list) => (
              <option key={list.id} value={list.id}>{list.name}</option>
            ))}
          </select>
        </label>
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm">
          <span>Name</span>
          <input className={field} value={name} maxLength={120} placeholder="Holiday cards 2026" onChange={(event) => setName(event.target.value)} />
        </label>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy} onClick={() => void save()}>
          <Save className="size-4" aria-hidden />
          {current ? (dirty || name.trim() !== current.name ? 'Save changes' : 'Saved') : 'Save to account'}
        </button>
        {current && (
          <>
            <button type="button" className={button} disabled={busy} onClick={() => void saveAsNew()}>
              <FilePlus2 className="size-4" aria-hidden />
              Save as new
            </button>
            <button type="button" className={button} disabled={busy} onClick={onDetach} title="Keep the addresses but stop editing the saved list">
              <FolderOpen className="size-4" aria-hidden />
              Close list
            </button>
            <button type="button" className={`${button} text-red-700 dark:text-red-400`} disabled={busy} onClick={remove}>
              <Trash2 className="size-4" aria-hidden />
              Delete
            </button>
          </>
        )}
      </div>
      <p role="status" aria-live="polite" className={`mt-2 min-h-5 text-sm ${message?.tone === 'error' ? 'text-red-700 dark:text-red-400' : 'text-slate-600 dark:text-slate-400'}`}>
        {message?.text ?? (current ? `Editing "${current.name}"${dirty ? ' — unsaved changes' : ''}.` : '')}
      </p>
    </section>
  )
}
