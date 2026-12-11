import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router'

import { Shell } from './components/Shell'
import { MeProvider, signInHref, useMe } from './lib/me'
import { ListEditor } from './pages/ListEditor'
import { Lists } from './pages/Lists'
import { QuickLabels } from './pages/QuickLabels'
import './styles.css'

/** List pages need an account; send people to sign in and back here afterwards. */
function SignedIn({ children }: { children: React.ReactNode }) {
  const { me, problem } = useMe()
  if (problem) {
    // The provider is down: sending people to sign in would only loop back here.
    return <main className="mx-auto max-w-3xl px-4 py-6 text-sm sm:px-6">Lists are unavailable until the sign-in service is back.</main>
  }
  if (!me) {
    return <main className="mx-auto max-w-3xl px-4 py-6 text-sm text-slate-600 sm:px-6">Loading…</main>
  }
  if (!me.user) {
    if (me.signInAvailable) {
      window.location.assign(signInHref())
      return null
    }
    return <Navigate to="/" replace />
  }

  return children
}

const root = document.getElementById('root')
if (root) {
  createRoot(root).render(
    <StrictMode>
      <MeProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<Shell />}>
              <Route index element={<QuickLabels />} />
              <Route path="lists" element={<SignedIn><Lists /></SignedIn>} />
              <Route path="lists/:id" element={<SignedIn><ListEditor /></SignedIn>} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </MeProvider>
    </StrictMode>,
  )
}
