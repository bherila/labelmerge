import type { AppSwitcherConfig } from 'bwh-auth'
import type { Entry, ListSettings, Op } from './entries'
import type { SavedDesign } from './upload'

export interface ShippoLabel {
  id: string
  date: string | null
  tracking: string | null
  format: 'pdf' | 'png' | 'zpl' | null
}

export type ShippoMode = 'test' | 'live'
export interface ShippoPage { labels: ShippoLabel[], hasNext: boolean }

export interface Me {
  signInAvailable: boolean
  shippoAvailable?: boolean
  switcher?: AppSwitcherConfig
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
  membershipId: string | null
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
  /** Who the list is shared with; only the owner gets this. */
  members?: Member[]
  /** The owner's links to it that still work. */
  links?: ListLink[]
  /** The caller's membership, when the list is shared with them. */
  membershipId?: string | null
}

export interface Member {
  id: string
  email: string
  role: 'viewer' | 'editor'
  name: string | null
  pending: boolean
  addedAt: string
  /** For a pending share: the invitation to labelmerge sent to this address, if any. */
  invitation: { expiresAt: string } | null
}

/** Whether this person may invite people to labelmerge (decided by the identity provider). */
export interface InviteAuthority {
  /** labelmerge is set up to send invitations at all. */
  available: boolean
  /** May send a new invitation. */
  allowed: boolean
  /** May resend one already sent, which spends no allowance. */
  canResend: boolean
  /** Invitations left, or null when unlimited. */
  remaining: number | null
  expiresAt: string | null
  reason: 'not_enabled' | 'not_permitted' | 'allowance_spent' | 'unavailable' | null
}

/** An invitation just sent. The link is a single-use sign-up link for the invited address only. */
export type InvitationResult = { link: string, emailSent: boolean, expiresAt: string } | { error: string, message: string }

export interface MembersChange {
  members: Member[]
  invitation?: InvitationResult
}

/** A link the owner shares themselves, for one person. Its address was shown when it was made. */
export interface ListLink {
  id: string
  label: string | null
  role: Member['role']
  expiresAt: string
}

export interface LinkMade {
  links: ListLink[]
  created: { url: string, expiresAt: string }
}

export interface LabelSummary {
  id: string
  name: string
  width: number
  height: number
  /** An uploaded ZPL file rather than a drawn label. */
  zpl: boolean
  updatedAt: string
}

export interface SavedLabel {
  id: string
  name: string
  design: SavedDesign
  version: number
  createdAt: string
  updatedAt: string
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

const label = (body: { label: SavedLabel }) => body.label
const list = (body: { list: ListDetail }) => body.list

export const api = {
  shippo: () => request<{ mode: ShippoMode | null }>('/api/shippo'),
  connectShippo: (token: string) => request<ShippoPage & { mode: ShippoMode }>('/api/shippo', { method: 'PUT', body: JSON.stringify({ token }) }),
  disconnectShippo: () => request<void>('/api/shippo', { method: 'DELETE' }),
  shippoLabels: (page: number) => request<ShippoPage>('/api/shippo/labels?page=' + page),
  me: () => request<Me>('/api/me'),
  applicationArtwork: () => request<Pick<AppSwitcherConfig, 'artwork'>>('/api/application-artwork'),
  lists: () => request<{ lists: ListSummary[] }>('/api/lists').then((body) => body.lists),
  list: (id: string) => request<{ list: ListDetail }>(`/api/lists/${id}`).then(list),
  create: (input: { name: string, settings?: Partial<ListSettings>, entries?: { lines: string[], include?: boolean }[] }) =>
    request<{ list: ListDetail }>('/api/lists', { method: 'POST', body: JSON.stringify(input) }).then(list),
  patch: (id: string, ops: Op[]) => request<{ list: ListDetail }>(`/api/lists/${id}`, { method: 'PATCH', body: JSON.stringify({ ops }) }).then(list),
  copy: (id: string, name?: string) =>
    request<{ list: ListDetail }>(`/api/lists/${id}/copy`, { method: 'POST', body: JSON.stringify(name ? { name } : {}) }).then(list),
  remove: (id: string) => request<void>(`/api/lists/${id}`, { method: 'DELETE' }),
  share: (id: string, email: string, role: Member['role'], invite = false) =>
    request<MembersChange>(`/api/lists/${id}/members`, { method: 'POST', body: JSON.stringify({ email, role, ...(invite ? { invite } : {}) }) }),
  invite: (id: string, memberId: string) =>
    request<MembersChange>(`/api/lists/${id}/members/${memberId}/invitation`, { method: 'POST', body: '{}' }),
  makeLink: (id: string, role: Member['role'], label: string) =>
    request<LinkMade>(`/api/lists/${id}/links`, { method: 'POST', body: JSON.stringify({ role, label }) }),
  cancelLink: (id: string, linkId: string) =>
    request<{ links: ListLink[] }>(`/api/lists/${id}/links/${linkId}`, { method: 'DELETE' }).then((body) => body.links),
  joinInfo: (code: string) => request<{ list: string, inviter: string | null, signUpUrl: string }>(`/api/join/${encodeURIComponent(code)}`),
  join: (code: string) => request<{ listId: string }>(`/api/join/${encodeURIComponent(code)}`, { method: 'POST', body: '{}' }).then((body) => body.listId),
  inviteAuthority: () => request<InviteAuthority>('/api/invitations'),
  setRole: (id: string, memberId: string, role: Member['role']) =>
    request<{ members: Member[] }>(`/api/lists/${id}/members/${memberId}`, { method: 'PATCH', body: JSON.stringify({ role }) }).then((body) => body.members),
  unshare: (id: string, memberId: string) =>
    request<{ members: Member[] } | undefined>(`/api/lists/${id}/members/${memberId}`, { method: 'DELETE' }).then((body) => body?.members ?? []),
  labels: () => request<{ labels: LabelSummary[] }>('/api/labels').then((body) => body.labels),
  label: (id: string) => request<{ label: SavedLabel }>(`/api/labels/${id}`).then(label),
  createLabel: (input: { name: string, design: SavedDesign }, owner?: string) => request<{ label: SavedLabel }>('/api/labels', {
    method: 'POST', body: JSON.stringify(input), headers: owner ? { 'X-Label-Owner': encodeURIComponent(owner) } : {},
  }).then(label),
  saveLabel: (id: string, input: { name: string, design: SavedDesign, version: number }) =>
    request<{ label: SavedLabel }>(`/api/labels/${id}`, { method: 'PUT', body: JSON.stringify(input) }).then(label),
  removeLabel: (id: string) => request<void>(`/api/labels/${id}`, { method: 'DELETE' }),
}
