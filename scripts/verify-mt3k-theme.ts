import assert from 'node:assert/strict'
import { FREE_THEME_IDS } from '../src/shared/ipc.ts'
import { migrateMt3kTheme } from '../src/main/mt3kThemeMigration.ts'

assert.equal(FREE_THEME_IDS[0], 'mt3k')
for (const [name, stored, flag, expected] of [
  ['new installation', undefined, undefined, 'mt3k'],
  ['old default', 'midnight', undefined, 'mt3k'],
  ['explicit Midnight after migration', 'midnight', 1, 'midnight'],
  ['other theme', 'aurora', undefined, 'aurora'],
  ['invalid theme', 'unknown', 1, 'mt3k']
] as const) {
  assert.deepEqual(migrateMt3kTheme(stored, flag), { theme: expected, mt3kThemeMigration: 1 })
  console.log(name + ': passed')
}
