import type { Density } from './density'

/** Millimetres in the feed direction. Positive moves right and down. */
export interface Offset { x: number, y: number }
export interface Profile extends Offset { name: string }
export interface Profiles { active: string, printers: Profile[] }
export type Stock = { sheet: string } | { width: number, height: number, density: Density }

export function stockKey(stock: Stock): string {
  return 'labelmerge.calibration.v1.' + ('sheet' in stock
    ? stock.sheet : `${stock.width}x${stock.height}@${stock.density}`)
}

export function validOffset(value: number): boolean {
  return Number.isFinite(value) && Math.abs(value) <= 5 && Number.isInteger(value * 10)
}

export function readProfiles(value: unknown): Profiles {
  const empty = { active: '', printers: [] }
  if (!value || typeof value !== 'object' || !('printers' in value) || !Array.isArray(value.printers)
    || value.printers.length > 50 || !('active' in value) || typeof value.active !== 'string') return empty

  const printers: Profile[] = []
  for (const item of value.printers) {
    if (!item || typeof item.name !== 'string' || !item.name || item.name.length > 48 || item.name.trim() !== item.name
      || !validOffset(item.x) || !validOffset(item.y) || printers.some((p) => p.name === item.name)) return empty
    printers.push({ name: item.name, x: item.x, y: item.y })
  }

  return { active: printers.some((p) => p.name === value.active) ? value.active : '', printers }
}
