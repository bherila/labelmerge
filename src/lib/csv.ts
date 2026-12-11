/**
 * RFC 4180 CSV, one row per address and one column per line. A cell a spreadsheet would read as
 * a formula (starting with = + - @, a tab or a carriage return) gets a leading apostrophe:
 * quoting alone does not stop a spreadsheet evaluating it, and list text comes from other people.
 */
export function toCsv(rows: string[][]): string {
  const cell = (raw: string) => {
    const value = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
    return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
  }

  return rows.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n'
}
