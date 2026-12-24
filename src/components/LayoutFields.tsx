import { useEffect, useState } from 'react'

import type { ListSettings } from '../lib/entries'
import { type LabelSettings, MAX_HORIZONTAL_MARGIN, MAX_LABELS, MAX_VERTICAL_MARGIN, MIN_FONT_SIZE, maxFontSize } from '../lib/layout'
import { SHEETS, describeSheet, labelsPerPage, sheetFor } from '../lib/sheets'
import { DensityField } from './Thermal'
import { field } from './ui'

/**
 * A number typed as text, so a half-typed value is not snapped back while typing. With
 * `commitOnBlur` the value is passed on only when the field loses focus or Enter is pressed.
 */
export function NumberField({ value, onChange, commitOnBlur = false, ...input }: {
  value: number
  onChange: (value: number) => void
  commitOnBlur?: boolean
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = (raw: string) => {
    const number = Number(raw)
    if (raw.trim() !== '' && Number.isFinite(number)) {
      onChange(number)
    }
  }

  return (
    <input
      {...input}
      type="number"
      className={field}
      value={text}
      onChange={(event) => {
        setText(event.target.value)
        if (!commitOnBlur) {
          commit(event.target.value)
        }
      }}
      onBlur={() => {
        if (commitOnBlur) {
          commit(text)
        }
        setText(String(value))
      }}
      onKeyDown={(event) => {
        if (commitOnBlur && event.key === 'Enter') {
          commit(text)
        }
      }}
    />
  )
}

type PerPrint = Pick<LabelSettings, 'skip' | 'copies'>

/**
 * Sheet and text settings (saved with a list) and skip/copies (chosen for each print). The parser
 * choice only matters for pasted text, so it is shown only when `onParserMode` is given.
 */
export function LayoutFields({ settings, onSaved, onPerPrint, onParserMode, readOnly = false, commitOnBlur = false }: {
  settings: LabelSettings
  onSaved: (patch: Partial<ListSettings>) => void
  onPerPrint: (patch: Partial<PerPrint>) => void
  onParserMode?: (mode: LabelSettings['parserMode']) => void
  readOnly?: boolean
  commitOnBlur?: boolean
}) {
  const spec = sheetFor(settings.sheet)
  const perPage = labelsPerPage(spec)
  const options = (thermal: boolean) => Object.entries(SHEETS).filter(([, option]) => option.thermal === thermal)
    .map(([sheet]) => <option key={sheet} value={sheet}>{describeSheet(sheet)}</option>)
  const hint = 'mt-1 block text-xs text-slate-600 dark:text-slate-400'

  return (
    <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
      <label className="text-sm sm:col-span-2">
        Labels
        <select className={field} disabled={readOnly} value={settings.sheet} onChange={(event) => onSaved({ sheet: event.target.value })}>
          <optgroup label="Avery sheets">{options(false)}</optgroup>
          <optgroup label="Thermal label printer">{options(true)}</optgroup>
        </select>
      </label>
      {spec.thermal && <DensityField className="text-sm sm:col-span-2" />}
      {onParserMode && (
        <label className="text-sm">
          Read the list as
          <select className={field} value={settings.parserMode} onChange={(event) => onParserMode(event.target.value as LabelSettings['parserMode'])}>
            <option value="auto">Detect automatically</option>
            <option value="delimited">Rows (CSV or spreadsheet)</option>
            <option value="blocks">Blocks separated by blank lines</option>
          </select>
        </label>
      )}
      <label className="text-sm">
        Vertical alignment
        <select className={field} disabled={readOnly} value={settings.verticalAlign} onChange={(event) => onSaved({ verticalAlign: event.target.value === 'center' ? 'center' : 'top' })}>
          <option value="top">Top</option>
          <option value="center">Center</option>
        </select>
      </label>
      <label className="text-sm">
        Font size (pt)
        <NumberField inputMode="decimal" disabled={readOnly} commitOnBlur={commitOnBlur} min={MIN_FONT_SIZE} max={maxFontSize(settings.sheet)} step={0.5} value={settings.fontSize} onChange={(fontSize) => onSaved({ fontSize })} />
        <span className={hint}>Long labels shrink to fit.</span>
      </label>
      <fieldset className="grid min-w-0 grid-cols-2 gap-4 sm:col-span-2">
        <legend className="mb-2 text-sm font-medium">Extra margin per label (in)</legend>
        <label className="text-sm">
          Horizontal
          <NumberField inputMode="decimal" disabled={readOnly} commitOnBlur={commitOnBlur} min={0} max={MAX_HORIZONTAL_MARGIN} step={0.001} value={settings.horizontalMargin} onChange={(horizontalMargin) => onSaved({ horizontalMargin })} />
          <span className={hint}>Left and right (0–{MAX_HORIZONTAL_MARGIN} in)</span>
        </label>
        <label className="text-sm">
          Vertical
          <NumberField inputMode="decimal" disabled={readOnly} commitOnBlur={commitOnBlur} min={0} max={MAX_VERTICAL_MARGIN} step={0.001} value={settings.verticalMargin} onChange={(verticalMargin) => onSaved({ verticalMargin })} />
          <span className={hint}>Top and bottom (0–{MAX_VERTICAL_MARGIN} in)</span>
        </label>
      </fieldset>
      {perPage > 1 && (
        <label className="text-sm">
          Skip labels on the first sheet
          <NumberField inputMode="numeric" min={0} max={perPage - 1} value={settings.skip} onChange={(skip) => onPerPrint({ skip })} />
          <span className={hint}>For a sheet that is partly used.</span>
        </label>
      )}
      <label className="text-sm">
        Copies of the first label
        <NumberField inputMode="numeric" min={1} max={MAX_LABELS} value={settings.copies} onChange={(copies) => onPerPrint({ copies })} />
        <span className={hint}>Handy for return-address labels.</span>
      </label>
      <label className="flex items-center gap-2 self-center text-sm">
        <input type="checkbox" className="size-4" disabled={readOnly} checked={settings.boldFirstLine} onChange={(event) => onSaved({ boldFirstLine: event.target.checked })} />
        Bold first line
      </label>
    </div>
  )
}
