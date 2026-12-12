import { ArrowLeft, Check, Copy, FileDown, LogOut, Pencil, Plus, RotateCw, Search, Trash2, X } from 'lucide-react'
import { useCallback, useDeferredValue, useEffect, useMemo, useReducer, useState } from 'react'
import { Link, useBlocker, useNavigate, useParams, useSearchParams } from 'react-router'

import { LayoutFields } from '../components/LayoutFields'
import { Preview } from '../components/Preview'
import { PrintActions, jobSummary } from '../components/PrintActions'
import { Sharing } from '../components/Sharing'
import { EditorSkeleton } from '../components/Skeleton'
import { Notice, button, card, dangerButton, field, formatWhen, primaryButton, smallButton } from '../components/ui'
import { ApiError, type ListDetail, api } from '../lib/api'
import { toCsv } from '../lib/csv'
import { type Entry, MAX_ENTRIES, type Op, cleanLines, newEntryId, normalizeListSettings, printableLabels } from '../lib/entries'
import { DEFAULT_SETTINGS, buildJobFromLabels } from '../lib/layout'
import { useMe } from '../lib/me'
import { type ParserMode, parseLabels } from '../lib/parser'
import { initialSync, syncReducer, view } from '../lib/sync'

function useList(id: string, actor: string) {
  const reducer = useMemo(() => syncReducer(actor), [actor])
  const [state, dispatch] = useReducer(reducer, initialSync)
  const [loadError, setLoadError] = useState<string | null>(null)

  const load = useCallback(() => {
    api.list(id)
      .then((list) => dispatch({ type: 'loaded', list }))
      .catch((cause: unknown) => setLoadError(cause instanceof ApiError && cause.status === 404 ? 'This list does not exist, or it is not shared with you.' : 'Could not load the list.'))
  }, [id])

  useEffect(load, [load])

  // Pick up other people's changes when coming back to the tab.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') {
        load()
      }
    }
    document.addEventListener('visibilitychange', refresh)
    return () => document.removeEventListener('visibilitychange', refresh)
  }, [load])

  // Send queued changes one batch at a time.
  const next = state.queue[0]
  useEffect(() => {
    if (!next || state.sending || state.failure) {
      return
    }
    dispatch({ type: 'sending' })
    api.patch(id, next)
      .then((list) => dispatch({ type: 'sent', list }))
      .catch((cause: unknown) => {
        const latest = cause instanceof ApiError ? (cause.body.list as ListDetail | undefined) : undefined
        if (cause instanceof ApiError && cause.status === 409 && latest) {
          dispatch({ type: 'conflict', list: latest, message: `${cause.message} Your change was not saved; the list now shows the latest version.` })
        } else {
          dispatch({ type: 'failed', message: cause instanceof ApiError ? cause.message : 'Could not save your change. Check your connection.' })
        }
      })
  }, [id, next, state.sending, state.failure])

  // Warn before leaving the page with changes not yet saved.
  const unsaved = state.queue.length > 0
  useEffect(() => {
    if (!unsaved) {
      return
    }
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  // Links inside the app do not unload the page, so hold them instead: wait while changes are
  // being saved, and ask before dropping changes that could not be saved.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => unsaved && currentLocation.pathname !== nextLocation.pathname)
  useEffect(() => {
    if (blocker.state !== 'blocked') {
      return
    }
    if (!unsaved) {
      blocker.proceed()
    } else if (state.failure) {
      if (window.confirm('Some changes could not be saved. Leave and lose them?')) {
        blocker.proceed()
      } else {
        blocker.reset()
      }
    }
  }, [blocker, unsaved, state.failure])

  return { list: view(state, actor), state, dispatch, loadError }
}

/**
 * One editor per list: keyed by id, so moving to another list (say, to a fresh copy) starts from
 * empty state, and changes queued for one list can never be sent to another.
 */
export function ListEditor() {
  const { id = '' } = useParams()

  return <Editor key={id} id={id} />
}

function Editor({ id }: { id: string }) {
  const { me } = useMe()
  const actor = me?.user?.subject ?? ''
  const { list, state, dispatch, loadError } = useList(id, actor)
  // A print link (?print=1&skip=&copies=) opens ready to print, with its own skip and copies.
  const [params] = useSearchParams()
  const ready = params.get('print') === '1'
  const [perPrint, setPerPrint] = useState(() => ({ skip: whole(params.get('skip'), 0, 79, 0), copies: whole(params.get('copies'), 1, 100, 1) }))

  const settings = useMemo(() => ({ ...DEFAULT_SETTINGS, ...list?.settings, ...perPrint }), [list?.settings, perPrint])
  const job = useMemo(() => buildJobFromLabels(printableLabels(list?.entries ?? []), settings), [list?.entries, settings])
  const previewJob = useDeferredValue(job)

  if (loadError) {
    return <main className="mx-auto max-w-3xl px-4 py-6 sm:px-6"><Notice tone="error">{loadError}</Notice><BackLink /></main>
  }
  if (!list) {
    return <EditorSkeleton />
  }

  const canEdit = list.role !== 'viewer'
  const change = (ops: Op[]) => dispatch({ type: 'change', ops })

  return (
    <main className="mx-auto grid max-w-7xl grid-cols-[minmax(0,1fr)] gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-4">
        <BackLink />
        <Title list={list} canEdit={canEdit} onRename={(name) => change([{ op: 'rename', name }])} />
        <SaveStatus pending={state.queue.length} failure={state.failure} onRetry={() => dispatch({ type: 'retry' })} />
        {state.notice && (
          <div className="flex items-start gap-2">
            <Notice>{state.notice}</Notice>
            <button type="button" className={smallButton} aria-label="Dismiss" onClick={() => dispatch({ type: 'dismiss' })}><X className="size-4" /></button>
          </div>
        )}

        <Addresses list={list} canEdit={canEdit} onChange={change} />

        {list.role === 'owner' && <Sharing list={list} />}

        <section aria-labelledby="layout-heading" className={card}>
          <h2 id="layout-heading" className="text-sm font-semibold">Layout</h2>
          {!canEdit && <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">The owner sets the sheet, margins and text style. You can still skip labels or add copies for your print.</p>}
          <LayoutFields
            settings={settings}
            readOnly={!canEdit}
            commitOnBlur
            onSaved={(patch) => change([{ op: 'settings', settings: normalizeListSettings({ ...list.settings, ...patch }) }])}
            onPerPrint={(patch) => setPerPrint((previous) => ({ ...previous, ...patch }))}
          />
        </section>

        <p aria-live="polite" className={`text-sm ${job.error ? 'text-red-700 dark:text-red-400' : 'text-slate-700 dark:text-slate-300'}`}>
          Printing the ticked addresses: {jobSummary(job)}
        </p>
        <PrintActions job={job} name={list.name} ready={ready} />
      </div>

      <section aria-label="Preview" className="lg:sticky lg:top-6 lg:self-start">
        <Preview job={previewJob} />
      </section>
    </main>
  )
}

function whole(value: string | null, min: number, max: number, fallback: number): number {
  const number = Number(value)

  return value !== null && Number.isInteger(number) ? Math.min(max, Math.max(min, number)) : fallback
}

function BackLink() {
  return (
    <Link to="/lists" className="inline-flex items-center gap-1 self-start text-sm text-blue-700 hover:underline dark:text-blue-400">
      <ArrowLeft className="size-4" aria-hidden />All lists
    </Link>
  )
}

function SaveStatus({ pending, failure, onRetry }: { pending: number, failure: string | null, onRetry: () => void }) {
  if (failure) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Notice tone="error">{failure}</Notice>
        <button type="button" className={button} onClick={onRetry}><RotateCw className="size-4" aria-hidden />Try again</button>
      </div>
    )
  }

  return <p aria-live="polite" className="text-xs text-slate-500">{pending > 0 ? 'Saving…' : 'All changes saved.'}</p>
}

