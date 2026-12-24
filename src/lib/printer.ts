import { useSyncExternalStore } from 'react'

import { readStored } from './browser'
import { type Density, isDensity } from './density'

const KEY = 'labelmerge.printerDensity'
const listeners = new Set<() => void>()

function stored(): Density {
  const value = readStored<unknown>(KEY)

  return isDensity(value) ? value : 8
}

let current: Density | undefined

function subscribe(listener: () => void): () => void {
  listeners.add(listener)

  return () => listeners.delete(listener)
}

function choose(density: Density): void {
  current = density
  try {
    localStorage.setItem(KEY, JSON.stringify(density))
  } catch {
    // Kept for this visit only.
  }
  listeners.forEach((listener) => listener())
}

/** The thermal printer's resolution. It belongs to this computer's printer, not to a list or label. */
export function useDensity(): [Density, (density: Density) => void] {
  return [useSyncExternalStore(subscribe, () => current ??= stored()), choose]
}
