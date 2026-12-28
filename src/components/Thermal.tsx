import { Scissors } from 'lucide-react'
import { useState } from 'react'

import { MAX_LABEL_HEIGHT, MAX_LABEL_WIDTH, MIN_LABEL_INCHES, clamp, round } from '../lib/design'
import { useDensity } from '../lib/printer'
import type { Density } from '../lib/density'
import { SHEETS, describeSheet, fitsLetterProof } from '../lib/sheets'
import { DENSITIES } from '../lib/zpl'
import { NumberField } from './NumberField'
import { button, field } from './ui'

/** The resolution of this computer's printer. */
export function DensityField({ className }: { className?: string }) {
  const [density, setDensity] = useDensity()

  return <DensitySelect label="Printer resolution" className={className} value={density} onChange={setDensity} />
}

export function DensitySelect({ label, className = 'text-sm', value, onChange }: { label: string, className?: string, value: Density, onChange: (density: Density) => void }) {
  return (
    <label className={className}>
      {label}
      <select className={field} value={value} onChange={(event) => onChange(Number(event.target.value) as Density)}>
        {DENSITIES.map((option) => <option key={option.density} value={option.density}>{option.label}</option>)}
      </select>
    </label>
  )
}

/** A standard thermal size, or any other in inches. */
export function SizeFields({ width, height, onChange }: { width: number, height: number, onChange: (size: { width: number, height: number }) => void }) {
  const presets = Object.entries(SHEETS).filter(([, spec]) => spec.thermal)
  const preset = presets.find(([, spec]) => spec.labelWidth === width && spec.labelHeight === height)?.[0]
  const [chosen, setChosen] = useState(false)
  const custom = chosen || preset === undefined

  return (
    <>
      <label className="text-sm">
        Size
        <select
          className={field}
          value={custom ? 'custom' : preset}
          onChange={(event) => {
            const spec = SHEETS[event.target.value]
            setChosen(!spec)
            if (spec) {
              onChange({ width: spec.labelWidth, height: spec.labelHeight })
            }
          }}
        >
          {presets.map(([sheet]) => <option key={sheet} value={sheet}>{describeSheet(sheet)}</option>)}
          <option value="custom">Custom size</option>
        </select>
      </label>
      {custom && (
        <>
          <label className="text-sm">
            Width (in)
            <NumberField inputMode="decimal" commitOnBlur min={MIN_LABEL_INCHES} max={MAX_LABEL_WIDTH} step={0.01} value={width} onChange={(next) => onChange({ width: round(clamp(next, MIN_LABEL_INCHES, MAX_LABEL_WIDTH)), height })} />
          </label>
          <label className="text-sm">
            Height (in)
            <NumberField inputMode="decimal" commitOnBlur min={MIN_LABEL_INCHES} max={MAX_LABEL_HEIGHT} step={0.01} value={height} onChange={(next) => onChange({ width, height: round(clamp(next, MIN_LABEL_INCHES, MAX_LABEL_HEIGHT)) })} />
          </label>
        </>
      )}
    </>
  )
}

export function ZplHelp({ filename }: { filename: string }) {
  return (
    <details className="text-xs text-slate-600 dark:text-slate-400">
      <summary className="cursor-pointer">How to print a ZPL file</summary>
      <div className="mt-1 flex flex-col gap-1">
        <p>ZPL works on Zebra and compatible printers. It must reach the printer unchanged, not through “Print” in another app. On a Mac or Linux, run this in the folder with the file, using a name from <code>lpstat -p</code>:</p>
        <pre className="overflow-x-auto rounded bg-slate-100 p-2 dark:bg-slate-800">lpr -l -P PRINTER_NAME {filename}</pre>
        <p>No ZPL printer? Open the PDF and print it at 100% on the matching paper size.</p>
      </div>
    </details>
  )
}

export function LetterProof({ width, height, disabled, onClick }: {
  width: number, height: number, disabled: boolean, onClick: () => void
}) {
  if (!fitsLetterProof(width, height)) {
    return <p className="text-xs text-slate-600 dark:text-slate-400">US Letter proofs fit labels up to 7.5″ × 10″ including room for cut marks.</p>
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={button} disabled={disabled} onClick={onClick}>
        <Scissors className="size-4" aria-hidden />Download Letter proof
      </button>
      <p className="text-xs text-slate-600 dark:text-slate-400">
        One {width}″ × {height}″ label per US Letter page with cut marks. Print at 100% (Actual size).
      </p>
    </div>
  )
}
