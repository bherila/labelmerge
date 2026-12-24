import { Copy, LogOut, Pencil, Plus, Trash2, Users } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router'

import { ListRowsSkeleton } from '../components/Skeleton'
import { Notice, card, field, formatWhen, primaryButton, smallButton } from '../components/ui'
import { ApiError, type ListSummary, api } from '../lib/api'

export function Lists() {
  const navigate = useNavigate()
  const [lists, setLists] = useState<ListSummary[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    api.lists().then(setLists).catch((cause: unknown) => setProblem(cause instanceof ApiError ? cause.message : 'Could not load your lists.'))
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

  const owned = lists?.filter((list) => list.role === 'owner') ?? []
  const shared = lists?.filter((list) => list.role !== 'owner') ?? []

  const table = (rows: ListSummary[], mine: boolean) => (
    <ul className="divide-y divide-slate-200 dark:divide-slate-800">
      {rows.map((list) => (
        <li key={list.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
          {renaming === list.id
            ? (
              <form
                className="flex grow items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  const name = String(new FormData(event.currentTarget).get('name') ?? '')
                  void act(() => api.patch(list.id, [{ op: 'rename', name }])).then(() => setRenaming(null))
                }}
              >
                <input name="name" aria-label="New name" className={`${field} mt-0`} defaultValue={list.name} maxLength={120} required autoFocus />
                <button type="submit" className={primaryButton} disabled={busy}>Rename</button>
                <button type="button" className={smallButton} onClick={() => setRenaming(null)}>Cancel</button>
              </form>
            )
            : (
              <div className="min-w-0">
                <Link to={`/lists/${list.id}`} className="font-medium text-blue-700 hover:underline dark:text-blue-400">{list.name}</Link>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {list.entryCount.toLocaleString('en-US')} {list.entryCount === 1 ? 'address' : 'addresses'}
                  {' · '}changed {formatWhen(list.updatedAt)}
                  {!mine && ` · ${list.role === 'editor' ? 'you can edit' : 'view only'}${list.ownerName ? ` · from ${list.ownerName}` : ''}`}
                  {mine && list.memberCount > 0 && <> · <Users className="inline size-3" aria-hidden /> shared with {list.memberCount}</>}
                </p>
              </div>
            )}
          {renaming !== list.id && (
            <div className="flex gap-1">
              {list.role !== 'viewer' && (
                <button type="button" className={smallButton} disabled={busy} aria-label={`Rename ${list.name}`} onClick={() => setRenaming(list.id)}>
                  <Pencil className="size-3.5" aria-hidden />Rename
                </button>
              )}
              <button type="button" className={smallButton} disabled={busy} aria-label={`Copy ${list.name}`} onClick={() => void act(() => api.copy(list.id))}>
                <Copy className="size-3.5" aria-hidden />Copy
              </button>
              {!mine && list.membershipId && (
                <button
                  type="button"
                  className={smallButton}
                  disabled={busy}
                  aria-label={`Leave ${list.name}`}
                  onClick={() => {
                    if (window.confirm(`Leave “${list.name}”? You will need the owner to share it again.`)) {
                      void act(() => api.unshare(list.id, list.membershipId!))
                    }
                  }}
                >
                  <LogOut className="size-3.5" aria-hidden />Leave
                </button>
              )}
              {mine && (
                <button
                  type="button"
                  className={`${smallButton} text-red-700 dark:text-red-400`}
                  disabled={busy}
                  aria-label={`Delete ${list.name}`}
                  onClick={() => {
                    if (window.confirm(`Delete “${list.name}”${list.memberCount > 0 ? ' for everyone it is shared with' : ''}? This cannot be undone.`)) {
                      void act(() => api.remove(list.id))
                    }
                  }}
                >
                  <Trash2 className="size-3.5" aria-hidden />Delete
                </button>
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
  )

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Lists</h1>
        <button
          type="button"
          className={primaryButton}
          disabled={busy}
          onClick={() => void act(async () => {
            const list = await api.create({ name: 'Untitled list' })
            await navigate(`/lists/${list.id}`)
          })}
        >
          <Plus className="size-4" aria-hidden />New list
        </button>
      </div>
      {problem && <Notice tone="error">{problem}</Notice>}
      {lists === null && !problem && <ListRowsSkeleton />}
      {lists !== null && (
        <>
          <section className={card} aria-labelledby="mine">
            <h2 id="mine" className="text-sm font-semibold">Your lists</h2>
            {owned.length === 0
              ? <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">None yet. Make one here, or paste addresses into <Link className="text-blue-700 underline dark:text-blue-400" to="/quick">Quick labels</Link> and save them.</p>
              : table(owned, true)}
          </section>
          {shared.length > 0 && (
            <section className={card} aria-labelledby="shared">
              <h2 id="shared" className="text-sm font-semibold">Shared with you</h2>
              {table(shared, false)}
            </section>
          )}
        </>
      )}
      <p className="text-xs text-slate-500">A list holds up to 1,000 addresses. You can own up to 200 lists.</p>
    </main>
  )
}
