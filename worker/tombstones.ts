import { type Env, providerConfig } from './env'
import { revokeAllGrants } from './oauth'
import { pruneInvitations } from './invitations'
import { forgetPerson } from './store'
import { acknowledgeTombstone, pendingTombstones } from './provider'

const MAX_PAGES_PER_RUN = 10

/**
 * Delete what people deleted at the identity provider left here (their lists, memberships, name,
 * agent connections), then acknowledge each
 * deletion. A deletion is acknowledged only after it is committed here; one that fails is left
 * for the next run, and the cursor still moves past it so it cannot hide later pages.
 */
export async function reconcileTombstones(env: Env): Promise<{ deleted: number, failed: number }> {
  const config = providerConfig(env)
  let deleted = 0
  let failed = 0
  if (!config) {
    return { deleted, failed }
  }

  let cursor: string | null = null
  for (let page = 0; page < MAX_PAGES_PER_RUN; page += 1) {
    const result = await pendingTombstones(config, cursor)
    for (const tombstone of result.tombstones) {
      try {
        await forgetPerson(env.DB, tombstone.subject)
        await revokeAllGrants(env, tombstone.subject)
        await acknowledgeTombstone(config, tombstone.id)
        deleted += 1
      } catch (cause) {
        failed += 1
        console.error('tombstone not reconciled', tombstone.id, cause instanceof Error ? cause.message : 'unknown')
      }
    }
    cursor = result.nextCursor
    if (cursor === null) {
      break
    }
  }

  try {
    await pruneInvitations(env.DB)
  } catch (cause) {
    console.warn('expired invitations not pruned', cause instanceof Error ? cause.message : 'unknown')
  }

  if (deleted > 0 || failed > 0) {
    console.log('tombstones reconciled', { deleted, failed })
  }

  return { deleted, failed }
}
