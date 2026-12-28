import { useRef } from 'react'

import { type Design, type DesignElement, MIN_CODE_INCHES, MIN_ELEMENT_INCHES, clamp, designSize, isRound, round } from '../lib/design'
import type { Density } from '../lib/density'
import type { Rect } from '../lib/zpl'
import { useWidth } from './Preview'
import { ZplCanvas } from './ZplCanvas'

const MAX_HEIGHT_PX = 640
const MAX_PX_PER_INCH = 160
/** Thin lines still need something to grab. */
const MIN_HIT_PX = 14

export function elementName(element: DesignElement): string {
  switch (element.type) {
    case 'text': return `Text: ${element.text.trim().split('\n')[0]?.slice(0, 40) || 'empty'}`
    case 'barcode': return `Barcode: ${element.text || 'empty'}`
    case 'qr': return `QR code: ${element.text.slice(0, 40) || 'empty'}`
    case 'box': return element.filled ? 'Filled box' : 'Box'
  }
}

export type ChangeElement = (id: string, patch: Partial<DesignElement>, group: string) => void

/**
 * The label with a frame over each element to select, drag and resize. The picture underneath is
 * drawn from the ZPL, so moving a frame moves what will actually print.
 */
export function LabelCanvas({ design, zpl, bounds, density, selected, onSelect, onChange, onSettle, onRemove, onEdit }: {
  design: Design
  zpl: string
  bounds: Map<string, Rect>
  density: Density
  selected: string | null
  onSelect: (id: string | null) => void
  onChange: ChangeElement
  onSettle: () => void
  onRemove: (id: string) => void
  onEdit: () => void
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const drag = useRef<{ id: string, resize: boolean, clientX: number, clientY: number, element: DesignElement, rect: Rect } | null>(null)
  const page = designSize(design)
  const scale = Math.min(MAX_PX_PER_INCH, MAX_HEIGHT_PX / page.height, (width || 400) / page.width)

  // Largest first, so a border around the label does not cover what is inside it.
  const frames = design.elements
    .map((element) => ({ element, rect: bounds.get(element.id) ?? { x: element.x, y: element.y, w: element.w, h: 0.1 } }))
    .sort((a, b) => b.rect.w * b.rect.h - a.rect.w * a.rect.h)

  const within = (x: number, y: number, rect: Rect) => ({
    x: round(clamp(x, 0, Math.max(0, page.width - rect.w))),
    y: round(clamp(y, 0, Math.max(0, page.height - rect.h))),
  })

  function start(event: React.PointerEvent<HTMLElement>, element: DesignElement, rect: Rect, resize: boolean) {
    if (event.button !== 0) {
      return
    }
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    onSelect(element.id)
    onSettle()
    drag.current = { id: element.id, resize, clientX: event.clientX, clientY: event.clientY, element, rect }
  }

  function move(event: React.PointerEvent<HTMLElement>) {
    const from = drag.current
    if (!from) {
      return
    }
    event.stopPropagation()
    const dx = (event.clientX - from.clientX) / scale
    const dy = (event.clientY - from.clientY) / scale
    if (dx === 0 && dy === 0) {
      return
    }
    const { element, rect } = from
    if (!from.resize) {
      onChange(from.id, within(element.x + dx, element.y + dy, rect), 'drag')
      return
    }
    const min = element.type === 'box' ? MIN_ELEMENT_INCHES : MIN_CODE_INCHES
    const roomX = Math.max(min, page.width - element.x)
    const roomY = Math.max(min, page.height - element.y)
    if (element.type === 'qr') {
      onChange(from.id, { w: round(clamp(rect.w + Math.max(dx, dy), min, Math.min(roomX, roomY))) }, 'drag')
      return
    }
    // A barcode's stored width can be wider than its bars; start from what is on screen.
    const w = round(clamp((element.type === 'barcode' ? rect.w : element.w) + dx, min, roomX))
    onChange(from.id, element.type === 'text' ? { w } : { w, h: round(clamp(element.h + dy, MIN_ELEMENT_INCHES, roomY)) }, 'drag')
  }

  function end() {
    drag.current = null
    onSettle()
  }

  function key(event: React.KeyboardEvent, element: DesignElement, rect: Rect) {
    const step = event.shiftKey ? 0.1 : 0.01
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }
    const by = moves[event.key]
    if (by) {
      event.preventDefault()
      onChange(element.id, within(element.x + by[0], element.y + by[1], rect), `nudge-${element.id}`)
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      onRemove(element.id)
    } else if (event.key === 'Escape') {
      onSelect(null)
    }
  }

  return (
    <div ref={ref} className="w-full p-px">
      <div
        className="relative mx-auto overflow-hidden rounded-md bg-white shadow-md ring-1 ring-slate-300 select-none dark:ring-slate-700"
        style={{ width: page.width * scale, height: page.height * scale }}
        onPointerDown={() => onSelect(null)}
      >
        <ZplCanvas zpl={zpl} density={density} landscape={design.landscape} label="Preview of the label" />
        {isRound(design) && <div aria-hidden data-circle className="pointer-events-none absolute inset-0 rounded-full border border-dashed border-slate-500 shadow-[0_0_0_9999px_rgb(148_163_184/0.6)]" />}
        {frames.map(({ element, rect }) => {
          const w = Math.max(MIN_HIT_PX, rect.w * scale)
          const h = Math.max(MIN_HIT_PX, rect.h * scale)
          const active = selected === element.id

          return (
            <button
              key={element.id}
              type="button"
              aria-label={elementName(element)}
              aria-pressed={active}
              className={`absolute cursor-move touch-none border outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${active ? 'border-blue-600' : 'border-transparent hover:border-dashed hover:border-blue-400'}`}
              style={{ left: rect.x * scale - (w - rect.w * scale) / 2, top: rect.y * scale - (h - rect.h * scale) / 2, width: w, height: h }}
              onPointerDown={(event) => start(event, element, rect, false)}
              onPointerMove={move}
              onPointerUp={end}
              onPointerCancel={end}
              onClick={() => onSelect(element.id)}
              onDoubleClick={onEdit}
              onKeyDown={(event) => key(event, element, rect)}
            >
              {active && (
                <span
                  aria-hidden
                  data-resize
                  className="absolute right-0 bottom-0 size-3.5 cursor-nwse-resize rounded-tl bg-blue-600"
                  onPointerDown={(event) => start(event, element, rect, true)}
                  onPointerMove={move}
                  onPointerUp={end}
                  onPointerCancel={end}
                />
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}
