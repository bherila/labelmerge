import { spawnSync } from 'node:child_process'
import { expect, it } from 'vitest'

// Run the real stdin and exit-code path, replacing fetch before the CLI loads.
const input = 'shippo_test_' + 'sample'.repeat(4)
function check(key: string, mock: string) {
  const preload = 'data:text/javascript,' + encodeURIComponent('globalThis.fetch = async () => { ' + mock + ' }')
  const result = spawnSync(process.execPath, ['--import', preload, 'scripts/check-shippo.mjs'], {
    input: key + '\n', encoding: 'utf8', timeout: 10000,
  })
  expect(result.error).toBeUndefined()
  expect(result.stdout + result.stderr).not.toContain(key)
  expect(result.stdout + result.stderr).not.toContain('private-response')
  return { exit: result.status, output: JSON.parse(result.stdout) }
}

it('reports an empty first page separately from a failed request', () => {
  expect(check(input, 'return Response.json({ results: [] })')).toEqual({
    exit: 2, output: { status: 'listed_only', successful: 0, supported: 0 },
  })
})

it('refuses live input before fetching and redacts provider failures', () => {
  const failure = "throw new Error('private-response')"
  expect(check(input.replace('_test_', '_live_'), failure)).toEqual({ exit: 1, output: { status: 'test_key_required' } })
  expect(check(input, failure)).toEqual({ exit: 1, output: { status: 'request_failed' } })
})
