import { useEffect, useMemo, useRef, useState } from 'react'

import { PREVIEW_FONT_FAMILY, measureInBrowser } from '../lib/browser'
import { type Job, pagesOf, placeLabel } from '../lib/layout'
import { PAGE_HEIGHT_INCHES, PAGE_WIDTH_INCHES, labelsPerPage } from '../lib/sheets'

const PX = 96
const MAX_PREVIEW_PAGES = 3

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const element = ref.current
    if (!element) {
      return
    }
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0))
    observer.observe(element)

    return () => observer.disconnect()
  }, [])

  return [ref, width]
}

export function Preview({ job }: { job: Job }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const scale = width > 0 ? Math.min(1, width / (PAGE_WIDTH_INCHES * PX)) : 0.5
  const pages = useMemo(() => pagesOf(job), [job])
  const perPage = labelsPerPage(job.spec)
  const shown = pages.slice(0, MAX_PREVIEW_PAGES)

  return (
    <div ref={ref} className="w-full overflow-hidden">
      {pages.length === 0 && (
        <EmptyPage scale={scale} job={job} />
      )}
      {shown.map((page, pageIndex) => (
        <figure key={pageIndex} className="mb-6">
          <ScaledPage scale={scale}>
            <SheetOutlines job={job} />
            {page.map((lines, index) => {
              if (!lines || lines.length === 0) {
                return null
              }
              const placed = placeLabel(lines, pageIndex * perPage + index, job, measureInBrowser)

              return placed.lines.map((line, lineIndex) => (
                <div
                  key={`${index}-${lineIndex}`}
                  className={`absolute whitespace-pre text-black ${line.bold ? 'font-bold' : ''}`}
                  style={{
                    left: line.left * PX,
                    top: line.top * PX,
                    height: placed.lineHeight * PX,
                    lineHeight: `${placed.lineHeight * PX}px`,
                    fontSize: (line.size * PX) / 72,
                    fontFamily: PREVIEW_FONT_FAMILY,
                  }}
                >
                  {line.text}
                </div>
              ))
            })}
          </ScaledPage>
          <figcaption className="mt-1 text-center text-xs text-slate-500 dark:text-slate-400">
            Page {pageIndex + 1} of {pages.length}
          </figcaption>
        </figure>
      ))}
      {pages.length > shown.length && (
        <p className="text-center text-sm text-slate-500 dark:text-slate-400">
          {pages.length - shown.length} more {pages.length - shown.length === 1 ? 'page' : 'pages'} in the PDF.
        </p>
      )}
    </div>
  )
}

function ScaledPage({ scale, children }: { scale: number, children: React.ReactNode }) {
  return (
    <div className="mx-auto overflow-hidden rounded-sm shadow-md ring-1 ring-slate-300 dark:ring-slate-700" style={{ width: PAGE_WIDTH_INCHES * PX * scale, height: PAGE_HEIGHT_INCHES * PX * scale }}>
      <div className="relative origin-top-left bg-white" style={{ width: PAGE_WIDTH_INCHES * PX, height: PAGE_HEIGHT_INCHES * PX, transform: `scale(${scale})` }}>
        {children}
      </div>
    </div>
  )
}

function SheetOutlines({ job }: { job: Job }) {
  const { spec } = job
  const cells = []
  for (let row = 0; row < spec.rows; row += 1) {
    for (let column = 0; column < spec.columns; column += 1) {
      cells.push(
        <div
          key={`${row}-${column}`}
          className="absolute rounded-md border border-dashed border-slate-300"
          style={{ left: (spec.leftMargin + column * spec.hPitch) * PX, top: (spec.topMargin + row * spec.vPitch) * PX, width: spec.labelWidth * PX, height: spec.labelHeight * PX }}
        />,
      )
    }
  }

  return cells
}

function EmptyPage({ scale, job }: { scale: number, job: Job }) {
  return (
    <figure>
      <ScaledPage scale={scale}>
        <SheetOutlines job={job} />
      </ScaledPage>
      <figcaption className="mt-1 text-center text-xs text-slate-500 dark:text-slate-400">Paste addresses to see them here.</figcaption>
    </figure>
  )
}
