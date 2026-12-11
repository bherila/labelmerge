import { MAX_ENTRIES, cleanLines } from './entries'

/**
 * Quick-label links carry addresses after `#labels=`, the part of a URL the browser never sends
 * to a server: an assistant can hand someone labels to print without saving anything.
 */
export const QUICK_LINK_PREFIX = '#labels='

export interface QuickLabels {
  labels: string[][]
  settings: Record<string, unknown>
}

function toBase64url(text: string): string {
  let binary = ''
  for (const byte of new TextEncoder().encode(text)) {
    binary += String.fromCharCode(byte)
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64url(value: string): string {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'))

  return new TextDecoder().decode(Uint8Array.from(binary, (character) => character.charCodeAt(0)))
}

export function quickLinkHash(quick: QuickLabels): string {
  return `${QUICK_LINK_PREFIX}${toBase64url(JSON.stringify({ v: 1, labels: quick.labels, settings: quick.settings }))}`
}

/** The labels in a link's hash, cleaned as saved addresses are, or null if it holds none. */
export function readQuickLinkHash(hash: string): QuickLabels | null {
  if (!hash.startsWith(QUICK_LINK_PREFIX)) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(fromBase64url(hash.slice(QUICK_LINK_PREFIX.length)))
  } catch {
    return null
  }
  const value = parsed as { v?: unknown, labels?: unknown, settings?: unknown }
  if (typeof parsed !== 'object' || parsed === null || value.v !== 1 || !Array.isArray(value.labels) || value.labels.length > MAX_ENTRIES) {
    return null
  }
  const labels = value.labels.map((lines) => cleanLines(lines)?.filter((line) => line !== '')).filter((lines): lines is string[] => Array.isArray(lines) && lines.length > 0)
  const settings = typeof value.settings === 'object' && value.settings !== null && !Array.isArray(value.settings) ? value.settings as Record<string, unknown> : {}

  return labels.length > 0 ? { labels, settings } : null
}
