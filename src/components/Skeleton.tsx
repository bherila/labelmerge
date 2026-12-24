import { ArrowLeft } from 'lucide-react'
import { Link } from 'react-router'

import { DEFAULT_SETTINGS } from '../lib/layout'
import { PAGE_HEIGHT_INCHES, PAGE_WIDTH_INCHES, sheetFor } from '../lib/sheets'
import { card } from './ui'

/** A grey placeholder shape. Width and height come from the class names. */
export function Bone({ className = '' }: { className?: string }) {
  return <span aria-hidden className={`bone ${className}`} />
}

/** Announces the wait once to screen readers; the shapes inside are hidden from them. */
function Loading({ label, className = '', children }: { label: string, className?: string, children: React.ReactNode }) {
  return (
    <div role="status" aria-busy="true" className={`skeleton ${className}`}>
      <span className="sr-only">{label}</span>
      {children}
    </div>
  )
}

// Fixed, varied widths so the placeholders read as text rather than as a grid of bars.
const ROWS = [['w-40', 'w-56'], ['w-32', 'w-64'], ['w-48', 'w-44'], ['w-36', 'w-60']] as const

/** The rows of the Lists page while they load. */
export function ListRowsSkeleton() {
  return (
    <Loading label="Loading…" className={card}>
      <Bone className="h-4 w-24" />
      <ul className="mt-2 divide-y divide-slate-200 dark:divide-slate-800">
        {ROWS.map(([name, meta], index) => (
          <li key={index} className="flex items-center justify-between gap-3 py-3">
            <div className="flex flex-col gap-2">
              <Bone className={`h-4 ${name}`} />
              <Bone className={`h-3 ${meta} max-w-full`} />
            </div>
            <div className="hidden gap-2 sm:flex">
              <Bone className="h-6 w-16" />
              <Bone className="h-6 w-14" />
              <Bone className="h-6 w-16" />
            </div>
          </li>
        ))}
      </ul>
    </Loading>
  )
}

/** The whole Lists (or Single labels) page, for while the account is still loading. */
export function ListsPageSkeleton({ title = 'Lists' }: { title?: string }) {
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-6 sm:px-6">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">{title}</h1>
        <Bone className="h-9 w-28" />
      </div>
      <ListRowsSkeleton />
    </main>
  )
}

const ADDRESS_ROWS = [['w-32', 'w-48', 'w-40'], ['w-40', 'w-36', 'w-44'], ['w-28', 'w-52', 'w-36'], ['w-36', 'w-44', 'w-40'], ['w-44', 'w-40', 'w-32']] as const

/** An empty letter page with the default sheet's labels, the first few holding placeholder lines. */
function SheetSkeleton() {
  const spec = sheetFor(DEFAULT_SETTINGS.sheet)
  const percent = (inches: number, of: number) => `${(inches / of) * 100}%`
  const labels = []
  for (let row = 0; row < spec.rows; row += 1) {
    for (let column = 0; column < spec.columns; column += 1) {
      const index = row * spec.columns + column
      labels.push(
        <div
          key={index}
          className="absolute flex flex-col justify-center gap-[6%] rounded-md border border-dashed border-slate-300 px-[4%]"
          style={{
            left: percent(spec.leftMargin + column * spec.hPitch, PAGE_WIDTH_INCHES),
            top: percent(spec.topMargin + row * spec.vPitch, PAGE_HEIGHT_INCHES),
            width: percent(spec.labelWidth, PAGE_WIDTH_INCHES),
            height: percent(spec.labelHeight, PAGE_HEIGHT_INCHES),
          }}
        >
          {index < 6 && [70, 85, 60].map((width, line) => (
            <span key={line} className="bone h-[9%] bg-slate-200!" style={{ width: `${width - ((index * 7 + line * 11) % 20)}%` }} />
          ))}
        </div>,
      )
    }
  }

  return (
    <div className="mx-auto aspect-[8.5/11] w-full max-w-[816px] overflow-hidden rounded-sm bg-white shadow-md ring-1 ring-slate-300 dark:ring-slate-700">
      <div className="relative size-full">{labels}</div>
    </div>
  )
}

/** The list editor's layout while the list (or the account) loads. */
export function EditorSkeleton() {
  return (
    <main className="mx-auto grid max-w-7xl grid-cols-[minmax(0,1fr)] gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-4">
        <Link to="/lists" className="inline-flex items-center gap-1 self-start text-sm text-blue-700 hover:underline dark:text-blue-400">
          <ArrowLeft className="size-4" aria-hidden />All lists
        </Link>
        <Loading label="Loading the list…" className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Bone className="h-7 w-56 max-w-full" />
          <Bone className="h-3 w-72 max-w-full" />
          <div className="mt-1 flex gap-2">
            <Bone className="h-9 w-32" />
            <Bone className="h-9 w-24" />
          </div>
        </div>
        <Bone className="h-3 w-28" />
        <section className={card}>
          <div className="flex items-center justify-between">
            <Bone className="h-4 w-24" />
            <Bone className="h-8 w-32" />
          </div>
          <Bone className="mt-3 h-9 w-full" />
          <ul className="mt-2 divide-y divide-slate-200 dark:divide-slate-800">
            {ADDRESS_ROWS.map((lines, index) => (
              <li key={index} className="flex items-start gap-3 py-3">
                <Bone className="mt-0.5 size-4 shrink-0 rounded-sm" />
                <div className="flex grow flex-col gap-1.5">
                  {lines.map((width, line) => <Bone key={line} className={`h-3 ${width} max-w-full`} />)}
                </div>
              </li>
            ))}
          </ul>
        </section>
        <section className={card}>
          <Bone className="h-4 w-16" />
          <div className="mt-3 grid grid-cols-2 gap-3">
            {[0, 1, 2, 3].map((index) => (
              <div key={index} className="flex flex-col gap-1.5">
                <Bone className="h-3 w-20" />
                <Bone className="h-9 w-full" />
              </div>
            ))}
          </div>
        </section>
        </Loading>
      </div>
      <section aria-hidden className="skeleton lg:sticky lg:top-6 lg:self-start">
        <SheetSkeleton />
      </section>
    </main>
  )
}
