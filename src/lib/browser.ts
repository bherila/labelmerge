import type { Measure } from './layout'

const FONT_FAMILY = 'Helvetica, Arial, sans-serif'

let context: CanvasRenderingContext2D | null | undefined

/**
 * Text width for the on-screen preview. Arial is metric-compatible with Helvetica, which the PDF
 * uses, so the preview shrinks long lines where the PDF does. Width scales linearly with size, so
 * measuring at `size` px gives the width in points at `size` pt.
 */
export const measureInBrowser: Measure = (text, size, bold) => {
  if (context === undefined) {
    context = document.createElement('canvas').getContext('2d')
  }
  if (!context) {
    return text.length * size * 0.5
  }
  context.font = `${bold ? 'bold ' : ''}${size}px ${FONT_FAMILY}`

  return context.measureText(text).width
}

export const PREVIEW_FONT_FAMILY = FONT_FAMILY

/**
 * Open a tab now, while the click still counts as a user gesture, and point it at the PDF once
 * it is ready, so pop-up blockers let it through. Falls back to a download if no tab opened.
 */
export async function openPdf(make: () => Promise<Uint8Array>, filename: string): Promise<void> {
  const tab = window.open('', '_blank')
  try {
    const url = blobUrl(await make())
    if (tab) {
      tab.location.href = url
    } else {
      clickDownload(url, filename)
    }
  } catch (cause) {
    tab?.close()
    throw cause
  }
}

export async function downloadPdf(make: () => Promise<Uint8Array>, filename: string): Promise<void> {
  clickDownload(blobUrl(await make()), filename)
}

function blobUrl(bytes: Uint8Array): string {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }))
  // The tab or download has the bytes by then; free the memory.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)

  return url
}

function clickDownload(url: string, filename: string): void {
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
}

export function readStored<T>(key: string): T | null {
  try {
    const value = localStorage.getItem(key)
    return value === null ? null : (JSON.parse(value) as T)
  } catch {
    return null
  }
}

export function writeStored(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Private browsing or a full quota: the page still works, it just will not remember.
  }
}
