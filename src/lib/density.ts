/** Printer resolution in dots per millimetre, the unit ZPL printers are built to. */
export type Density = 8 | 12 | 24

export function isDensity(value: unknown): value is Density {
  return value === 8 || value === 12 || value === 24
}