function Title({ list, canEdit, onRename }: { list: ListDetail, canEdit: boolean, onRename: (name: string) => void }) {
  const navigate = useNavigate()
  const [editing, setEditing] = useState(false)
  const [copying, setCopying] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const owner = list.people[list.ownerSubject]

  async function copy() {
    setCopying(true)
    try {
      const copied = await api.copy(list.id)
      await navigate(`/lists/${copied.id}`)
    } catch (cause) {
      setProblem(cause instanceof ApiError ? cause.message : 'Could not copy the list.')
    } finally {
      setCopying(false)
    }
  }

  async function leave(membershipId: string) {
    if (!window.confirm(`Leave “${list.name}”? You will need the owner to share it again.`)) {
      return
    }
    try {
      await api.unshare(list.id, membershipId)
      await navigate('/lists')
    } catch (cause) {
      setProblem(cause instanceof ApiError ? cause.message : 'Could not leave the list.')
    }
  }

  async function remove() {
    if (!window.confirm(`Delete “${list.name}”? Everyone it is shared with loses it too. This cannot be undone.`)) {
      return
    }
    try {
      await api.remove(list.id)
      await navigate('/lists')
    } catch (cause) {
      setProblem(cause instanceof ApiError ? cause.message : 'Could not delete the list.')
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {editing
        ? (
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              const name = String(new FormData(event.currentTarget).get('name') ?? '').trim()
              if (name !== '' && name !== list.name) {
                onRename(name)
              }
              setEditing(false)
            }}
          >
            <input name="name" aria-label="List name" className={`${field} mt-0 text-lg font-semibold`} defaultValue={list.name} maxLength={120} required autoFocus />
            <button type="submit" className={primaryButton}><Check className="size-4" aria-hidden />Save</button>
            <button type="button" className={smallButton} onClick={() => setEditing(false)}>Cancel</button>
          </form>
        )
        : (
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold break-words">{list.name}</h1>
            {canEdit && <button type="button" className={smallButton} onClick={() => setEditing(true)}><Pencil className="size-3.5" aria-hidden />Rename</button>}
          </div>
        )}
      <p className="text-xs text-slate-600 dark:text-slate-400">
        {list.role === 'owner' ? 'Your list' : `${owner ? `${owner}’s list` : 'Shared with you'} · ${list.role === 'editor' ? 'you can edit' : 'view only'}`}
        {' · '}changed {formatWhen(list.updatedAt)}{list.people[list.updatedBy] ? ` by ${list.people[list.updatedBy]}` : ''}
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={copying} onClick={() => void copy()}><Copy className="size-4" aria-hidden />Make a copy</button>
        <button
          type="button"
          className={button}
          onClick={() => {
            const url = URL.createObjectURL(new Blob([toCsv(list.entries.map((entry) => entry.lines))], { type: 'text/csv' }))
            const link = Object.assign(document.createElement('a'), { href: url, download: `${list.name.replace(/[^A-Za-z0-9 _-]+/g, '').trim() || 'addresses'}.csv` })
            link.click()
            setTimeout(() => URL.revokeObjectURL(url), 10_000)
          }}
        >
          <FileDown className="size-4" aria-hidden />Download CSV
        </button>
        {list.role === 'owner' && <button type="button" className={dangerButton} onClick={() => void remove()}><Trash2 className="size-4" aria-hidden />Delete list</button>}
        {list.role !== 'owner' && list.membershipId && <button type="button" className={dangerButton} onClick={() => void leave(list.membershipId!)}><LogOut className="size-4" aria-hidden />Leave list</button>}
      </div>
      {problem && <Notice tone="error">{problem}</Notice>}
    </div>
  )
}

