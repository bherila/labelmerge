import { useRef, useState } from 'react'

import { SHEETS, findTemplates, type SheetSpec, describeSheet, isA4, labelsPerPage } from '../lib/sheets'
import { field } from './ui'

/** The first `used` labels, left to right from the top, are gray. */
export function SheetDiagram({ spec, used = 0, size = 'h-20 w-16' }: { spec: SheetSpec, used?: number, size?: string }) {
  return (
    <svg aria-hidden viewBox={`0 0 ${spec.pageWidth} ${spec.pageHeight}`} className={`${size} shrink-0`}>
      <rect width={spec.pageWidth} height={spec.pageHeight} fill="white" stroke="#94a3b8" strokeWidth=".08" />
      {Array.from({ length: labelsPerPage(spec) }, (_, i) => (
        <rect key={i} x={spec.leftMargin + i % spec.columns * spec.hPitch} y={spec.topMargin + Math.floor(i / spec.columns) * spec.vPitch}
          width={spec.labelWidth} height={spec.labelHeight} rx={spec.shape ? spec.labelWidth / 2 : 0.08} strokeWidth=".05" {...i < used ? { 'data-used': true, fill: '#64748b', stroke: '#334155' } : { fill: '#dbeafe', stroke: '#2563eb' }} />
      ))}
    </svg>
  )
}

export function SheetPicker({ value, onChange, disabled, thermal = false }: {
  value: string, onChange: (sheet: string) => void, disabled?: boolean, thermal?: boolean
}) {
  const [search, setSearch] = useState('')
  const details = useRef<HTMLDetailsElement>(null)
  const [open, setOpen] = useState(false)
  const matches = open ? findTemplates(search) : []
  const options = (belongs: (spec: SheetSpec) => boolean) => Object.entries(SHEETS).filter(([, option]) => belongs(option))
    .map(([sheet]) => <option key={sheet} value={sheet}>{describeSheet(sheet)}</option>)

  return (
    <div className="min-w-0 text-sm sm:col-span-2">
      <label>
        Labels
        <select className={field} disabled={disabled} value={value} onChange={(event) => onChange(event.target.value)}>
          {!value && <option value="" disabled>Custom sheet</option>}
          <optgroup label="Avery sheets, US Letter">{options((spec) => !spec.thermal && !isA4(spec) && !spec.shape)}</optgroup>
          <optgroup label="Avery round labels, US Letter">{options((spec) => !isA4(spec) && !!spec.shape)}</optgroup>
          <optgroup label="Avery sheets, A4 (210 × 297 mm)">{options((spec) => isA4(spec) && !spec.shape)}</optgroup>
          <optgroup label="Avery round labels, A4 (210 × 297 mm)">{options((spec) => isA4(spec) && !!spec.shape)}</optgroup>
          {thermal && <optgroup label="Thermal label printer">{options((spec) => spec.thermal)}</optgroup>}
        </select>
      </label>
      {!disabled && (
        <details className="mt-2" ref={details} onToggle={(event) => setOpen(event.currentTarget.open)}>
          <summary className="cursor-pointer text-blue-700 dark:text-blue-400">Find an Avery template</summary>
          <input className={field} type="search" aria-label="Search templates" placeholder="Product number, size or use, e.g. 8167, 2 × 4, A4, round"
            value={search} onChange={(event) => setSearch(event.target.value)} />
          <div className="mt-2 grid max-h-72 gap-1 overflow-y-auto">
            {matches.length === 0 && <p className="p-2">No matching templates. Try another number or size.</p>}
            {matches.map(({ sheet, spec, purpose }) => (
              <button type="button" key={sheet} className="flex items-center gap-3 rounded-md border border-slate-200 p-2 text-left hover:bg-blue-50 dark:border-slate-700 dark:hover:bg-slate-800"
                onClick={() => {
                  onChange(sheet)
                  setSearch('')
                  if (details.current) {
                    details.current.open = false
                    details.current.querySelector('summary')?.focus()
                  }
                }}>
                <SheetDiagram spec={spec} />
                <span><strong className="block">{purpose}</strong>{describeSheet(sheet)}</span>
              </button>
            ))}
          </div>
        </details>
      )}
    </div>
  )
}
