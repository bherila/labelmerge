import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker'
import { z } from 'zod'

import { MAX_ENTRIES, MAX_LINE_LENGTH, MAX_NAME_LENGTH, cleanLines, newEntryId } from '../src/lib/entries'
import { MAX_FONT_SIZE, MAX_THERMAL_FONT_SIZE, MAX_HORIZONTAL_MARGIN, MAX_LINES_PER_LABEL, MAX_VERTICAL_MARGIN, MIN_FONT_SIZE } from '../src/lib/layout'
import { PARSER_MODES, type ParserMode, parseLabels } from '../src/lib/parser'
import { quickLinkHash } from '../src/lib/quickLink'
import { AVERY, SHEETS, isA4, labelsPerPage, sheetSize } from '../src/lib/sheets'
import { type Env, invitationConfig } from './env'
import { BadRequest } from './http'
import { pendingAddresses, revokeUnshared } from './invitations'
import { revokeEnded } from './links'
import * as lists from './lists'
import * as members from './members'
import { type AgentProps, BASE_SCOPE, SCOPES, type Scope, appOrigin, isScope } from './oauth'
import { overSubjectLimit } from './session'
import { personExists } from './store'

/**
 * MCP at /api/v1/mcp (streamable HTTP, stateless: a fresh server per request, so no Durable
 * Objects). Every tool calls the same handler as the website's own API, so validation, roles and
 * limits are the same, and answers with links into the site: the PDF is always made in the
 * browser, so an assistant hands the person a link rather than a file.
 */

const MAX_QUICK_LINK_CHARS = 24_000

type Json = Record<string, unknown>

interface Context {
  env: Env
  props: AgentProps
  scopes: Set<Scope>
  origin: string
}

class ToolError extends Error {}

function result(data: Json): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data }
}

function failure(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}

/** A website API response as tool data; its error message passes through unchanged. */
async function body(response: Response): Promise<Json> {
  const data = response.status === 204 ? {} : await response.json() as Json
  if (!response.ok) {
    throw new ToolError(typeof data.message === 'string' ? data.message : `Request failed (${response.status}).`)
  }

  return data
}

function links(origin: string, id: string) {
  return { url: `${origin}/lists/${id}`, printUrl: `${origin}/lists/${id}?print=1` }
}

/** A list as an assistant needs it: entries with the ids and revisions edits must name. */
function shapeList(origin: string, data: Json): Json {
  const list = data.list as Json & { id: string, entries: Json[], people: Record<string, string> }
  const name = (subject: unknown) => (typeof subject === 'string' ? list.people[subject] : undefined) ?? null

  return {
    id: list.id,
    name: list.name,
    role: list.role,
    ...(list.membershipId ? { membershipId: list.membershipId } : {}),
    owner: name(list.ownerSubject),
    version: list.version,
    updatedAt: list.updatedAt,
    updatedBy: name(list.updatedBy),
    settings: list.settings,
    entryCount: list.entries.length,
    includedCount: list.entries.filter((entry) => entry.include !== false).length,
    entries: list.entries.map((entry) => ({ id: entry.id, rev: entry.rev, include: entry.include, lines: entry.lines })),
    ...(list.members ? { members: list.members } : {}),
    ...links(origin, list.id),
  }
}

const copiesSchema = z.number().int().min(1).max(100).optional().describe('Total copies of the first included address. Each remaining address prints once.')
const linesSchema = z.array(z.string().max(MAX_LINE_LENGTH)).min(1).max(12)
  .describe('The address lines, top to bottom, e.g. ["Jane Doe", "12 Main St", "Springfield, IL 62701"].')
