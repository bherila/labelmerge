import { useEffect, useMemo, useRef, useState } from 'react'

import { PREVIEW_FONT_FAMILY, measureInBrowser } from '../lib/browser'
import { type Job, pagesOf, placeLabel } from '../lib/layout'
import { useDensity } from '../lib/printer'
import { type SheetSpec, labelsPerPage } from '../lib/sheets'
import { addressZpl } from '../lib/zpl'
import { ZplCanvas } from './ZplCanvas'

export const PX = 96
const MAX_PREVIEW_PAGES = 3

export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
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
  return job.spec.thermal ? <ThermalPreview job={job} /> : <SheetPreview job={job} />
}

/** Drawn from the ZPL itself, so what shows here is what the printer is sent. */
function ThermalPreview({ job }: { job: Job }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [density] = useDensity()
  const { pageWidth, pageHeight } = job.spec
  const scale = width > 0 ? Math.min(1, width / (pageWidth * PX)) : 1
  const labels = useMemo(() => (job.slots.length > 0 ? job.slots.slice(0, MAX_PREVIEW_PAGES) : [[]])
    .map((lines) => addressZpl(lines ?? [], job, density, measureInBrowser).zpl), [job, density])
  const more = job.labelCount - labels.length

  return (
    <div ref={ref} className="w-full overflow-hidden p-px">
      {labels.map((zpl, index) => (
        <figure key={index} className="mb-6">
          <div className="relative mx-auto overflow-hidden rounded-md bg-white shadow-md ring-1 ring-slate-300 dark:ring-slate-700" style={{ width: pageWidth * PX * scale, height: pageHeight * PX * scale }}>
            <ZplCanvas zpl={zpl} density={density} label={`Preview of label ${index + 1}`} />
          </div>
          <figcaption className="mt-1 text-center text-xs text-slate-500 dark:text-slate-400">
            {job.labelCount === 0 ? 'Paste addresses to see them here.' : `Label ${index + 1} of ${job.labelCount.toLocaleString('en-US')}`}
          </figcaption>
        </figure>
      ))}
      <p className="text-center text-xs text-slate-500 dark:text-slate-400">
        {more > 0 && `${more.toLocaleString('en-US')} more in the file. `}
        This shows the ZPL. Your printer’s own font may look slightly different.
      </p>
    </div>
  )
}

function SheetPreview({ job }: { job: Job }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const scale = width > 0 ? Math.min(1, width / (job.spec.pageWidth * PX)) : 0.5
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
          <ScaledPage scale={scale} spec={job.spec}>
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

function ScaledPage({ scale, spec, children }: { scale: number, spec: SheetSpec, children: React.ReactNode }) {
  const width = spec.pageWidth * PX
  const height = spec.pageHeight * PX

  return (
    <div className="mx-auto overflow-hidden rounded-sm shadow-md ring-1 ring-slate-300 dark:ring-slate-700" style={{ width: width * scale, height: height * scale }}>
      <div className="relative origin-top-left bg-white" style={{ width, height, transform: `scale(${scale})` }}>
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
          className={`absolute border border-dashed border-slate-300 ${spec.shape ? 'rounded-full' : 'rounded-md'}`}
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
      <ScaledPage scale={scale} spec={job.spec}>
        <SheetOutlines job={job} />
      </ScaledPage>
      <figcaption className="mt-1 text-center text-xs text-slate-500 dark:text-slate-400">Paste addresses to see them here.</figcaption>
    </figure>
  )
}
