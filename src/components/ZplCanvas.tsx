import { useEffect, useRef, useState } from 'react'

import { renderZpl } from '../lib/renderZpl'
import type { Density } from '../lib/density'

/**
 * A live picture of a label's ZPL. A landscape label is turned back upright for reading. While one
 * drawing is under way only the newest ZPL waits, so dragging never builds up a backlog.
 */
export function ZplCanvas({ zpl, density, landscape = false, label }: { zpl: string, density: Density, landscape?: boolean, label: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const wanted = useRef<{ zpl: string, density: Density, landscape: boolean } | null>(null)
  const drawing = useRef(false)
  const [problem, setProblem] = useState(false)

  useEffect(() => {
    wanted.current = { zpl, density, landscape }
    if (!drawing.current) {
      drawing.current = true
      void draw()
    }

    async function draw() {
      while (wanted.current) {
        const next = wanted.current
        wanted.current = null
        try {
          const source = await renderZpl(next.zpl, next.density)
          const canvas = ref.current
          const context = canvas?.getContext('2d')
          if (canvas && context) {
            canvas.width = next.landscape ? source.height : source.width
            canvas.height = next.landscape ? source.width : source.height
            if (next.landscape) {
              context.translate(0, canvas.height)
              context.rotate(-Math.PI / 2)
            }
            context.drawImage(source, 0, 0)
            canvas.dataset.drawn = 'true'
          }
          setProblem(false)
        } catch {
          setProblem(true)
        }
      }
      drawing.current = false
    }
  }, [zpl, density, landscape])

  return (
    <>
      <canvas ref={ref} role="img" aria-label={label} className="absolute inset-0 size-full" />
      {problem && <p role="alert" className="absolute inset-x-0 top-0 bg-red-50 p-2 text-xs text-red-900">The preview could not be drawn, so this may be out of date. Reload the page to try again.</p>}
    </>
  )
}
