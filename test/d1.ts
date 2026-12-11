import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

type Value = string | number | null

interface FakeStatement {
  bind: (...values: Value[]) => FakeStatement
  all: <T>() => Promise<{ results: T[], success: boolean, meta: Record<string, unknown> }>
  first: <T>() => Promise<T | null>
  run: () => Promise<{ success: boolean, results: unknown[], meta: { changes: number } }>
  runSync: () => { success: boolean, results: unknown[], meta: { changes: number } }
}

/**
 * Just enough of D1, over in-memory SQLite with the real migrations: foreign keys on (D1
 * enforces them) and `batch` as one transaction that rolls back entirely if a statement fails.
 */
export function fakeD1(): D1Database & { raw: DatabaseSync } {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  const dir = join(import.meta.dirname, '..', 'migrations')
  for (const file of readdirSync(dir).sort()) {
    db.exec(readFileSync(join(dir, file), 'utf8'))
  }

  const statement = (sql: string, values: Value[] = []): FakeStatement => {
    const runSync = () => ({ success: true, results: [], meta: { changes: Number(db.prepare(sql).run(...values).changes) } })

    return {
      bind: (...next: Value[]) => statement(sql, next),
      all: async <T>() => ({ results: db.prepare(sql).all(...values) as T[], success: true, meta: {} }),
      first: async <T>() => (db.prepare(sql).get(...values) as T | undefined) ?? null,
      run: async () => runSync(),
      runSync,
    }
  }

  return {
    raw: db,
    prepare: (sql: string) => statement(sql),
    batch: async (statements: FakeStatement[]) => {
      db.exec('BEGIN')
      try {
        const results = statements.map((item) => item.runSync())
        db.exec('COMMIT')
        return results
      } catch (cause) {
        db.exec('ROLLBACK')
        throw cause
      }
    },
  } as unknown as D1Database & { raw: DatabaseSync }
}
