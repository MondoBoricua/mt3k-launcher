import assert from 'node:assert/strict'
import {
  collapseCrossStoreDuplicates,
  countCrossStoreDuplicates,
  type CrossStoreRecord
} from '../src/shared/crossStoreDuplicates.ts'

const game = (id: string, name: string, extra: Partial<CrossStoreRecord> = {}): CrossStoreRecord => ({
  id,
  name,
  provider: id.split(':')[0],
  installed: false,
  ...extra
})
const ids = (records: readonly CrossStoreRecord[]): string[] => records.map((record) => record.id)

// 1. Same game in two stores: the installed copy is shown, order is kept.
const library = [
  game('steam:1', 'Hades'),
  game('gog:2', 'Stray'),
  game('epic:3', 'Hades', { installed: true }),
  game('xbox:4', 'Hades™')
]
const collapsed = collapseCrossStoreDuplicates(library)
assert.deepEqual(ids(collapsed.games), ['gog:2', 'epic:3'])
assert.equal(collapsed.hiddenCount, 2)
assert.equal(countCrossStoreDuplicates(library), 2)
assert.equal(library.length, 4, 'input is not mutated')

// 2. Tie-breakers after "installed": last played, play time, then store order.
assert.deepEqual(
  ids(
    collapseCrossStoreDuplicates([
      game('steam:1', 'Celeste', { lastPlayedTimestamp: 10 }),
      game('epic:2', 'Celeste', { lastPlayedTimestamp: 20 })
    ]).games
  ),
  ['epic:2']
)
assert.deepEqual(
  ids(
    collapseCrossStoreDuplicates([
      game('gog:1', 'Celeste', { playtimeMinutes: 5 }),
      game('epic:2', 'Celeste', { playtimeMinutes: 90 })
    ]).games
  ),
  ['epic:2']
)
assert.deepEqual(
  ids(collapseCrossStoreDuplicates([game('epic:2', 'Celeste'), game('steam:1', 'Celeste')]).games),
  ['steam:1']
)

// 3. Different editions keep their own card: only exact titles collapse.
const editions = [game('steam:1', 'Control'), game('epic:2', 'Control Ultimate Edition')]
assert.deepEqual(collapseCrossStoreDuplicates(editions), { games: editions, hiddenCount: 0 })

// 4. Local, retro and streaming entries never collapse, with a store copy or with each other.
const userManaged = [
  game('steam:1', 'Sonic Mania'),
  game('local:2', 'Sonic Mania'),
  game('retro:3', 'Sonic Mania'),
  game('retro:4', 'Sonic Mania'),
  game('moonlight:5', 'Sonic Mania'),
  game('playstation:6', 'Sonic Mania', { installed: true })
]
assert.deepEqual(collapseCrossStoreDuplicates(userManaged), { games: userManaged, hiddenCount: 0 })
assert.equal(countCrossStoreDuplicates(userManaged), 0)

// 5. Two entries of one store are not a cross-store duplicate.
const sameStore = [game('steam:1', 'Doom'), game('steam:2', 'Doom')]
assert.deepEqual(collapseCrossStoreDuplicates(sameStore), { games: sameStore, hiddenCount: 0 })

// 6. A title with no letters or digits has no key and is left alone.
const symbols = [game('steam:1', '™'), game('epic:2', '™')]
assert.deepEqual(collapseCrossStoreDuplicates(symbols), { games: symbols, hiddenCount: 0 })
assert.deepEqual(collapseCrossStoreDuplicates([]), { games: [], hiddenCount: 0 })

console.log('verify-cross-store-duplicates: ok')
