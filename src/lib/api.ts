import type { Entry, ListSettings, Op } from './entries'

export interface Me {
  signInAvailable: boolean
  user: { subject: string, name: string, email: string } | null
}

export type Role = 'owner' | 'editor' | 'viewer'

export interface ListSummary {
  id: string
  name: string
  role: Role
  ownerName: string | null
  entryCount: number
  memberCount: number
  version: number
  updatedAt: string
}

export interface ListDetail {
  id: string
  name: string
  role: Role
  ownerSubject: string
  settings: ListSettings
  entries: Entry[]
  version: number
  createdAt: string
  updatedAt: string
  updatedBy: string
  /** Display names for the subjects this list mentions. */
  people: Record<string, string>
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly body: Record<string, unknown>) {
    super(message)
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
  })
  if (response.status === 204) {
    return undefined as T
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>
  if (!response.ok) {
    const message = typeof body.message === 'string' ? body.message : `Request failed (${response.status}).`
    throw new ApiError(response.status, typeof body.error === 'string' ? body.error : 'error', message, body)
  }

  return body as T
}

const list = (body: { list: ListDetail }) => body.list

export const api = {
  me: () => request<Me>('/api/me'),
  lists: () => request<{ lists: ListSummary[] }>('/api/lists').then((body) => body.lists),
  list: (id: string) => request<{ list: ListDetail }>(`/api/lists/${id}`).then(list),
  create: (input: { name: string, settings?: Partial<ListSettings>, entries?: { lines: string[], include?: boolean }[] }) =>
    request<{ list: ListDetail }>('/api/lists', { method: 'POST', body: JSON.stringify(input) }).then(list),
  patch: (id: string, ops: Op[]) => request<{ list: ListDetail }>(`/api/lists/${id}`, { method: 'PATCH', body: JSON.stringify({ ops }) }).then(list),
  copy: (id: string, name?: string) =>
    request<{ list: ListDetail }>(`/api/lists/${id}/copy`, { method: 'POST', body: JSON.stringify(name ? { name } : {}) }).then(list),
  remove: (id: string) => request<void>(`/api/lists/${id}`, { method: 'DELETE' }),
}
