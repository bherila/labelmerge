import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Navigate, createBrowserRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'

import { Shell } from './components/Shell'
import { EditorSkeleton, ListsPageSkeleton } from './components/Skeleton'
import { MeProvider, signInHref, useMe } from './lib/me'
import { Home } from './pages/Home'
import { Join } from './pages/Join'
import { LabelEditor } from './pages/LabelEditor'
import { Labels } from './pages/Labels'
import { ListEditor } from './pages/ListEditor'
import { Lists } from './pages/Lists'
import { QuickLabels } from './pages/QuickLabels'
import { Shippo } from './pages/Shippo'
import { UploadLabel } from './pages/UploadLabel'
import './styles.css'

/** Saved lists and labels need an account; send people to sign in and back here afterwards. */
function SignedIn({ children, fallback }: { children: React.ReactNode, fallback: React.ReactNode }) {
  const { me, problem } = useMe()
  if (problem) {
    // The provider is down: sending people to sign in would only loop back here.
    return <main className="mx-auto max-w-3xl px-4 py-6 text-sm sm:px-6">Saved lists and labels are unavailable until the sign-in service is back.</main>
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
      { index: true, element: <Home /> },
      { path: 'quick', element: <QuickLabels /> },
      { path: 'lists', element: <SignedIn fallback={<ListsPageSkeleton />}><Lists /></SignedIn> },
      { path: 'lists/:id', element: <SignedIn fallback={<EditorSkeleton />}><ListEditor /></SignedIn> },
      { path: 'labels', element: <SignedIn fallback={<ListsPageSkeleton title="Single labels" />}><Labels /></SignedIn> },
      { path: 'settings/shippo', element: <SignedIn fallback={<ListsPageSkeleton title="Shippo" />}><Shippo /></SignedIn> },
      { path: 'labels/new', element: <LabelEditor /> },
      { path: 'labels/upload', element: <UploadLabel /> },
      { path: 'labels/:id', element: <SignedIn fallback={<ListsPageSkeleton title="Single labels" />}><LabelEditor /></SignedIn> },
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
