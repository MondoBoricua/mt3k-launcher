import assert from 'node:assert/strict'
import {
  STATISTICS_RECENT_DAYS,
  computeLibraryStatistics,
  type StatisticsGameInput
} from '../src/shared/libraryStatistics.ts'

const HOUR = 3_600_000
const now = new Date(2026, 11, 8, 18, 0, 0).getTime()
const at = (daysAgo: number, hour: number, minute = 0): number =>
  new Date(2026, 11, 8 - daysAgo, hour, minute, 0).getTime()
const game = (id: string, name: string, minutes: number, installed = true): StatisticsGameInput => ({
  id,
  name,
  provider: id.split(':')[0],
  installed,
  playtimeMinutes: minutes
})

const games = [
  game('steam:1', 'Hades', 600),
  game('steam:2', 'Celeste', 120, false),
  game('epic:3', 'Control', 0, false),
  { ...game('gog:4', 'Stray', 0), playtimeSeconds: 5_400 },
  { ...game('local:5', 'Homebrew', 30), playtimeMinutes: Number.NaN }
]
const session = (id: string, gameId: string, startedAt: number, endedAt: number, durationSeconds?: number) => ({
  id,
  gameId,
  startedAt,
  endedAt,
  durationSeconds: durationSeconds ?? Math.round((endedAt - startedAt) / 1_000)
})
const sessions = [
  session('a', 'steam:1', at(0, 10), at(0, 12)), // 2 h today
  session('b', 'steam:2', at(1, 23), at(0, 1)), // 1 h yesterday + 1 h today
  session('c', 'gog:4', at(3, 9), at(3, 12), 3_600), // 3 h open, 1 h counted: the last hour
  session('d', 'steam:1', at(40, 10), at(40, 15)), // outside the window
  session('e', 'gone:9', at(2, 10), at(2, 11)), // game no longer in the library
  session('f', 'steam:1', at(0, 17), at(0, 19)), // still running past "now": only 1 h counts
  session('bad', 'steam:1', at(0, 5), at(0, 4)), // ends before it starts
  session('zero', 'steam:1', at(0, 5), at(0, 6), 0)
]

const stats = computeLibraryStatistics(games, sessions, now)
assert.equal(stats.gameCount, 5)
assert.equal(stats.installedCount, 3)
assert.equal(stats.playedCount, 3)
assert.equal(stats.totalSeconds, 600 * 60 + 120 * 60 + 5_400)
assert.deepEqual(
  stats.topGames.map((entry) => [entry.name, entry.seconds]),
  [
    ['Hades', 36_000],
    ['Celeste', 7_200],
    ['Stray', 5_400]
  ]
)
assert.deepEqual(
  stats.providers.map((entry) => [entry.provider, entry.gameCount, entry.seconds]),
  [
    ['steam', 2, 43_200],
    ['gog', 1, 5_400],
    ['epic', 1, 0],
    ['local', 1, 0]
  ]
)

assert.equal(stats.recentDays.length, STATISTICS_RECENT_DAYS)
const day = (daysAgo: number): number => stats.recentDays[STATISTICS_RECENT_DAYS - 1 - daysAgo].seconds
assert.equal(stats.recentDays.at(-1)?.dayStart, at(0, 0))
assert.equal(stats.recentDays[0].dayStart, at(29, 0))
assert.equal(day(0), (2 + 1 + 1) * 3_600, 'today: session a, the after-midnight half of b, the elapsed hour of f')
assert.equal(day(1), 3_600, 'yesterday: the before-midnight half of b')
assert.equal(day(2), 3_600, 'sessions of a removed game still count as play time')
assert.equal(day(3), 3_600, 'only the counted duration of c')
assert.equal(stats.recentSeconds, 7 * 3_600)
assert.equal(stats.recentSessionCount, 5)
assert.deepEqual(
  stats.recentTopGames.map((entry) => [entry.name, entry.seconds]),
  [
    ['Hades', 3 * 3_600],
    ['Celeste', 2 * 3_600],
    ['Stray', 3_600]
  ],
  'removed games are not listed by name'
)

// Empty library: zeros, a full window of empty days, nothing thrown.
const empty = computeLibraryStatistics([], [], now)
assert.equal(empty.totalSeconds, 0)
assert.equal(empty.recentDays.length, STATISTICS_RECENT_DAYS)
assert.equal(empty.recentDays.every((entry) => entry.seconds === 0), true)
assert.deepEqual([empty.topGames, empty.providers, empty.recentTopGames], [[], [], []])

// At most five games per list, ties broken by name.
const many = Array.from({ length: 8 }, (_, index) => game(`steam:${index}`, `Game ${8 - index}`, 60))
assert.deepEqual(
  computeLibraryStatistics(many, [], now).topGames.map((entry) => entry.name),
  ['Game 1', 'Game 2', 'Game 3', 'Game 4', 'Game 5']
)
assert.equal(now - at(0, 18), 0)
assert.equal(HOUR, 3_600_000)

console.log('verify-library-statistics: ok')
