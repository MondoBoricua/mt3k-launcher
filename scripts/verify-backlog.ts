/**
 * Verifica la lógica pura del backlog y del tiempo jugado manual.
 * Sin Electron: tipos, validación IPC, sanitizado de almacenamiento,
 * proyección del tiempo manual y ordenaciones de la vista Backlog.
 */
import assert from 'node:assert/strict'
import { validateGameMetadataUpdate } from '../src/main/library/gameMetadataInput.ts'
import {
  BACKLOG_SORT_ORDERS,
  MAX_MANUAL_PLAYTIME_SECONDS,
  backlogGameCount,
  compareBacklogGames,
  estimatedCompletionMinutes,
  isBacklogGame,
  isBacklogSortOrder,
  normalizeGameBacklogStatus,
  normalizeManualPlaytimeSeconds,
  projectManualPlaytime,
  sortBacklogGames
} from '../src/shared/gameBacklog.ts'

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

// --- Estados válidos ------------------------------------------------------
assert.deepEqual(normalizeGameBacklogStatus('backlog'), 'backlog')
assert.deepEqual(normalizeGameBacklogStatus('playing'), 'playing')
assert.deepEqual(normalizeGameBacklogStatus('completed'), 'completed')
assert.deepEqual(normalizeGameBacklogStatus('abandoned'), 'abandoned')
assert.deepEqual(normalizeGameBacklogStatus('later'), 'later')
assert.equal(normalizeGameBacklogStatus('favorite'), undefined)
assert.equal(normalizeGameBacklogStatus(undefined), undefined)
assert.equal(normalizeGameBacklogStatus(null), undefined)
assert.equal(normalizeGameBacklogStatus(''), undefined)
assert.equal(normalizeGameBacklogStatus(42), undefined)

// --- Tiempo manual --------------------------------------------------------
assert.equal(normalizeManualPlaytimeSeconds(0), 0)
assert.equal(normalizeManualPlaytimeSeconds(3600), 3600)
assert.equal(normalizeManualPlaytimeSeconds(MAX_MANUAL_PLAYTIME_SECONDS), MAX_MANUAL_PLAYTIME_SECONDS)
assert.equal(normalizeManualPlaytimeSeconds(MAX_MANUAL_PLAYTIME_SECONDS + 1), MAX_MANUAL_PLAYTIME_SECONDS)
assert.equal(normalizeManualPlaytimeSeconds(-1), undefined)
assert.equal(normalizeManualPlaytimeSeconds(1.5), undefined)
assert.equal(normalizeManualPlaytimeSeconds('60'), undefined)
assert.equal(normalizeManualPlaytimeSeconds(Number.NaN), undefined)

assert.deepEqual(projectManualPlaytime({ playtimeMinutes: 120 }), { playtimeSeconds: 7200, playtimeMinutes: 120 })
assert.equal(validateGameMetadataUpdate({ gameId: 'steam:1', manualPlaytimeSeconds: undefined }).manualPlaytimeSeconds, undefined)

// La proyección: el manual sustituye lo mostrado y conserva el automático.
assert.deepEqual(
  projectManualPlaytime({ playtimeSeconds: 7200, playtimeMinutes: 120 }),
  { playtimeSeconds: 7200, playtimeMinutes: 120 },
  'sin ajuste manual el total mostrado es el automático'
)
assert.deepEqual(
  projectManualPlaytime({ playtimeSeconds: 7200, playtimeMinutes: 120, manualPlaytimeSeconds: 90 }),
  { playtimeSeconds: 90, playtimeMinutes: 1.5, automaticPlaytimeSeconds: 7200 },
  'con ajuste manual el total mostrado es el manual y el automático queda visible'
)

// --- Validación del canal IPC --------------------------------------------
const statusUpdate = validateGameMetadataUpdate({ gameId: 'steam:1', backlogStatus: 'backlog' })
assert.equal(statusUpdate.backlogStatus, 'backlog')
const clearUpdate = validateGameMetadataUpdate({ gameId: 'steam:1', backlogStatus: null })
assert.equal(clearUpdate.backlogStatus, null)
assert.equal('backlogStatus' in validateGameMetadataUpdate({ gameId: 'steam:1' }), false)
assert.throws(() => validateGameMetadataUpdate({ gameId: 'steam:1', backlogStatus: 'wrong' }))
assert.throws(() => validateGameMetadataUpdate({ gameId: 'steam:1', backlogStatus: 1 }))