function Addresses({ list, canEdit, onChange }: { list: ListDetail, canEdit: boolean, onChange: (ops: Op[]) => void }) {
  const [query, setQuery] = useState('')
  // The revision is captured when editing starts: if the list reloads meanwhile with someone
  // else's change to this address, saving must conflict, not overwrite their change.
  const [editing, setEditing] = useState<{ id: string, rev: number } | null>(null)
  const [adding, setAdding] = useState(false)
  const needle = query.trim().toLowerCase()
  const shown = needle === '' ? list.entries : list.entries.filter((entry) => entry.lines.join('\n').toLowerCase().includes(needle))
  const ticked = list.entries.filter((entry) => entry.include).length

  const setInclude = (entries: Entry[], include: boolean) => {
    const ops: Op[] = entries.filter((entry) => entry.include !== include).map((entry) => ({ op: 'update', id: entry.id, rev: entry.rev, include }))
    if (ops.length > 0) {
      onChange(ops)
    }
  }

  return (
    <section aria-labelledby="entries-heading" className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="entries-heading" className="text-sm font-semibold">
          Addresses <span className="font-normal text-slate-600 dark:text-slate-400">· {list.entries.length.toLocaleString('en-US')} saved, {ticked.toLocaleString('en-US')} ticked to print</span>
        </h2>
        {canEdit && (
          <button type="button" className={smallButton} disabled={list.entries.length >= MAX_ENTRIES} onClick={() => setAdding(!adding)}>
            <Plus className="size-3.5" aria-hidden />Add addresses
          </button>
        )}
      </div>

      {adding && <AddAddresses list={list} onAdd={(ops) => {
        onChange(ops)
        setAdding(false)
      }} onCancel={() => setAdding(false)} />}

      {list.entries.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label className="relative min-w-48 grow">
            <span className="sr-only">Search addresses</span>
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
            <input type="search" className={`${field} mt-0 pl-8`} placeholder="Search" value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
          {canEdit && (
            <>
              <button type="button" className={smallButton} onClick={() => setInclude(shown, true)}>Tick {needle ? 'shown' : 'all'}</button>
              <button type="button" className={smallButton} onClick={() => setInclude(shown, false)}>Untick {needle ? 'shown' : 'all'}</button>
            </>
          )}
        </div>
      )}
      {needle && <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">{shown.length} of {list.entries.length} match.</p>}

      {list.entries.length === 0 && !adding && (
        <p className="mt-3 text-sm text-slate-600 dark:text-slate-400">No addresses yet.{canEdit ? ' Use “Add addresses” to paste some in.' : ''}</p>
      )}

      <ul className="mt-2 max-h-[32rem] divide-y divide-slate-200 overflow-y-auto dark:divide-slate-800">
        {shown.map((entry) => (
          <li key={entry.id} className="flex items-start gap-3 py-2">
            <input
              type="checkbox"
              className="mt-1 size-4 shrink-0"
              aria-label={`Print ${entry.lines[0] ?? 'this address'}`}
              checked={entry.include}
              disabled={!canEdit}
              onChange={(event) => onChange([{ op: 'update', id: entry.id, rev: entry.rev, include: event.target.checked }])}
            />
            {editing?.id === entry.id
              ? <EditEntry entry={entry} onSave={(lines) => {
                onChange([{ op: 'update', id: entry.id, rev: editing.rev, lines }])
                setEditing(null)
              }} onCancel={() => setEditing(null)} />
              : (
                <>
                  <div className={`min-w-0 grow text-sm ${entry.include ? '' : 'text-slate-400 dark:text-slate-500'}`}>
                    {entry.lines.map((line, index) => <div key={index} className="truncate">{line || ' '}</div>)}
                    {entry.updatedBy && list.people[entry.updatedBy] && entry.updatedBy !== list.ownerSubject && (
                      <div className="text-xs text-slate-500">edited by {list.people[entry.updatedBy]}, {formatWhen(entry.updatedAt)}</div>
                    )}
                  </div>
                  {canEdit && (
                    <div className="flex shrink-0 gap-1">
                      <button type="button" className={smallButton} aria-label={`Edit ${entry.lines[0] ?? 'address'}`} onClick={() => setEditing({ id: entry.id, rev: entry.rev })}><Pencil className="size-3.5" aria-hidden /></button>
                      <button type="button" className={`${smallButton} text-red-700 dark:text-red-400`} aria-label={`Remove ${entry.lines[0] ?? 'address'}`} onClick={() => onChange([{ op: 'remove', id: entry.id, rev: entry.rev }])}><Trash2 className="size-3.5" aria-hidden /></button>
                    </div>
                  )}
                </>
              )}
          </li>
        ))}
      </ul>
    </section>
  )
}