const addressSchema = z.object({
  lines: linesSchema,
  include: z.boolean().optional().describe('Whether it prints; false keeps it in the list unticked. Default true.'),
})
const settingsSchema = z.object({
  sheet: z.enum(Object.keys(SHEETS) as [string, ...string[]]).optional().describe('Avery sheet number, such as 5160 (US Letter) or L7160 (A4), or a thermal label size such as thermal-4x6; see sheets_list.'),
  fontSize: z.number().min(MIN_FONT_SIZE).max(MAX_THERMAL_FONT_SIZE).optional().describe(`Point size, up to ${MAX_FONT_SIZE} on Avery sheets and ${MAX_THERMAL_FONT_SIZE} on thermal labels; text shrinks automatically to fit.`),
  horizontalMargin: z.number().min(0).max(MAX_HORIZONTAL_MARGIN).optional().describe('Extra inches on both the left and right of each label.'),
  verticalMargin: z.number().min(0).max(MAX_VERTICAL_MARGIN).optional().describe('Extra inches on both the top and bottom of each label.'),
  verticalAlign: z.enum(['top', 'center']).optional(),
  boldFirstLine: z.boolean().optional(),
}).describe('Print layout saved with the list.')
const importText = {
  text: z.string().max(1_000_000).optional().describe('Addresses as pasted text instead of `addresses`: one per block separated by blank lines, or one per row with tab or comma separated fields.'),
  format: z.enum(PARSER_MODES as unknown as [ParserMode, ...ParserMode[]]).optional().describe('How to read `text`: auto (default), delimited (one per row) or blocks (blank-line separated).'),
}

function addressesFrom(input: { addresses?: { lines: string[], include?: boolean }[], text?: string, format?: ParserMode }): { lines: string[], include: boolean }[] {
  if (input.addresses && input.text !== undefined) {
    throw new ToolError('Send either addresses or text, not both.')
  }
  const found = input.text !== undefined
    ? parseLabels(input.text, input.format ?? 'auto').map((lines) => ({ lines, include: true }))
    : (input.addresses ?? []).map((address) => ({ lines: address.lines, include: address.include !== false }))
  if (found.length > MAX_ENTRIES) {
    throw new ToolError(`A list can have at most ${MAX_ENTRIES.toLocaleString('en-US')} addresses; this has ${found.length.toLocaleString('en-US')}.`)
  }

  return found
}

type Handler<T> = (input: T, context: Context) => Promise<Json>

interface Tool<T extends z.ZodRawShape> {
  name: string
  title: string
  description: string
  scope: Scope
  input: T
  annotations: { readOnlyHint?: boolean, destructiveHint?: boolean, idempotentHint?: boolean, openWorldHint?: boolean }
  run: Handler<z.infer<z.ZodObject<T>>>
}

function tool<T extends z.ZodRawShape>(definition: Tool<T>): Tool<T> {
  return definition
}

/** Names and scopes of every tool, filled in below, for context_get. */
const catalog: { name: string, scope: Scope }[] = []

const listId = z.string().uuid().describe('The list id, from lists_list.')

