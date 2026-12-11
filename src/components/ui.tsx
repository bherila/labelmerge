/** Shared class names, so every page's controls look the same. */
export const field = 'mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950'
export const card = 'rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900'
const buttonBase = 'inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50'
export const primaryButton = `${buttonBase} bg-blue-700 text-white hover:bg-blue-800`
export const button = `${buttonBase} border border-slate-300 bg-white hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800`
export const dangerButton = `${button} text-red-700 dark:text-red-400`
export const smallButton = 'inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-slate-800'

export function Notice({ tone = 'warning', children }: { tone?: 'warning' | 'error' | 'info', children: React.ReactNode }) {
  const tones = {
    warning: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200',
    error: 'border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-200',
    info: 'border-blue-200 bg-blue-50 text-blue-900 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-200',
  }

  return <p role={tone === 'info' ? 'status' : 'alert'} className={`rounded-md border p-3 text-sm ${tones[tone]}`}>{children}</p>
}

export function formatWhen(iso: string): string {
  const date = new Date(iso)
  const days = (Date.now() - date.getTime()) / 86_400_000
  if (days < 1 && date.getDate() === new Date().getDate()) {
    return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  }

  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(days > 300 ? { year: 'numeric' } : {}) })
}
