import { useDensity } from '../lib/printer'
import { DENSITIES, type Density } from '../lib/zpl'
import { field } from './ui'

export function DensityField({ className = 'text-sm' }: { className?: string }) {
  const [density, setDensity] = useDensity()

  return (
    <label className={className}>
      Printer resolution
      <select className={field} value={density} onChange={(event) => setDensity(Number(event.target.value) as Density)}>
        {DENSITIES.map((option) => <option key={option.density} value={option.density}>{option.label}</option>)}
      </select>
    </label>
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
