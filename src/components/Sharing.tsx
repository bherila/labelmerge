import { Link2, Trash2, UserPlus } from 'lucide-react'
import { useEffect, useState } from 'react'

import { ApiError, type ListDetail, type Member, api } from '../lib/api'
import { Notice, card, field, primaryButton, smallButton } from './ui'

/** The owner's view of who has a list. Nobody is emailed yet: the owner sends the link. */
export function Sharing({ list }: { list: ListDetail }) {
  const [members, setMembers] = useState<Member[]>(list.members ?? [])
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<Member['role']>('viewer')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => setMembers(list.members ?? []), [list.members])
  const link = `${window.location.origin}/lists/${list.id}`

  async function act(action: () => Promise<Member[]>): Promise<boolean> {
    setBusy(true)
    setProblem(null)
    try {
      setMembers(await action())
      return true
    } catch (cause) {
      setProblem(cause instanceof ApiError ? cause.message : 'That did not work. Please try again.')
      return false
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby="sharing-heading" className={card}>
      <h2 id="sharing-heading" className="text-sm font-semibold">Sharing</h2>
      <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
        Add someone’s email address, then send them the link yourself; nobody is emailed. The list appears for them when they sign in with that address.
      </p>
      <form
        className="mt-3 flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          const shared = email
          // Clear the field only if it still holds the address just shared, not one typed since.
          void act(() => api.share(list.id, shared, role)).then((ok) => ok && setEmail((current) => current === shared ? '' : current))
        }}
      >
        <label className="min-w-48 grow text-sm">
          Email address
          <input type="email" required className={field} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@example.com" />
        </label>
        <label className="text-sm">
          Access
          <select className={field} value={role} onChange={(event) => setRole(event.target.value === 'editor' ? 'editor' : 'viewer')}>
            <option value="viewer">Can view</option>
            <option value="editor">Can edit</option>
          </select>
        </label>
        <button type="submit" className={primaryButton} disabled={busy || email.trim() === ''}><UserPlus className="size-4" aria-hidden />Share</button>
      </form>
      {problem && <div className="mt-2"><Notice tone="error">{problem}</Notice></div>}

      {members.length > 0 && (
        <>
          <ul className="mt-3 divide-y divide-slate-200 dark:divide-slate-800">
            {members.map((member) => (
              <li key={member.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <div className="min-w-0">
                  <div className="truncate">{member.name || member.email}</div>
                  <div className="truncate text-xs text-slate-600 dark:text-slate-400">
                    {member.name ? `${member.email} · ` : ''}{member.pending ? 'has not signed in yet' : 'has the list'}
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <select
                    aria-label={`Access for ${member.email}`}
                    className={`${field} mt-0 w-auto py-1`}
                    value={member.role}
                    disabled={busy}
                    onChange={(event) => void act(() => api.setRole(list.id, member.id, event.target.value === 'editor' ? 'editor' : 'viewer'))}
                  >
                    <option value="viewer">Can view</option>
                    <option value="editor">Can edit</option>
                  </select>
                  <button type="button" className={`${smallButton} text-red-700 dark:text-red-400`} disabled={busy} aria-label={`Stop sharing with ${member.email}`} onClick={() => void act(() => api.unshare(list.id, member.id))}>
                    <Trash2 className="size-3.5" aria-hidden />
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input readOnly aria-label="Link to this list" className={`${field} mt-0 min-w-48 grow font-mono text-xs`} value={link} onFocus={(event) => event.target.select()} />
            <button
              type="button"
              className={smallButton}
              onClick={() => void navigator.clipboard.writeText(link).then(() => {
                setCopied(true)
                setTimeout(() => setCopied(false), 2000)
              })}
            >
              <Link2 className="size-3.5" aria-hidden />{copied ? 'Copied' : 'Copy link'}
            </button>
          </div>
        </>
      )}
    </section>
  )
}
