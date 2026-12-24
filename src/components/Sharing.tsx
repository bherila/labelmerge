import { Link2, Mail, Trash2, UserPlus } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { ApiError, type InvitationResult, type InviteAuthority, type ListDetail, type Member, type MembersChange, api } from '../lib/api'
import { ShareByLink } from './ShareByLink'
import { Notice, card, field, formatWhen, primaryButton, smallButton } from './ui'

export function CopyButton({ text, label }: { text: string, label: string }) {
  const [copied, setCopied] = useState(false)

  return (
    <button
      type="button"
      className={smallButton}
      onClick={() => void navigator.clipboard.writeText(text).then(() => {
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
      })}
    >
      <Link2 className="size-3.5" aria-hidden />{copied ? 'Copied' : label}
    </button>
  )
}

const REASONS: Record<NonNullable<InviteAuthority['reason']>, string> = {
  not_enabled: 'Inviting new people to labelmerge is not turned on.',
  not_permitted: 'Your account is not allowed to invite people to labelmerge.',
  allowance_spent: 'You have no invitations left.',
  unavailable: 'Invitations cannot be sent right now.',
}

/** What happened to the invitation just sent, with its link for the owner to pass on if needed. */
function InvitationOutcome({ email, result, onDismiss }: { email: string, result: InvitationResult, onDismiss: () => void }) {
  if ('error' in result) {
    return <Notice tone="warning">The list is shared with {email}, but no invitation was sent: {result.message}</Notice>
  }

  return (
    <div role="status" className="rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-200">
      <p>
        {result.emailSent
          ? `Invitation emailed to ${email}. `
          : `The invitation email to ${email} could not be sent, so send them this link yourself. `}
        It works once, only for that address, until {formatWhen(result.expiresAt)}.
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input readOnly aria-label={`Invitation link for ${email}`} className={`${field} mt-0 min-w-48 grow font-mono text-xs`} value={result.link} onFocus={(event) => event.target.select()} />
        <CopyButton text={result.link} label="Copy invitation link" />
        <button type="button" className={smallButton} onClick={onDismiss}>Done</button>
      </div>
    </div>
  )
}

/**
 * The owner's view of who has a list. Sharing never emails anyone; when the identity provider lets
 * this person invite, they can also have it email an invitation to labelmerge.
 */
export function Sharing({ list }: { list: ListDetail }) {
  const [members, setMembers] = useState<Member[]>(list.members ?? [])
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<Member['role']>('viewer')
  const [invite, setInvite] = useState(true)
  const [authority, setAuthority] = useState<InviteAuthority | null>(null)
  const [outcome, setOutcome] = useState<{ email: string, result: InvitationResult } | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => setMembers(list.members ?? []), [list.members])
  const link = `${window.location.origin}/lists/${list.id}`

  const loadAuthority = useCallback(() => {
    api.inviteAuthority().then(setAuthority, () => setAuthority(null))
  }, [])
  useEffect(loadAuthority, [loadAuthority])
  const canInvite = authority?.allowed === true

  async function act(action: () => Promise<Member[] | MembersChange>, invited?: string): Promise<boolean> {
    setBusy(true)
    setProblem(null)
    try {
      const result = await action()
      if (Array.isArray(result)) {
        setMembers(result)
      } else {
        setMembers(result.members)
        if (invited && result.invitation) {
          setOutcome({ email: invited, result: result.invitation })
          loadAuthority()
        }
      }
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
        The list appears for someone when they sign in with the address you add. {canInvite
          ? 'If they don’t use labelmerge yet, invite them: the sign-in service emails them a link to join.'
          : 'Send them the link yourself; nobody is emailed.'}
      </p>
      <form
        className="mt-3 flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          const shared = email.trim()
          setOutcome(null)
          // Clear the field only if it still holds the address just shared, not one typed since.
          void act(() => api.share(list.id, shared, role, canInvite && invite), shared).then((ok) => ok && setEmail((current) => current.trim() === shared ? '' : current))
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
        {canInvite && (
          <label className="flex w-full items-center gap-2 text-sm">
            <input type="checkbox" checked={invite} onChange={(event) => setInvite(event.target.checked)} />
            Email them an invitation to join labelmerge
            {authority.remaining !== null && (
              <span className="text-xs text-slate-600 dark:text-slate-400">
                ({authority.remaining} left{authority.expiresAt ? `, until ${formatWhen(authority.expiresAt)}` : ''})
              </span>
            )}
          </label>
        )}
        {authority?.available && !canInvite && authority.reason && (
          <p className="w-full text-xs text-slate-600 dark:text-slate-400">{REASONS[authority.reason]}</p>
        )}
      </form>
      {problem && <div className="mt-2"><Notice tone="error">{problem}</Notice></div>}
      {outcome && <div className="mt-2"><InvitationOutcome {...outcome} onDismiss={() => setOutcome(null)} /></div>}

      {(canInvite || (list.links?.length ?? 0) > 0) && <ShareByLink list={list} canMake={canInvite} onMade={loadAuthority} />}

      {members.length > 0 && (
        <>
          <ul className="mt-3 divide-y divide-slate-200 dark:divide-slate-800">
            {members.map((member) => {
              const expired = member.invitation !== null && new Date(member.invitation.expiresAt).getTime() < Date.now()
              const status = !member.pending
                ? 'has the list'
                : member.invitation === null
                  ? 'has not signed in yet'
                  : expired ? 'has not signed in yet · invitation expired' : `invited · link works until ${formatWhen(member.invitation.expiresAt)}`

              return (
                <li key={member.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <div className="min-w-0">
                    <div className="truncate">{member.name || member.email}</div>
                    <div className="truncate text-xs text-slate-600 dark:text-slate-400">
                      {member.name ? `${member.email} · ` : ''}{status}
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    {member.pending && (member.invitation ? authority?.canResend === true : canInvite) && (
                      <button
                        type="button"
                        className={smallButton}
                        disabled={busy}
                        aria-label={`${member.invitation ? 'Resend invitation to' : 'Invite'} ${member.email}`}
                        onClick={() => {
                          setOutcome(null)
                          void act(() => api.invite(list.id, member.id), member.email)
                        }}
                      >
                        <Mail className="size-3.5" aria-hidden />{member.invitation ? 'Resend' : 'Invite'}
                      </button>
                    )}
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
              )
            })}
          </ul>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input readOnly aria-label="Link to this list" className={`${field} mt-0 min-w-48 grow font-mono text-xs`} value={link} onFocus={(event) => event.target.select()} />
            <CopyButton text={link} label="Copy link" />
          </div>
        </>
      )}
    </section>
  )
}
