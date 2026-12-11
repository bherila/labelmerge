/** An in-memory KV namespace with expiry, metadata and paged listing, for the OAuth library. */
export function fakeKV(): KVNamespace & { writes: number, size: () => number } {
  const store = new Map<string, { value: string, metadata: unknown, expires: number | null }>()
  const now = () => Date.now() / 1000
  const live = (key: string) => {
    const entry = store.get(key)
    if (entry && entry.expires !== null && entry.expires <= now()) {
      store.delete(key)
      return undefined
    }
    return entry
  }
  const decode = (value: string, type: unknown) => {
    const kind = typeof type === 'string' ? type : (type as { type?: string } | undefined)?.type ?? 'text'
    if (kind === 'json') {
      return JSON.parse(value) as unknown
    }
    if (kind === 'arrayBuffer') {
      return new TextEncoder().encode(value).buffer
    }
    return value
  }

  const kv = {
    writes: 0,
    size: () => [...store.keys()].filter((key) => live(key)).length,
    async get(key: string, type?: unknown) {
      const entry = live(key)
      return entry ? decode(entry.value, type) : null
    },
    async getWithMetadata(key: string, type?: unknown) {
      const entry = live(key)
      return entry ? { value: decode(entry.value, type), metadata: entry.metadata ?? null, cacheStatus: null } : { value: null, metadata: null, cacheStatus: null }
    },
    async put(key: string, value: string | ArrayBuffer, options: { expiration?: number, expirationTtl?: number, metadata?: unknown } = {}) {
      kv.writes += 1
      const text = typeof value === 'string' ? value : new TextDecoder().decode(value)
      const expires = options.expiration ?? (options.expirationTtl === undefined ? null : now() + options.expirationTtl)
      store.set(key, { value: text, metadata: options.metadata ?? null, expires })
    },
    async delete(key: string) {
      kv.writes += 1
      store.delete(key)
    },
    async list(options: { prefix?: string, cursor?: string, limit?: number } = {}) {
      const prefix = options.prefix ?? ''
      const limit = options.limit ?? 1000
      const keys = [...store.keys()].filter((key) => key.startsWith(prefix) && live(key)).sort()
      const start = options.cursor ? Number(options.cursor) : 0
      const page = keys.slice(start, start + limit)
      const done = start + limit >= keys.length

      return {
        keys: page.map((name) => ({ name, expiration: store.get(name)!.expires ?? undefined, metadata: store.get(name)!.metadata ?? undefined })),
        list_complete: done,
        ...(done ? {} : { cursor: String(start + limit) }),
        cacheStatus: null,
      }
    },
  }

  return kv as unknown as KVNamespace & { writes: number, size: () => number }
}
