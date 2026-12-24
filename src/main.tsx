import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Navigate, createBrowserRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'

import { Shell } from './components/Shell'
import { EditorSkeleton, ListsPageSkeleton } from './components/Skeleton'
import { MeProvider, signInHref, useMe } from './lib/me'
import { Join } from './pages/Join'
import { ListEditor } from './pages/ListEditor'
import { Lists } from './pages/Lists'
import { QuickLabels } from './pages/QuickLabels'
import './styles.css'

/** List pages need an account; send people to sign in and back here afterwards. */
function SignedIn({ children, fallback }: { children: React.ReactNode, fallback: React.ReactNode }) {
  const { me, problem } = useMe()
  if (problem) {
    // The provider is down: sending people to sign in would only loop back here.
    return <main className="mx-auto max-w-3xl px-4 py-6 text-sm sm:px-6">Lists are unavailable until the sign-in service is back.</main>
  }
  if (!me) {
    return fallback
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

// A data router, so the list editor can hold navigation while changes are still unsaved.
const router = createBrowserRouter([
  {
    element: <Shell />,
    children: [
      { index: true, element: <QuickLabels /> },
      { path: 'lists', element: <SignedIn fallback={<ListsPageSkeleton />}><Lists /></SignedIn> },
      { path: 'lists/:id', element: <SignedIn fallback={<EditorSkeleton />}><ListEditor /></SignedIn> },
      { path: 'join/:code', element: <Join /> },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
])

const root = document.getElementById('root')
if (root) {
  createRoot(root).render(
    <StrictMode>
      <MeProvider>
        <RouterProvider router={router} />
      </MeProvider>
    </StrictMode>,
  )
}
