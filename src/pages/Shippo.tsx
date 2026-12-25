import { ArrowLeft, Download, PackageOpen, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, Navigate } from 'react-router'

import { Notice, button, card, dangerButton, field, primaryButton } from '../components/ui'
import { ApiError, type ShippoLabel, type ShippoMode, type ShippoPage, api } from '../lib/api'
import { useMe } from '../lib/me'
import { UploadedLabel, openFile } from './UploadLabel'

export function Shippo() {
  const { me } = useMe()
  return me?.shippoAvailable && me.user ? <Connection key={me.user.subject} /> : <Navigate to="/labels" replace />
}

function Connection() {
  const [mode, setMode] = useState<ShippoMode | null>(null)
  const [busy, setBusy] = useState(true)
  const [problem, setProblem] = useState('')
  const [page, setPage] = useState(1)
  const [results, setResults] = useState<ShippoPage | null>(null)
  const [opened, setOpened] = useState<Awaited<ReturnType<typeof openFile>> | null>(null)

  useEffect(() => {
    let active = true
    api.shippo().then(async (status) => {
      if (!active) return
      setMode(status.mode)
      if (status.mode) {
        const first = await api.shippoLabels(1)
        if (active) setResults(first)
      }
    }).catch((cause: unknown) => {
      if (active) setProblem(cause instanceof ApiError ? cause.message : 'Unable to load Shippo.')
    }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [])

  async function run(action: () => Promise<void>) {
    setProblem('')
    setBusy(true)
    try {
      await action()
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : 'Unable to reach Shippo.')
    } finally {
      setBusy(false)
    }
  }

  function load(next: number) {
    void run(async () => {
      const result = await api.shippoLabels(next)
      setResults(result)
      setPage(next)
    })
  }

  async function open(label: ShippoLabel) {
    const response = await fetch(`/api/shippo/labels/${label.id}`)
    if (!response.ok) {
      const body = await response.json().catch(() => ({}))
      throw new Error(body.message || 'This file is unavailable.')
    }
    if (!label.format || response.headers.get('X-Label-Format') !== label.format) throw new Error('The label format changed. Refresh the list.')
    const name = `Shippo ${label.date ?? 'label'} ${label.id.slice(-6)}.${label.format}`
    const blob = await response.blob()
    if (label.format === 'zpl') {
      const start = await openFile(new File([blob], name))
      setOpened({ ...start, fromShippo: true, design: { ...start.design, leaveOut: true } })
    } else {
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = name
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
    }
  }

  if (opened) return <UploadedLabel start={opened} picker={
    <button className={`${button} self-start`} onClick={() => {
      if (window.confirm('Close this copy without saving it?')) setOpened(null)
    }}>Back to Shippo</button>
  } />

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-5 px-4 py-6 sm:px-6">
      <Link to="/labels" className="inline-flex items-center gap-1 self-start text-sm hover:underline"><ArrowLeft className="size-4" />Single labels</Link>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Shippo</h1>
        {mode && <span className="text-sm font-medium">{mode === 'test' ? 'Test account' : 'Live account'} · Read only</span>}
      </div>
      <section className={card} aria-label="Connection settings">
        <h2 className="font-semibold">Personal connection</h2>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">Use a dedicated key from your Shippo API settings. A live key can buy postage. Labelmerge uses it only to read your labels and stores it encrypted. Disconnecting removes the saved key here. Revoke it in Shippo to disable it everywhere.</p>
        <form method="post" className="mt-4 flex flex-wrap items-end gap-2" autoComplete="off" onSubmit={(event) => {
          event.preventDefault()
          const input = event.currentTarget.elements.namedItem('token') as HTMLInputElement
          const token = input.value
          input.value = ''
          void run(async () => {
            const result = await api.connectShippo(token)
            setMode(result.mode)
            setPage(1)
            setResults(result)
          })
        }}>
          <label className="min-w-0 grow text-sm">Shippo API key
            <input type="password" name="token" className={field} required autoComplete="new-password" spellCheck={false} disabled={busy} />
          </label>
          <button disabled={busy} className={primaryButton}>{mode ? 'Replace key' : 'Connect Shippo'}</button>
          {mode && <button disabled={busy} className={dangerButton} type="button" onClick={() => {
            if (window.confirm('Remove the saved key? Private label copies stay in your account.')) void run(async () => {
              await api.disconnectShippo()
              setResults(null)
              setMode(null)
            })
          }}>Disconnect</button>}
        </form>
      </section>
      {problem && <Notice tone="error">{problem}</Notice>}
      {busy && <p role="status" className="text-sm">Loading Shippo…</p>}
      {mode && <section aria-label="Shippo labels" className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">Purchased labels</h2>
          <button className={button} disabled={busy} onClick={() => load(page)}><RefreshCw className="size-4" />Refresh</button>
        </div>
        <p className="text-sm text-slate-600 dark:text-slate-400">Open ZPL files to preview and save a private copy. PDF and PNG files download in their original format. Older files may have expired.</p>
        {results && (results.labels.length === 0 ? <Notice tone="info">No successful labels on this page.</Notice> :
          <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white px-4 dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
            {results.labels.map((label) => <li key={label.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div className="min-w-0 text-sm">
                <p className="break-all font-medium">{label.tracking || `Label ${label.id.slice(-6)}`}</p>
                <p className="text-slate-600 dark:text-slate-400">{label.date}</p>
              </div>
              {label.format ? <button className={button} disabled={busy} onClick={() => void run(() => open(label))}>
                {label.format === 'zpl' ? <><PackageOpen className="size-4" />Open ZPL</> : <><Download className="size-4" />Download {label.format.toUpperCase()}</>}
              </button> : <span className="text-sm">File unavailable</span>}
            </li>)}
          </ul>)}
        {results && (page > 1 || results.hasNext) && <div className="flex items-center justify-between gap-2 text-sm">
          <button disabled={busy || page <= 1} className={button} onClick={() => load(page - 1)}>Previous</button>
          Page {page}
          <button disabled={busy || !results.hasNext} className={button} onClick={() => load(page + 1)}>Next</button>
        </div>}
      </section>}
    </main>
  )
}
