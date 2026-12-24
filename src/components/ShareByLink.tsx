import { Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'

import { ApiError, type LinkMade, type ListDetail, type ListLink, type Member, api } from '../lib/api'
import { CopyButton } from './Sharing'
import { Notice, button, field, formatWhen, smallButton } from './ui'

/** For the owner: make a link to send themselves, instead of having an address emailed. */
export function ShareByLink({ list, canMake, onMade }: { list: ListDetail, canMake: boolean, onMade: () => void }) {
  const [links, setLinks] = useState<ListLink[]>(list.links ?? [])
  const [label, setLabel] = useState('')
  const [role, setRole] = useState<Member['role']>('viewer')
  const [made, setMade] = useState<LinkMade['created'] | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => setLinks(list.links ?? []), [list.links])

  async function act(action: () => Promise<void>) {
    setBusy(true)
    setProblem(null)
    try {
      await action()
    } catch (cause) {
      setProblem(cause instanceof ApiError ? cause.message : 'That did not work. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  // Never while a new link shows: making it may have used the last invitation.
  if (!canMake && !made && links.length === 0) {
    return null
  }

  return (
    <div className="mt-4 border-t border-slate-200 pt-3 dark:border-slate-800">
      <h3 className="text-sm font-semibold">Or send a link yourself</h3>
      <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">Whoever uses the link first gets this list, and it shows them your name.</p>
      {canMake && (
        <form
          className="mt-2 flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            setMade(null)
            void act(async () => {
              const result = await api.makeLink(list.id, role, label.trim())
              setLinks(result.links)
              setMade(result.created)
              setLabel('')
              onMade()
            })
          }}
        >
          <label className="min-w-48 grow text-sm">
            Who is it for? (optional)
            <input className={field} maxLength={100} value={label} onChange={(event) => setLabel(event.target.value)} />
          </label>
          <label className="text-sm">
            They
            <select className={field} value={role} onChange={(event) => setRole(event.target.value === 'editor' ? 'editor' : 'viewer')}>
              <option value="viewer">Can view</option>
              <option value="editor">Can edit</option>
            </select>
          </label>
          <button type="submit" className={button} disabled={busy}>Make a link</button>
        </form>
      )}
      {problem && <div className="mt-2"><Notice tone="error">{problem}</Notice></div>}
      {made && (
        <div role="status" className="mt-2 rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-200">
          <p>Copy the link now; it is not shown again. It works for one person until {formatWhen(made.expiresAt)}.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input readOnly aria-label="Link to send" className={`${field} mt-0 min-w-48 grow font-mono text-xs`} value={made.url} onFocus={(event) => event.target.select()} />
            <CopyButton text={made.url} label="Copy link to send" />
            <button type="button" className={smallButton} onClick={() => setMade(null)}>Done</button>
          </div>
        </div>
      )}
      {links.length > 0 && (
        <ul className="mt-2 divide-y divide-slate-200 dark:divide-slate-800">
          {links.map((link) => (
            <li key={link.id} className="flex items-center justify-between gap-2 py-2 text-sm">
              <div className="min-w-0">
                <div className="truncate">{link.label ? `Link for ${link.label}` : 'Link'}</div>
                <div className="text-xs text-slate-600 dark:text-slate-400">{link.role === 'editor' ? 'can edit' : 'can view'} · works until {formatWhen(link.expiresAt)}</div>
              </div>
              <button
                type="button"
                className={`${smallButton} text-red-700 dark:text-red-400`}
                disabled={busy}
                aria-label={`Cancel ${link.label ? `the link for ${link.label}` : 'this link'}`}
                onClick={() => void act(async () => {
                  setLinks(await api.cancelLink(list.id, link.id))
                  setMade(null)
                  onMade()
                })}
              >
                <Trash2 className="size-3.5" aria-hidden />Cancel
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
