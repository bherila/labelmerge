import { createContext, useContext, useEffect, useState } from 'react'

import { ApiError, type Me, api } from './api'
import { signInReturnPath } from './signIn'

interface MeState {
  me: Me | null
  /** Set when the identity provider cannot be reached; the tool still works signed out. */
  problem: string | null
}

const MeContext = createContext<MeState>({ me: null, problem: null })

export function MeProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<MeState>({ me: null, problem: null })

  useEffect(() => {
    api.me()
      .then((me) => setState({ me, problem: null }))
      .catch((cause: unknown) => setState({
        me: { signInAvailable: true, user: null },
        problem: cause instanceof ApiError && cause.code === 'provider_unavailable'
          ? 'The sign-in service cannot be reached right now, so saved lists are unavailable. Everything else works.'
          : null,
      }))
  }, [])

  return <MeContext value={state}>{children}</MeContext>
}

export function useMe(): MeState {
  return useContext(MeContext)
}

export function signInHref(returnTo: string = signInReturnPath(window.location)): string {
  return `/auth/login?return=${encodeURIComponent(returnTo)}`
}
