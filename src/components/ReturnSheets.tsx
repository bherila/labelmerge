import { useRef, useState } from 'react'

import { type CustomPaper, type ReturnSheet, customPaper, parseSheet, returnSpec } from '../lib/returnSheet'
import { labelsPerPage } from '../lib/sheets'
import { SheetDiagram, SheetPicker } from './SheetPicker'
import { button, field, primaryButton } from './ui'

const fields: [keyof CustomPaper, string][] = [
  ['pageWidth', 'Paper width'], ['pageHeight', 'Paper height'],
  ['labelWidth', 'Label width'], ['labelHeight', 'Label height'],
  ['columns', 'Columns'], ['rows', 'Rows'],
  ['leftMargin', 'Left margin'], ['topMargin', 'Top margin'],
  ['gapX', 'Horizontal gap'], ['gapY', 'Vertical gap'],
]

export function ReturnSheets({ sheet, onChange }: { sheet: ReturnSheet, onChange: (sheet: ReturnSheet) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [error, setError] = useState(false)
  const spec = returnSpec(sheet)
  const initial = customPaper(spec)
  return (
    <div className="mt-3 space-y-3">
      <SheetPicker value={typeof sheet === 'string' ? sheet : ''} onChange={onChange} />
      <div className="flex items-center gap-4">
        <SheetDiagram spec={spec} />
        <div className="space-y-2 text-sm">
          <p>{spec.columns} across × {spec.rows} down · {labelsPerPage(spec)} per sheet</p>
          <button type="button" className={button} onClick={() => {
            setError(false)
            dialog.current?.querySelector('form')?.reset()
            dialog.current?.showModal()
          }}>{typeof sheet === 'string' ? 'Custom paper' : 'Edit custom paper'}</button>
        </div>
      </div>
      <dialog ref={dialog} aria-labelledby="paper-title" className="m-auto max-w-md rounded-xl bg-white p-5 text-slate-900 backdrop:bg-black/40 dark:bg-slate-900 dark:text-white">
        <form className="space-y-3" onSubmit={(event) => {
          event.preventDefault()
          const values = new FormData(event.currentTarget)
          const paper = parseSheet(Object.fromEntries(fields.map(([key]) => [key, Number(values.get(key))])))
          if (!paper) return setError(true)
          onChange(paper)
          dialog.current?.close()
        }}>
          <h2 id="paper-title" className="font-semibold">Custom label paper</h2>
          <p className="text-sm">Measure in inches. Margins locate the first label. Gaps are the spaces between labels.</p>
          <div className="grid grid-cols-2 gap-3">
            {fields.map(([key, title]) => {
              const count = key === 'columns' || key === 'rows'
              return <label key={key} className="text-sm">{title}
                <input name={key} type="number" className={field} required min={count ? 1 : 0} max={24} step={count ? 1 : 'any'} defaultValue={initial[key]} />
              </label>
            })}
          </div>
          {error && <p role="alert" className="text-sm text-red-600">Check that the grid fits the paper, with up to 256 labels. Labels must be 0.5–8.5″ wide and 0.5–12″ tall.</p>}
          <div className="flex gap-2">
            <button className={primaryButton}>Use this paper</button>
            <button type="button" className={button} onClick={() => dialog.current?.close()}>Cancel</button>
          </div>
        </form>
      </dialog>
    </div>
  )
}