/** Every tool, in the order they are listed. `scope` is the permission a connection needs. */
export const TOOLS = [
  tool({
    name: 'context_get',
    title: 'Who is connected',
    description: 'The signed-in person, what this connection may do (and what it may not, with the reason), the limits, and the site\'s address.',
    scope: 'lists:read',
    input: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (_input, { props, scopes, origin }) => ({
      account: { email: props.email },
      site: origin,
      tools: catalog.map((entry) => ({ name: entry.name, available: scopes.has(entry.scope), ...(scopes.has(entry.scope) ? {} : { withheld: { reason: 'scope', scope: entry.scope, description: SCOPES[entry.scope] } }) })),
      limits: { addressesPerList: MAX_ENTRIES, linesPerAddress: 12, charactersPerLine: MAX_LINE_LENGTH, listNameLength: MAX_NAME_LENGTH, ownedLists: 200, peoplePerList: 25 },
      notes: 'PDFs are made in the browser. Give the person printUrl (a saved list) or the link from labels_quick_link; opening it makes the PDF.',
    }),
  }),
  tool({
    name: 'sheets_list',
    title: 'Supported label sheets',
    description: 'The Avery sheets (US Letter and A4) and single thermal labels labelmerge prints on, with paper, shape, label size and labels per page. Ask which paper the person has when it is not clear. A thermal label prints from a PDF or, on a Zebra-compatible printer, from a ZPL file the page makes.',
    scope: 'lists:read',
    input: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (_, { origin }) => ({
      sheets: Object.entries(SHEETS).map(([sheet, spec]) => {
        const family = AVERY.find((item) => item.spec === spec)
        return {
          sheet, thermal: spec.thermal, labelWidthInches: spec.labelWidth, labelHeightInches: spec.labelHeight, perPage: labelsPerPage(spec),
          columns: spec.columns, rows: spec.rows, size: sheetSize(spec), shape: spec.shape ?? 'rectangle', ...(!spec.thermal && { paper: isA4(spec) ? 'A4' : 'US Letter' }),
          ...(family && { template: family.products[0], purpose: family.purpose, designerUrl: new URL(`/labels/new?mode=return&sheet=${sheet}`, origin).href }),
        }
      }),
    }),
  }),
  tool({
    name: 'lists_list',
    title: 'List saved lists',
    description: 'Lists this person owns and lists shared with them, with links.',
    scope: 'lists:read',
    input: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (_input, { env, props, origin }) => {
      await members.claimWaitingShares(env, props)
      const data = await body(await lists.index(env.DB, props.sub))
      return { lists: (data.lists as (Json & { id: string })[]).map((list) => ({ ...list, ...links(origin, list.id) })) }
    },
  }),
  tool({
    name: 'lists_get',
    title: 'Read a list',
    description: 'A list with every address (each with the id and rev that edits name), its print settings and, for the owner, who it is shared with.',
    scope: 'lists:read',
    input: { id: listId },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async ({ id }, { env, props, origin }) => {
      let response = await lists.show(env.DB, props.sub, id)
      if (response.status === 404 && props.ev) {
        await members.claimWaitingShares(env, props)
        response = await lists.show(env.DB, props.sub, id)
      }
      return shapeList(origin, await body(response))
    },
  }),
  tool({
    name: 'lists_create',
    title: 'Create or import a list',
    description: 'Saves a new list, optionally with addresses (structured, or pasted text to parse) and print settings. Returns its links.',
    scope: 'lists:write',
    input: {
      name: z.string().min(1).max(MAX_NAME_LENGTH),
      addresses: z.array(addressSchema).max(MAX_ENTRIES).optional(),
      ...importText,
      settings: settingsSchema.optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: async (input, { env, props, origin }) => {
      const entries = addressesFrom(input)
      return shapeList(origin, await body(await lists.create(env.DB, props.sub, { name: input.name, settings: input.settings, entries })))
    },
  }),
  tool({
    name: 'lists_add_addresses',
    title: 'Add addresses to a list',
    description: 'Appends addresses (structured, or pasted text to parse) to the end of a list.',
    scope: 'lists:write',
    input: { id: listId, addresses: z.array(addressSchema).max(MAX_ENTRIES).optional(), ...importText },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: async (input, { env, props, origin }) => {
      const entries = addressesFrom(input)
      if (entries.length === 0) {
        throw new ToolError('There were no addresses to add.')
      }
      const current = shapeList(origin, await body(await lists.show(env.DB, props.sub, input.id)))
      let after = (current.entries as { id: string }[]).at(-1)?.id ?? null
      const ops = entries.map((entry) => {
        const id = newEntryId()
        const op = { op: 'add', id, after, lines: entry.lines, include: entry.include }
        after = id
        return op
      })
      return shapeList(origin, await body(await lists.update(env.DB, props.sub, input.id, { ops })))
    },
  }),
  tool({
    name: 'lists_edit',
    title: 'Change a list',
    description: 'Applies changes in order, all or nothing: rename, print settings, and editing, unticking, moving or removing addresses. Address changes name the entry id and its rev from lists_get; if someone changed that address since, nothing is saved and the current list comes back to retry with.',
    scope: 'lists:write',
    input: {
      id: listId,
      changes: z.array(z.discriminatedUnion('op', [
        z.object({ op: z.literal('rename'), name: z.string().min(1).max(MAX_NAME_LENGTH) }),
        z.object({ op: z.literal('settings'), settings: settingsSchema }),
        z.object({ op: z.literal('update'), id: z.string(), rev: z.number().int(), lines: linesSchema.optional(), include: z.boolean().optional() }),
        z.object({ op: z.literal('remove'), id: z.string(), rev: z.number().int() }),
        z.object({ op: z.literal('move'), id: z.string(), after: z.string().nullable().describe('Entry id to place it after, or null for the top.') }),
      ])).min(1).max(2000),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    run: async ({ id, changes }, { env, props, origin }) => {
      const needsCurrent = changes.some((change) => change.op === 'settings')
      const current = needsCurrent ? shapeList(origin, await body(await lists.show(env.DB, props.sub, id))) : null
      let settings = current?.settings as Json | undefined
      const ops = changes.map((change) => {
        if (change.op !== 'settings') return change
        settings = { ...settings, ...change.settings }
        return { op: 'settings', settings }
      })
      const response = await lists.update(env.DB, props.sub, id, { ops })
      if (response.status === 409) {
        const data = await response.json() as Json
        return { saved: false, conflict: data.conflict ?? null, message: data.message ?? 'The list changed meanwhile; nothing was saved.', current: data.list ? shapeList(origin, data) : null }
      }
      return { saved: true, ...shapeList(origin, await body(response)) }
    },
  }),
  tool({
    name: 'lists_copy',
    title: 'Copy a list',
    description: 'Makes a copy you own, of your list or one shared with you.',
    scope: 'lists:write',
    input: { id: listId, name: z.string().min(1).max(MAX_NAME_LENGTH).optional() },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: async ({ id, name }, { env, props, origin }) => shapeList(origin, await body(await lists.copy(env.DB, props.sub, id, name === undefined ? {} : { name }))),
  }),
  tool({
    name: 'lists_delete',
    title: 'Delete a list',
    description: 'Deletes a list you own, for everyone it is shared with. It cannot be undone, so confirm with the person first and pass confirm: true.',
    scope: 'lists:write',
    input: { id: listId, confirm: z.literal(true).describe('Must be true: the person agreed to delete it.') },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    run: async ({ id }, { env, props }) => {
      const waiting = await pendingAddresses(env.DB, id)
      await body(await lists.destroy(env.DB, props.sub, id))
      await revokeUnshared(env.DB, invitationConfig(env), props.sub, waiting)
      await revokeEnded(env.DB, invitationConfig(env), props.sub)
      return { deleted: true, id }
    },
  }),
  tool({
    name: 'lists_share',
    title: 'Share a list',
    description: 'Gives someone access to a list you own by email address: they see it once they sign in to labelmerge with that verified address. This tool sends no email, so tell them, with the list link. Inviting someone who does not use labelmerge yet is done by the owner on the website, in the list’s sharing panel.',
    scope: 'lists:share',
    input: { id: listId, email: z.string().email().max(254), role: z.enum(['viewer', 'editor']).describe('viewer can print; editor can also change addresses.') },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: async ({ id, email, role }, { env, props, origin }) => ({ ...await body(await members.add(env.DB, props.sub, props.email, id, { email, role })), ...links(origin, id) }),
  }),
  tool({
    name: 'lists_set_member_role',
    title: 'Change someone\'s access',
    description: 'Switches a person on your list between viewer and editor. memberId comes from lists_get.',
    scope: 'lists:share',
    input: { id: listId, memberId: z.string().uuid(), role: z.enum(['viewer', 'editor']) },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: async ({ id, memberId, role }, { env, props }) => body(await members.update(env.DB, props.sub, id, memberId, { role })),
  }),
  tool({
    name: 'lists_remove_member',
    title: 'Remove someone\'s access',
    description: 'Removes a person from your list, or, with your own membershipId from lists_get, leaves a list shared with you.',
    scope: 'lists:share',
    input: { id: listId, memberId: z.string().uuid() },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    run: async ({ id, memberId }, { env, props }) => {
      await body(await members.remove(env.DB, props.sub, id, memberId, invitationConfig(env)))
      return { removed: true, id, memberId }
    },
  }),
  tool({
    name: 'labels_print_link',
    title: 'Link to print a saved list',
    description: 'A link that opens the list and makes its PDF in the browser, with the ticked addresses and saved layout. skip leaves the first labels of the sheet blank (for a part-used sheet); copies repeats only the first included address, for return labels.',
    scope: 'lists:read',
    input: { id: listId, skip: z.number().int().min(0).max(79).optional(), copies: copiesSchema },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async ({ id, skip, copies }, { env, props, origin }) => {
      const list = shapeList(origin, await body(await lists.show(env.DB, props.sub, id)))
      const url = new URL(list.printUrl as string)
      if (skip) {
        url.searchParams.set('skip', String(skip))
      }
      if (copies && copies > 1) {
        url.searchParams.set('copies', String(copies))
      }
      return { name: list.name, addresses: list.includedCount, settings: list.settings, printUrl: url.toString() }
    },
  }),
  tool({
    name: 'labels_quick_link',
    title: 'Link to print addresses without saving',
    description: 'A link that opens Quick labels with these addresses and settings filled in, nothing saved. copies repeats only the first included address. The addresses travel in the part of the link after #, which the browser never sends to the server. For long lists, save one with lists_create and use its printUrl instead.',
    scope: 'lists:read',
    input: {
      addresses: z.array(addressSchema).max(MAX_ENTRIES).optional(),
      ...importText,
      settings: settingsSchema.extend({ skip: z.number().int().min(0).max(79).optional(), copies: copiesSchema }).optional(),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (input, { origin }) => {
      const entries = addressesFrom(input).filter((entry) => entry.include)
      if (entries.length === 0) {
        throw new ToolError('There were no addresses to print.')
      }
      const labels = entries.map((entry, index) => {
        const lines = cleanLines(entry.lines)
        if (!lines) {
          throw new ToolError(`Address ${index + 1} needs 1–${MAX_LINES_PER_LABEL} lines of at most ${MAX_LINE_LENGTH} characters each.`)
        }
        return lines
      })
      const url = `${origin}/quick${quickLinkHash({ labels, settings: input.settings ?? {} })}`
      if (url.length > MAX_QUICK_LINK_CHARS) {
        throw new ToolError(`That is too long for a link (${entries.length} addresses). Save it as a list with lists_create and give the person its printUrl.`)
      }
      return { addresses: entries.length, url }
    },
  }),
]

catalog.push(...TOOLS.map(({ name, scope }) => ({ name, scope })))

function server(context: Context): McpServer {
  const mcp = new McpServer(
    { name: 'labelmerge', title: 'labelmerge address labels', version: '1.0.0' },
    {
      jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
      instructions: 'Address lists, printed on Avery sheets or thermal labels. Read with lists_list and lists_get; import with lists_create or lists_add_addresses. PDFs are made in the browser: give the person a printUrl (labels_print_link) or a labels_quick_link link to open.',
    },
  )
  // A connection lists only what it was granted; context_get says what is withheld and why.
  for (const entry of TOOLS) {
    if (!context.scopes.has(entry.scope)) {
      continue
    }
    mcp.registerTool(entry.name, { title: entry.title, description: entry.description, inputSchema: entry.input, annotations: { title: entry.title, ...entry.annotations } }, async (input: unknown) => {
      try {
        if (entry.scope !== BASE_SCOPE && await overSubjectLimit(context.env, context.props.sub)) {
          return failure('Too many changes in a short time, so this one was not made. Wait a minute, then try again.')
        }
        return result(await (entry.run as Handler<unknown>)(input, context))
      } catch (cause) {
        if (cause instanceof ToolError || cause instanceof BadRequest) {
          return failure(cause.message)
        }
        console.error('mcp tool failed', entry.name, cause instanceof Error ? cause.message : 'unknown')
        return failure('Something went wrong on labelmerge. Try again.')
      }
    })
  }

  return mcp
}

/** The OAuth library has already checked the token; `ctx.props` holds who it acts for. */
export const mcpHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const props = ctx.props as AgentProps
    const auth = (ctx as ExecutionContext & { auth?: { scope?: string[] } }).auth
    // A person the provider has deleted keeps no access, even before their tokens expire.
    if (!await personExists(env.DB, props.sub)) {
      return new Response(JSON.stringify({ error: 'invalid_token', error_description: 'This account is gone. Connect again.' }), { status: 401, headers: { 'Content-Type': 'application/json' } })
    }
    const scopes = new Set((auth?.scope ?? []).filter(isScope))
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    await server({ env, props, scopes, origin: appOrigin(env) }).connect(transport)

    return transport.handleRequest(request)
  },
}
