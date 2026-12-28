import { useMemo, useState } from 'react'

import { downloadPdf, downloadZpl, readStored } from '../lib/browser'
import { type Profiles, type Stock, readProfiles, stockKey, validOffset } from '../lib/calibration'
import { renderPdf } from '../lib/renderPdf'
import { zplPng } from '../lib/renderZpl'
import { sheetFor, sheetName } from '../lib/sheets'
import { calibrationZpl } from '../lib/zpl'
import { button, dangerButton, field, primaryButton } from './ui'

/** Local print preferences never become part of a saved design, list or shared link. */
export function useCalibration(stock: Stock) {
  const key = stockKey(stock)
  const initial = useMemo(() => readProfiles(readStored(key)), [key])
  const [changes, setChanges] = useState<Record<string, { profiles: Profiles, temporary: boolean }>>({})
  const profiles = changes[key]?.profiles ?? initial
  const current = profiles.printers.find((printer) => printer.name === profiles.active)
  const offset = current ? { x: current.x, y: current.y } : undefined

  function update(next: Profiles) {
    let temporary = false
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {
      temporary = true
    }
    setChanges((previous) => ({ ...previous, [key]: { profiles: next, temporary } }))
  }

  return { key, stock, profiles, current, offset, temporary: changes[key]?.temporary, update }
}

type Calibration = ReturnType<typeof useCalibration>

export function CalibrationPanel({ calibration, uploaded = false }: { calibration: Calibration, uploaded?: boolean }) {
  const { current, stock, profiles, update, temporary } = calibration
  const title = 'sheet' in stock ? sheetName(stock.sheet) : `${stock.width}″ × ${stock.height}″ · ${stock.density} dots/mm`
  return (
    <div className="text-xs text-slate-600 dark:text-slate-400">
      <details className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
        <summary className="cursor-pointer break-words text-sm font-medium text-slate-900 dark:text-slate-100">
          Printer alignment{current && ` · ${current.name} · X ${current.x} mm, Y ${current.y} mm`}
        </summary>
        <div className="mt-3 flex flex-col gap-3">
          <p>Profiles for <strong>{title}</strong> stay in this browser across sign-outs. Select the matching printer when you print.</p>
          <label>Printer profile
            <select className={field} value={profiles.active} onChange={(event) => update({ ...profiles, active: event.target.value })}>
              <option value="">No correction</option>
              {profiles.printers.map(({ name }) => <option value={name} key={name}>{name}</option>)}
            </select>
          </label>
          {'sheet' in stock
            ? <p>Print the calibration sheet at 100% on plain paper. Hold it over the label stock and compare the {sheetFor(stock.sheet).shape ? 'circles with the label edges' : 'red crosses with the label corners'}.</p>
            : <ThermalTarget calibration={calibration} stock={stock} />}
          <ProfileForm key={JSON.stringify([calibration.key, current])} calibration={calibration} />
          {temporary && <p role="status">Browser storage is unavailable. This change lasts only while this page stays open.</p>}
        </div>
      </details>
      {current && <p className="mt-1">Correction applies to {uploaded ? 'native-size PDFs only. Uploaded ZPL stays unchanged' : 'sheet' in stock ? 'sheet PDFs' : 'native-size PDFs and generated ZPL'}.
        {' '}The preview{'sheet' in stock ? ' stays' : ' and Letter proofs stay'} unchanged. Check edges for clipping.</p>}
    </div>
  )
}

function ProfileForm({ calibration }: { calibration: Calibration }) {
  const { profiles, current, update } = calibration
  const [name, setName] = useState(current?.name ?? '')
  const [x, setX] = useState(String(current?.x ?? 0))
  const [y, setY] = useState(String(current?.y ?? 0))
  const printer = name.trim()
  const duplicate = profiles.printers.some((p) => p.name === printer && p !== current)
  const full = !current && profiles.printers.length >= 50
  const valid = x !== '' && y !== '' && validOffset(Number(x)) && validOffset(Number(y))
  const changed = printer !== (current?.name ?? '') || Number(x) !== (current?.x ?? 0) || Number(y) !== (current?.y ?? 0)
  const others = profiles.printers.filter((p) => p !== current)
  return (
    <form className="flex flex-col gap-2" onSubmit={(event) => {
      event.preventDefault()
      if (valid && printer && !duplicate && !full) {
        update({ active: printer, printers: [...others, { name: printer, x: Number(x), y: Number(y) }] })
      }
    }}>
      <p>Move the print opposite the error. If it lands 1 mm too far right, subtract 1 from X. Positive X moves right, positive Y moves down. Save, then test again.</p>
      <label>Printer name
        <input className={field} value={name} placeholder="Desk printer" required maxLength={48} onChange={(event) => setName(event.target.value)} />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label>X · right (mm)
          <input className={field} type="number" min="-5" max="5" step="0.1" required value={x} onChange={(event) => setX(event.target.value)} />
        </label>
        <label>Y · down (mm)
          <input className={field} type="number" min="-5" max="5" step="0.1" required value={y} onChange={(event) => setY(event.target.value)} />
        </label>
      </div>
      {changed && valid && <p role="status">Save to use these changes on tests and downloads.</p>}
      {!valid && <p role="alert">Enter a correction from −5 to 5 mm in steps of 0.1 mm.</p>}
      {duplicate && <p role="alert">Choose this printer above to edit it.</p>}
      {full && <p role="alert">Remove a profile before adding another.</p>}
      <div className="flex flex-wrap gap-2">
        <button className={primaryButton} disabled={!changed || !valid || !printer || duplicate || full}>Save and apply</button>
        {current && <>
          <button className={button} type="button" onClick={() => update({ ...profiles, active: '' })}>New profile</button>
          <button className={dangerButton} type="button" onClick={() => update({ active: '', printers: others })}>Remove profile</button>
        </>}
      </div>
    </form>
  )
}

function ThermalTarget({ calibration, stock }: { calibration: Calibration, stock: Exclude<Stock, { sheet: string }> }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const { width, height, density } = stock
  const target = () => calibrationZpl(width, height, density, calibration.offset)
  async function pdf() {
    setFailed(false)
    setBusy(true)
    try {
      await downloadPdf(async () => {
        const png = await zplPng(target(), density)
        return (await renderPdf({ type: 'image', pngs: [png], width, height })).bytes
      }, 'alignment.pdf')
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <p>Print one cross at 100% on matching stock. Measure from the left and top edges to the center. Aim for {(width * 12.7).toFixed(1)} mm from the left and {(height * 12.7).toFixed(1)} mm from the top, as fed.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy} onClick={() => void pdf()}>Test PDF</button>
        <button type="button" className={button} onClick={() => downloadZpl(target(), 'alignment.zpl')}>Test ZPL</button>
      </div>
      {failed && <p role="alert">Could not prepare the test PDF. Try again or use the test ZPL.</p>}
    </>
  )
}
