import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { Notice, button, primaryButton } from '../components/ui'
import { ApiError, api } from '../lib/api'
import { signInHref, useMe } from '../lib/me'

/** Where a link an owner sent leads. Opening it uses nothing; joining does. */
export function Join() {
  const { code = '' } = useParams()
  const { me } = useMe()
  const navigate = useNavigate()
  const [info, setInfo] = useState<{ list: string, inviter: string | null, signUpUrl: string } | null>(null)
  const [ended, setEnded] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  function fail(cause: unknown) {
    if (cause instanceof ApiError && cause.code === 'link_ended') {
      setEnded(true)
    } else {
      setProblem(cause instanceof ApiError ? cause.message : 'That did not work. Please try again.')
    }
  }

  useEffect(() => {
    let current = true
    api.joinInfo(code).then((found) => current && setInfo(found), (cause: unknown) => current && fail(cause))
    return () => { current = false }
  }, [code])

  if (ended) {
    return (
      <main className="mx-auto max-w-md px-4 py-12">
        <h1 className="text-2xl font-semibold">This link has ended</h1>
        <p className="mt-2 text-sm">Someone already used it, or it was cancelled or is too old. Ask the person who sent it for a new one.</p>
        <Link to={me?.user ? '/lists' : '/quick'} className={`${button} mt-6`}>{me?.user ? 'Your lists' : 'Make labels'}</Link>
      </main>
    )
  }

  return (
    <main className="mx-auto max-w-md px-4 py-12" aria-busy={!info && !problem}>
      {info && <h1 className="text-2xl font-semibold break-words">{info.inviter ?? 'Someone'} invited you to “{info.list}”</h1>}
      {problem && <div className="mt-3"><Notice tone="error">{problem}</Notice></div>}
      {info && me?.user && (
        <>
          <p className="mt-2 text-sm">You will join as {me.user.name || me.user.email}.</p>
          <button
            type="button"
            className={`${primaryButton} mt-6`}
            disabled={busy}
            onClick={() => {
              setBusy(true)
              setProblem(null)
              api.join(code).then((id) => navigate(`/lists/${id}`, { replace: true }), fail).finally(() => setBusy(false))
            }}
          >
            Join this list
          </button>
        </>
      )}
      {info && me && !me.user && (
        <>
          <p className="mt-2 text-sm">The link works for one person. New to labelmerge? You will set up how you sign in, then come back to the list.</p>
          <div className="mt-6 flex flex-wrap gap-3">
            <a className={primaryButton} href={info.signUpUrl} rel="noreferrer">I’m new to labelmerge</a>
            <a className={button} href={signInHref()}>I have an account</a>
          </div>
        </>
      )}
    </main>
  )
}
