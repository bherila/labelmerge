import { AppSwitcher, type AppSwitcherConfig, type AuthButtonComponentProps } from 'bwh-auth'
import { LogIn, LogOut } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet } from 'react-router'

import { api } from '../lib/api'
import { signInHref, useMe } from '../lib/me'
import { Mark } from './Illustrations'
import { Bone } from './Skeleton'
import { ToolboxLink } from './ToolboxLink'
import { Notice } from './ui'

const SIGN_IN_MESSAGES: Record<string, string> = {
  expired: 'Sign-in took too long. Please try again.',
  denied: 'Sign-in was cancelled.',
  failed: 'Sign-in did not complete. Please try again.',
}

export function Shell() {
  const { me, problem } = useMe()
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    const url = new URL(window.location.href)
    const signin = url.searchParams.get('signin')
    if (signin !== null) {
      setNotice(SIGN_IN_MESSAGES[signin] ?? SIGN_IN_MESSAGES.failed ?? null)
      url.searchParams.delete('signin')
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
    }
  }, [])

  const tab = ({ isActive }: { isActive: boolean }) =>
    `rounded-md px-3 py-1.5 text-sm font-medium ${isActive ? 'bg-slate-200 dark:bg-slate-800' : 'hover:bg-slate-100 dark:hover:bg-slate-800'}`

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <header className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex flex-wrap items-center gap-4">
            <div>
              <div className="flex items-center gap-4">
                <Link to="/" className="inline-flex items-center gap-2 text-lg font-semibold"><Mark className="size-6" />labelmerge</Link>
                <ToolboxLink />
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-400">Labels for Avery sheets and thermal printers, made in your browser.</p>
            </div>
            {me && (
              <nav aria-label="Main" className="flex gap-1">
                <NavLink to="/quick" className={tab}>Quick labels</NavLink>
                <NavLink to={me.user ? '/labels' : '/labels/new'} className={tab}>Single labels</NavLink>
                {me.user && <NavLink to="/lists" className={tab}>Lists</NavLink>}
              </nav>
            )}
          </div>
          <Account />
        </div>
      </header>
      <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 pt-4 empty:hidden sm:px-6">
        {notice && <Notice>{notice}</Notice>}
        {problem && <Notice>{problem}</Notice>}
      </div>
      <Outlet />
    </div>
  )
}

function SwitcherButton({ variant: _variant, size: _size, ...props }: AuthButtonComponentProps) {
  return (
    <button {...props} className="inline-flex size-10 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 focus-visible:ring-2 dark:text-slate-200 dark:hover:bg-slate-800" />
  )
}

function Switcher({ config }: { config: AppSwitcherConfig }) {
  const [artwork, setArtwork] = useState(config.artwork)
  const nextLookup = useRef(0)

  // Load on first interaction. Links work immediately, including during a provider outage.
  function loadArtwork() {
    if (!Array.isArray(config.applications) || !config.applications.length || Date.now() < nextLookup.current) return
    nextLookup.current = Date.now() + 30_000
    api.applicationArtwork().then(result => setArtwork(result.artwork)).catch(() => {})
  }

  return (
    <div className="contents" onFocusCapture={loadArtwork} onClickCapture={loadArtwork}>
      <AppSwitcher components={{ Button: SwitcherButton }} config={{ ...config, artwork }} />
    </div>
  )
}

function Account() {
  const { me } = useMe()
  if (!me) {
    return <Bone className="h-8 w-40" />
  }
  if (!me.signInAvailable) {
    return null
  }
  const outline = 'inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800'
  if (!me.user) {
    return (
      <a href={signInHref()} className={outline}>
        <LogIn className="size-4" aria-hidden />
        Sign in to save
      </a>
    )
  }

  return (
    <div className="ml-auto flex min-w-0 items-center gap-2 text-sm">
      <span className="truncate text-slate-700 dark:text-slate-300" title={me.user.email}>{me.user.name || me.user.email}</span>
      {me.shippoAvailable && <Link className={outline} to="/settings/shippo">Shippo</Link>}
      <form method="post" action="/auth/logout" className="shrink-0">
        <button type="submit" className={outline}>
          <LogOut className="size-4" aria-hidden />
          Sign out
        </button>
      </form>
      {me.switcher && <Switcher key={me.user.subject} config={me.switcher} />}
    </div>
  )
}