const playtimeUpdate = validateGameMetadataUpdate({
  gameId: 'steam:1',
  manualPlaytimeSeconds: 90 * 60 + 30 * 60
})
assert.equal(playtimeUpdate.manualPlaytimeSeconds, 120 * 60)
const zeroUpdate = validateGameMetadataUpdate({ gameId: 'steam:1', manualPlaytimeSeconds: 0 })
assert.equal(zeroUpdate.manualPlaytimeSeconds, 0, 'cero explícito es un ajuste manual válido')
const resetPlaytime = validateGameMetadataUpdate({ gameId: 'steam:1', manualPlaytimeSeconds: null })
assert.equal(resetPlaytime.manualPlaytimeSeconds, null)
assert.equal(
  'manualPlaytimeSeconds' in validateGameMetadataUpdate({ gameId: 'steam:1' }),
  false
)
assert.throws(() => validateGameMetadataUpdate({ gameId: 'steam:1', manualPlaytimeSeconds: -5 }))
assert.throws(() =>
  validateGameMetadataUpdate({
    gameId: 'steam:1',
    manualPlaytimeSeconds: MAX_MANUAL_PLAYTIME_SECONDS + 60
  })
)
assert.throws(() => validateGameMetadataUpdate({ gameId: 'steam:1', manualPlaytimeSeconds: 1.5 }))
// Un payload mixto (metadatos + estado) sigue validando todo.
const mixed = validateGameMetadataUpdate({
  gameId: 'steam:1',
  backlogStatus: 'playing',
  manualPlaytimeSeconds: 60,
  metadata: { summary: 'Resumen manual' }
})
assert.equal(mixed.backlogStatus, 'playing')
assert.equal(mixed.manualPlaytimeSeconds, 60)
assert.equal(mixed.metadata?.summary, 'Resumen manual')

// --- Vista Backlog: pertenencia y conteo ---------------------------------
const games = [
  {
    id: 'a',
    name: 'A longtime adventure',
    backlogStatus: 'backlog' as const,
    backlogStatusAt: 1000,
    metadata: { completionTimes: { state: 'available', mainStoryMinutes: 600 } }
  },
  {
    id: 'b',
    name: 'B short tale',
    backlogStatus: 'backlog' as const,
    backlogStatusAt: 3000,
    metadata: { completionTimes: { state: 'available', mainStoryMinutes: 120 } }
  },
  {
    id: 'c',
    name: 'C endless grind',
    backlogStatus: 'backlog' as const,
    backlogStatusAt: 2000,
    metadata: { completionTimes: { state: 'available', mainStoryMinutes: 400 } }
  },
  {
    id: 'd',
    name: 'D no data yet',
    backlogStatus: 'backlog' as const,
    backlogStatusAt: 2500
  },
  { id: 'e', name: 'E just playing', backlogStatus: 'playing' as const },
  { id: 'f', name: 'F untouched' }
]
assert.equal(isBacklogGame(games[0]), true)
assert.equal(isBacklogGame(games[4]), false)
assert.equal(isBacklogGame(games[5]), false)
assert.equal(backlogGameCount(games), 4)
assert.deepEqual(
  games.filter(isBacklogGame).map((game) => game.id),
  ['a', 'b', 'c', 'd']
)

// --- Ordenaciones ---------------------------------------------------------
assert.deepEqual([...BACKLOG_SORT_ORDERS], ['backlog-added', 'estimated-time', 'recently-played'])
assert.equal(isBacklogSortOrder('backlog-added'), true)
assert.equal(isBacklogSortOrder('estimated-time'), true)
assert.equal(isBacklogSortOrder('most-played'), false)
assert.equal(isBacklogSortOrder(undefined), false)

const added = sortBacklogGames(games, 'backlog-added', collator)
assert.deepEqual(
  added.map((game) => game.id),
  ['b', 'd', 'c', 'a', 'e', 'f'],
  'añadido al backlog: el más reciente primero, luego el resto por título'
)

const estimated = sortBacklogGames(games, 'estimated-time', collator)
assert.deepEqual(
  estimated.map((game) => game.id),
  ['b', 'c', 'a', 'd', 'e', 'f'],
  'tiempo estimado: el más corto primero, sin datos al final'
)
assert.equal(estimatedCompletionMinutes(games[3]), undefined)
assert.equal(estimatedCompletionMinutes(games[0]), 600)

const recently = sortBacklogGames(
  [
    { ...games[0], lastPlayedTimestamp: 100 },
    { ...games[1], lastStartedAt: 900 },
    { ...games[2], lastPlayedTimestamp: 500 }
  ],
  'recently-played',
  collator
)
assert.deepEqual(
  recently.map((game) => game.id),
  ['b', 'c', 'a'],
  'último jugado: actividad más reciente primero'
)
const untiedByTitle = sortBacklogGames(
  [
    { id: 'x', name: 'Zeta', backlogStatus: 'backlog' as const, backlogStatusAt: 10 },
    { id: 'y', name: 'Alpha', backlogStatus: 'backlog' as const, backlogStatusAt: 10 }
  ],
  'backlog-added',
  collator
)
assert.deepEqual(
  untiedByTitle.map((game) => game.id),
  ['y', 'x'],
  'los empates caen al orden alfabético'
)

console.log('Backlog y tiempo jugado manual: comprobaciones puras correctas')
