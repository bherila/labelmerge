import type { Density } from './zpl'

/**
 * Draw one label from its ZPL, in this browser, at the printer's own resolution: one canvas pixel
 * per printer dot. The renderer is large, so it loads the first time a thermal label is shown.
 */
export async function renderZpl(zpl: string, density: Density): Promise<HTMLCanvasElement> {
  const zplr = await import('zplr/web')
  const { labels, diagnostics } = await zplr.renderZpl(zpl, { printDensity: density })
  const canvas = labels[0]?.canvas
  // An error means something was left off the label, which must not pass for a finished one.
  const failed = [...diagnostics, ...labels.flatMap((label) => label.diagnostics)].find((diagnostic) => diagnostic.severity === 'error')
  if (!canvas || failed) {
    throw new Error(failed?.message ?? 'There was nothing to draw.')
  }

  return canvas
}

export async function zplPng(zpl: string, density: Density): Promise<Uint8Array> {
  const canvas = await renderZpl(zpl, density)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) {
    throw new Error('the label could not be drawn')
  }

  return new Uint8Array(await blob.arrayBuffer())
}
