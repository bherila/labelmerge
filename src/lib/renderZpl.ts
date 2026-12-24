import type { Density } from './density'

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
  return canvasPng(await renderZpl(zpl, density))
}

export async function canvasPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) {
    throw new Error('the label could not be drawn')
  }

  return new Uint8Array(await blob.arrayBuffer())
}

/** Black dots on white, one canvas pixel each. */
export function drawRaster(canvas: HTMLCanvasElement, { width, height, stride, data }: { width: number, height: number, stride: number, data: Uint8Array }): void {
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) {
    throw new Error('the label could not be drawn')
  }
  const image = context.createImageData(width, height)
  const pixels = new Uint32Array(image.data.buffer).fill(0xffffffff)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[y * stride + (x >> 3)]! & (0x80 >> (x & 7))) {
        pixels[y * width + x] = 0xff000000
      }
    }
  }
  context.putImageData(image, 0, 0)
}
