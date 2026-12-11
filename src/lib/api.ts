import type { LabelSettings } from './layout'

export interface Me {
  signInAvailable: boolean
  user: { name: string, email: string } | null
}

export interface ListSummary {
  id: string
  name: string
  version: number
  createdAt: string
  updatedAt: string
}

export interface SavedList extends ListSummary {
  addresses: string
  settings: LabelSettings
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly body: Record<string, unknown>) {
    super(message)
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: 'same-origin',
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

export const api = {
  me: () => request<Me>('/api/me'),
  lists: () => request<{ lists: ListSummary[] }>('/api/lists').then((body) => body.lists),
  list: (id: string) => request<{ list: SavedList }>(`/api/lists/${id}`).then((body) => body.list),
  create: (input: { name: string, addresses: string, settings: LabelSettings }) =>
    request<{ list: SavedList }>('/api/lists', { method: 'POST', body: JSON.stringify(input) }).then((body) => body.list),
  update: (id: string, input: { name: string, addresses: string, settings: LabelSettings, version: number }) =>
    request<{ list: SavedList }>(`/api/lists/${id}`, { method: 'PUT', body: JSON.stringify(input) }).then((body) => body.list),
  remove: (id: string) => request<void>(`/api/lists/${id}`, { method: 'DELETE' }),
}
