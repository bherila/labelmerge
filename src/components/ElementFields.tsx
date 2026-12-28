import type { Ref } from 'react'

import {
  type DesignElement, MAX_BARCODE_TEXT, MAX_LABEL_HEIGHT, MAX_QR_TEXT, MAX_TEXT, MAX_TEXT_SIZE, MAX_THICKNESS, MIN_CODE_INCHES,
  MIN_ELEMENT_INCHES, MIN_TEXT_SIZE, MIN_THICKNESS, type TextAlign, clamp, round,
} from '../lib/design'
import { NumberField } from './NumberField'
import { field } from './ui'

/** What can be changed about the selected element. */
export function ElementFields({ element, textRef, onChange, onSettle, hideText = false }: {
  hideText?: boolean
  element: DesignElement
  textRef: Ref<HTMLTextAreaElement>
  onChange: (patch: Partial<DesignElement>, group: string) => void
  onSettle: () => void
}) {
  const number = (label: string, name: 'x' | 'y' | 'w' | 'h' | 'size' | 'thickness', value: number, min: number, max: number, step = 0.01) => (
    <label className="text-sm">
      {label}
      <NumberField inputMode="decimal" commitOnBlur min={min} max={max} step={step} value={value} onChange={(next) => onChange({ [name]: round(clamp(next, min, max)) } as Partial<DesignElement>, name)} />
    </label>
  )
  const minWidth = element.type === 'box' ? MIN_ELEMENT_INCHES : MIN_CODE_INCHES
  const maxText = { text: MAX_TEXT, barcode: MAX_BARCODE_TEXT, qr: MAX_QR_TEXT }

  return (
    <div className="mt-3 grid grid-cols-2 gap-3" onBlur={onSettle}>
      {!hideText && element.type !== 'box' && (
        <label className="col-span-2 text-sm">
          {element.type === 'text' ? 'Text' : element.type === 'qr' ? 'QR code holds' : 'Barcode holds'}
          <textarea
            ref={textRef}
            className={field}
            rows={element.type === 'text' ? 5 : 2}
            maxLength={maxText[element.type]}
            value={element.text}
            onChange={(event) => onChange({ text: element.type === 'text' ? event.target.value : event.target.value.replace(/\n/g, '') }, 'text')}
          />
        </label>
      )}
      {element.type === 'text' && (
        <>
          {number('Size (pt)', 'size', element.size, MIN_TEXT_SIZE, MAX_TEXT_SIZE, 1)}
          <label className="text-sm">
            Align
            <select className={field} value={element.align} onChange={(event) => onChange({ align: event.target.value as TextAlign }, 'align')}>
              <option value="left">Left</option>
              <option value="center">Center</option>
              <option value="right">Right</option>
            </select>
          </label>
        </>
      )}
      {element.type === 'barcode' && (
        <label className="col-span-2 flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4" checked={element.caption} onChange={(event) => onChange({ caption: event.target.checked }, 'caption')} />
          Print the text under the bars
        </label>
      )}
      {element.type === 'box' && (
        <>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4" checked={element.filled} onChange={(event) => onChange({ filled: event.target.checked }, 'filled')} />
            Filled
          </label>
          {element.filled ? <span /> : number('Border (in)', 'thickness', element.thickness, MIN_THICKNESS, MAX_THICKNESS, 0.005)}
        </>
      )}
      {number('From left (in)', 'x', element.x, 0, MAX_LABEL_HEIGHT)}
      {number('From top (in)', 'y', element.y, 0, MAX_LABEL_HEIGHT)}
      {number(element.type === 'qr' ? 'Size (in)' : 'Width (in)', 'w', element.w, minWidth, MAX_LABEL_HEIGHT)}
      {(element.type === 'box' || element.type === 'barcode') && number('Height (in)', 'h', element.h, MIN_ELEMENT_INCHES, MAX_LABEL_HEIGHT)}
    </div>
  )
}