function EditEntry({ entry, onSave, onCancel }: { entry: Entry, onSave: (lines: string[]) => void, onCancel: () => void }) {
  const [text, setText] = useState(entry.lines.join('\n'))
  const lines = cleanLines(text.split(/\r?\n/))

  return (
    <form
      className="flex grow flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (lines) {
          onSave(lines)
        }
      }}
    >
      <textarea aria-label="Address" className={`${field} mt-0 font-mono`} rows={Math.min(12, Math.max(3, entry.lines.length + 1))} value={text} autoFocus onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            onCancel()
          }
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && lines) {
            onSave(lines)
          }
        }}
      />
      {!lines && <p className="text-xs text-red-700 dark:text-red-400">An address needs 1 to 12 lines of at most 200 characters.</p>}
      <div className="flex gap-2">
        <button type="submit" className={primaryButton} disabled={!lines}>Save</button>
        <button type="button" className={smallButton} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  )
}

function AddAddresses({ list, onAdd, onCancel }: { list: ListDetail, onAdd: (ops: Op[]) => void, onCancel: () => void }) {
  const [text, setText] = useState('')
  const [mode, setMode] = useState<ParserMode>('auto')
  const parsed = useMemo(() => parseLabels(text, mode).map((lines) => cleanLines(lines)), [text, mode])
  const bad = parsed.findIndex((lines) => lines === null)
  const room = MAX_ENTRIES - list.entries.length
  const problem = bad !== -1
    ? `Address ${bad + 1} has more than 12 lines or a line over 200 characters.`
    : parsed.length > room ? `This list has room for ${room} more ${room === 1 ? 'address' : 'addresses'}.` : null

  function add(event: React.FormEvent) {
    event.preventDefault()
    if (problem || parsed.length === 0) {
      return
    }
    let after = list.entries.at(-1)?.id ?? null
    const ops: Op[] = parsed.map((lines) => {
      const id = newEntryId()
      const op: Op = { op: 'add', id, after, lines: lines ?? [] }
      after = id
      return op
    })
    onAdd(ops)
  }

  return (
    <form onSubmit={add} className="mt-3 flex flex-col gap-2">
      <label className="text-sm">
        Paste one or more addresses
        <textarea className={`${field} font-mono`} rows={6} value={text} autoFocus spellCheck={false} onChange={(event) => setText(event.target.value)}
          placeholder={'Jane Doe\n123 Main St\nSpringfield, IL 62701\n\nJohn Roe\n456 Oak Ave\nPortland, OR 97201'} />
      </label>
      <label className="text-sm">
        Read it as
        <select className={field} value={mode} onChange={(event) => setMode(event.target.value as ParserMode)}>
          <option value="auto">Detect automatically</option>
          <option value="delimited">Rows (CSV or spreadsheet): one address per row</option>
          <option value="blocks">Blocks: one address per paragraph</option>
        </select>
      </label>
      <p className={`text-xs ${problem ? 'text-red-700 dark:text-red-400' : 'text-slate-600 dark:text-slate-400'}`}>
        {problem ?? 'Rows from a spreadsheet or CSV, or blocks separated by a blank line. They are added at the end.'}
      </p>
      <div className="flex gap-2">
        <button type="submit" className={primaryButton} disabled={!!problem || parsed.length === 0}>
          Add {parsed.length > 0 ? `${parsed.length} ${parsed.length === 1 ? 'address' : 'addresses'}` : ''}
        </button>
        <button type="button" className={smallButton} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  )
}
