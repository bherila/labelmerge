import { MAX_ENTRIES, cleanLines, cleanName, normalizeListSettings, parseOps } from '../src/lib/entries'
import { BadRequest, json } from './http'
import { linksOf } from './links'
import { membersOf } from './members'
import * as store from './store'

function fields(body: unknown): Record<string, unknown> {
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : {}
}

function storeError(cause: unknown): Response {
  if (cause instanceof store.StoreError) {
    return json({ error: cause.code, message: cause.message, ...cause.detail }, cause.status)
  }
  throw cause
}

export async function index(db: D1Database, subject: string): Promise<Response> {
  return json({ lists: await store.index(db, subject) })
}

export async function show(db: D1Database, subject: string, id: string): Promise<Response> {
  const found = await store.access(db, id, subject)
  if (!found) {
    return json({ error: 'not_found', message: 'No such list.' }, 404)
  }
  const { row, role, memberId } = found
  const document = store.documentOf(row)
  const people = await store.namesFor(db, [row.owner_subject, row.updated_by, ...document.entries.map((entry) => entry.updatedBy)])
  // Only the owner sees who else has the list; a member gets their own membership, to leave it.
  const sharing = role === 'owner' ? { members: await membersOf(db, row.id), links: await linksOf(db, row.id) } : { membershipId: memberId }

  return json({
    list: {
      id: row.id,
      role,
      ownerSubject: row.owner_subject,
      version: row.version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      updatedBy: row.updated_by,
      ...document,
      people,
      ...sharing,
    },
  })
}

export async function create(db: D1Database, subject: string, body: unknown): Promise<Response> {
  const input = fields(body)
  const name = cleanName(input.name)
  if (!name) {
    throw new BadRequest('invalid_name', 'Give the list a name of 1 to 120 characters.')
  }
  const raw = input.entries ?? []
  if (!Array.isArray(raw) || raw.length > MAX_ENTRIES) {
    throw new BadRequest('invalid_entries', `A list can have at most ${MAX_ENTRIES} addresses.`)
  }
  const entries = raw.map((item: unknown) => {
    const entry = fields(item)
    const lines = cleanLines(entry.lines)
    if (!lines || (entry.include !== undefined && typeof entry.include !== 'boolean')) {
      throw new BadRequest('invalid_entries', 'Each address needs 1 to 12 lines of at most 200 characters.')
    }

    return { lines, include: entry.include !== false }
  })

  try {
    const id = await store.create(db, subject, name, normalizeListSettings(input.settings), entries)
    const response = await show(db, subject, id)

    return new Response(response.body, { status: 201, headers: response.headers })
  } catch (cause) {
    return storeError(cause)
  }
}

export async function update(db: D1Database, subject: string, id: string, body: unknown): Promise<Response> {
  const ops = parseOps(fields(body).ops)
  if (!ops) {
    throw new BadRequest('invalid_ops', 'The changes were not understood.')
  }
  try {
    await store.patch(db, id, subject, ops)
  } catch (cause) {
    const response = storeError(cause)
    if (response.status !== 409) {
      return response
    }
    // Hand back the current list with a conflict, so the editor can show what changed.
    const current = await show(db, subject, id)
    const conflict = await response.json() as Record<string, unknown>
    const latest = current.ok ? await current.json() as Record<string, unknown> : {}

    return json({ ...conflict, ...latest }, 409)
  }

  return show(db, subject, id)
}

export async function copy(db: D1Database, subject: string, id: string, body: unknown): Promise<Response> {
  const requested = fields(body).name
  const name = requested === undefined ? null : cleanName(requested)
  if (requested !== undefined && !name) {
    throw new BadRequest('invalid_name', 'Give the copy a name of 1 to 120 characters.')
  }
  try {
    const copyId = await store.copy(db, id, subject, name)
    const response = await show(db, subject, copyId)

    return new Response(response.body, { status: 201, headers: response.headers })
  } catch (cause) {
    return storeError(cause)
  }
}

export async function destroy(db: D1Database, subject: string, id: string): Promise<Response> {
  try {
    await store.remove(db, id, subject)
  } catch (cause) {
    return storeError(cause)
  }

  return new Response(null, { status: 204, headers: { 'Cache-Control': 'private, no-store' } })
}
