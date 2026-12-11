import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

type Value = string | number | null

/** Just enough of D1's API, over an in-memory SQLite database with the real migrations. */
export function fakeD1(): D1Database {
  const db = new DatabaseSync(':memory:')
  const dir = join(import.meta.dirname, '..', 'migrations')
  for (const file of readdirSync(dir).sort()) {
    db.exec(readFileSync(join(dir, file), 'utf8'))
  }

  const statement = (sql: string, values: Value[] = []) => ({
    bind: (...next: Value[]) => statement(sql, next),
    async all<T>() {
      return { results: db.prepare(sql).all(...values) as T[], success: true, meta: {} }
    },
    async first<T>() {
      return (db.prepare(sql).get(...values) as T | undefined) ?? null
    },
    async run() {
      const result = db.prepare(sql).run(...values)
      return { success: true, results: [], meta: { changes: Number(result.changes) } }
    },
  })

  return { prepare: (sql: string) => statement(sql) } as unknown as D1Database
}
