import { ArrowLeft, Save } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useBlocker, useNavigate } from 'react-router'

import { ApiError, type SavedLabel, api } from '../lib/api'
import { MAX_NAME_LENGTH } from '../lib/entries'
import { signInHref, useMe } from '../lib/me'
import { type SavedDesign, parseSaved } from '../lib/upload'
import { Notice, button, card, field, primaryButton } from './ui'

/** Holds an unsaved label across the trip to sign in, in this tab only. */
const SIGN_IN_KEY = 'labelmerge.label.signin'

export interface Restored {
  name: string
  design: SavedDesign
}

function fromSignIn(): Restored | null {
  try {
    const stored = JSON.parse(sessionStorage.getItem(SIGN_IN_KEY) ?? 'null') as { name?: unknown, design?: unknown } | null
    const design = parseSaved(stored?.design)

    return design && { name: typeof stored?.name === 'string' ? stored.name : '', design }
  } catch {
    return null
  }
}

/** What was on this page before the person left it to sign in, given once. */
export function useRestored(): Restored | null {
  const [restored] = useState(fromSignIn)
  useEffect(() => {
    try {
      sessionStorage.removeItem(SIGN_IN_KEY)
    } catch {
      // Storage is off, so there was nothing to restore either.
    }
  }, [])

  return restored
}

export function BackLink() {
  return (
    <Link to="/labels" className="inline-flex items-center gap-1 self-start text-sm text-blue-700 hover:underline dark:text-blue-400">
      <ArrowLeft className="size-4" aria-hidden />All labels
    </Link>
  )
}

/**
 * The name, saving and "not saved yet" side of a label page. `initial` is the design that counts as
 * unchanged; `keep` is whether leaving with changes would lose work, and so asks first.
 */
export function useLabelSaving({ label, design, initial, startName, keep = true, pendingEdit = false }: {
  label?: SavedLabel
  design: SavedDesign
  initial: SavedDesign | null
  startName: string
  keep?: boolean
  pendingEdit?: boolean
}) {
  const { me } = useMe()
  const navigate = useNavigate()
  const [name, setName] = useState(startName)
  const [saved, setSaved] = useState({ name: label?.name ?? '', design: initial, version: label?.version ?? 0 })
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const leaving = useRef(false)
  const dirty = pendingEdit || design !== saved.design || name !== saved.name
  const hold = dirty && keep

  useEffect(() => {
    if (!hold) {
      return
    }
    const warn = (event: BeforeUnloadEvent) => {
      if (!leaving.current) {
        event.preventDefault()
      }
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [hold])

  const blocker = useBlocker(({ currentLocation, nextLocation }) => hold && !leaving.current && currentLocation.pathname !== nextLocation.pathname)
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
    const created = await api.createLabel({ name, design }, me?.user?.subject)
    leaving.current = true
    await navigate(`/labels/${created.id}`, { replace: !asNew })
  }, 'Could not save the label.')

  function signIn() {
    try {
      sessionStorage.setItem(SIGN_IN_KEY, JSON.stringify({ name, design }))
      leaving.current = true
    } catch {
      // The browser asks before leaving instead.
    }
  }

  return { existing: label !== undefined, name, setName, busy, problem, conflict, dirty, run, save, signIn }
}

/** `blocked` says why this label cannot be saved, when it cannot. `returnTo` is the page that restores it after signing in. */
export function SaveLabelForm({ saving, returnTo, blocked = null }: { saving: ReturnType<typeof useLabelSaving>, returnTo: string, blocked?: string | null }) {
  const { me } = useMe()
  const { existing, name, setName, busy, problem, conflict, dirty, save, signIn } = saving

  return (
    <>
      <form
        className={`${card} flex flex-wrap items-end gap-2`}
        onSubmit={(event) => {
          event.preventDefault()
          if (!busy && blocked === null) void save(false)
        }}
      >
        <label className="min-w-0 grow text-sm">
          Label name
          <input className={field} maxLength={MAX_NAME_LENGTH} value={name} placeholder="Garage box 1" onChange={(event) => setName(event.target.value)} />
        </label>
        {me?.user && (
          <button type="submit" className={primaryButton} disabled={busy || !dirty || name.trim() === '' || blocked !== null}>
            <Save className="size-4" aria-hidden />Save
          </button>
        )}
        {me && !me.user && me.signInAvailable && !blocked && <a href={signInHref(returnTo)} className={button} onClick={signIn}><Save className="size-4" aria-hidden />Sign in to save this label</a>}
        <p role="status" className="basis-full text-xs text-slate-600 dark:text-slate-400">
          {!me?.user ? 'This label stays in this tab. Nothing is sent anywhere.'
            : dirty ? (name.trim() === '' ? 'Not saved. Give the label a name to save it.' : 'Changes not saved.')
            : existing ? 'Saved to your account.' : ''}
          {blocked && ` ${blocked}`}
        </p>
      </form>
      {problem && (
        <div className="flex flex-col items-start gap-2">
          <Notice tone="error">{problem}</Notice>
          {conflict && <button type="button" className={button} disabled={busy || blocked !== null} onClick={() => void save(true)}>Save mine as a new label</button>}
        </div>
      )}
    </>
  )
}
