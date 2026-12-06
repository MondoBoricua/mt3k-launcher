/**
 * Pure backlog / progress-status logic shared by the main process (validation,
 * storage sanitization), the renderer (library filters, picker, badges) and the
 * verify script. No Electron, no DOM.
 *
 * A game's progress status is a small, local-only annotation on the library
 * record. It never changes provider identity or launch data, so a damaged or
 * unknown value is simply dropped instead of rejecting the whole record.
 */

export const GAME_BACKLOG_STATUSES = [
  'backlog',
  'playing',
  'completed',
  'abandoned',
  'later'
] as const

export type GameBacklogStatus = (typeof GAME_BACKLOG_STATUSES)[number]

/** Manual playtime totals are integers in seconds, capped at 100 000 hours. */
export const MAX_MANUAL_PLAYTIME_HOURS = 100_000
export const MAX_MANUAL_PLAYTIME_SECONDS = MAX_MANUAL_PLAYTIME_HOURS * 3_600

export function isGameBacklogStatus(value: unknown): value is GameBacklogStatus {
  return (
    typeof value === 'string' && (GAME_BACKLOG_STATUSES as readonly string[]).includes(value)
  )
}

/** Unknown or damaged stored statuses are dropped, not coerced. */
export function normalizeGameBacklogStatus(value: unknown): GameBacklogStatus | undefined {
  return isGameBacklogStatus(value) ? value : undefined
}

export function normalizeManualPlaytimeSeconds(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return undefined
  return Math.min(value, MAX_MANUAL_PLAYTIME_SECONDS)
}

export interface BacklogPlaytimeRecord {
  playtimeSeconds?: number
  playtimeMinutes?: number
  manualPlaytimeSeconds?: number
}

/**
 * The manual total REPLACES the displayed playtime while the automatic record
 * keeps accumulating underneath. The projection keeps the automatic value
 * available so the UI can offer "return to automatic" with the real number.
 */
export function projectManualPlaytime(record: BacklogPlaytimeRecord): {
  playtimeSeconds?: number
  playtimeMinutes?: number
  automaticPlaytimeSeconds?: number
} {
  const automaticSeconds =
    record.playtimeSeconds ?? (record.playtimeMinutes !== undefined ? record.playtimeMinutes / 60 : undefined)
  if (record.manualPlaytimeSeconds === undefined) {
    return {
      playtimeSeconds: automaticSeconds,
      playtimeMinutes: automaticSeconds === undefined ? record.playtimeMinutes : automaticSeconds / 60
    }
  }
  return {
    playtimeSeconds: record.manualPlaytimeSeconds,
    playtimeMinutes: record.manualPlaytimeSeconds / 60,
    automaticPlaytimeSeconds: automaticSeconds
  }
}

export interface BacklogGame {
  id: string
  name: string
  backlogStatus?: GameBacklogStatus
  backlogStatusAt?: number
  lastPlayedTimestamp?: number
  lastStartedAt?: number
  metadata?: { completionTimes?: { state?: string; mainStoryMinutes?: number; mainExtraMinutes?: number; allStylesMinutes?: number } }
}

/** Only explicit `backlog` marks feed the backlog view and the picker pool. */
export function isBacklogGame(game: Pick<BacklogGame, 'backlogStatus'>): boolean {
  return game.backlogStatus === 'backlog'
}

export function backlogGameCount(games: readonly BacklogGame[]): number {
  return games.filter(isBacklogGame).length
}

export function backlogLastPlayedAt(game: BacklogGame): number {
  return Math.max(game.lastPlayedTimestamp ?? 0, game.lastStartedAt ?? 0)
}

/** Shortest sensible HLTB estimate; `undefined` when no data is available. */
export function estimatedCompletionMinutes(
  game: BacklogGame
): number | undefined {
  const times = game.metadata?.completionTimes
  if (times?.state !== 'available') return undefined
  const minutes =
    times.mainStoryMinutes ?? times.allStylesMinutes ?? times.mainExtraMinutes
  return minutes !== undefined && minutes > 0 ? minutes : undefined
}

export const BACKLOG_SORT_ORDERS = ['backlog-added', 'estimated-time', 'recently-played'] as const

export type BacklogSortOrder = (typeof BACKLOG_SORT_ORDERS)[number]

export function isBacklogSortOrder(value: unknown): value is BacklogSortOrder {
  return (
    typeof value === 'string' && (BACKLOG_SORT_ORDERS as readonly string[]).includes(value)
  )
}

export type BacklogTitleCollator = { compare(left: string, right: string): number }

/**
 * Backlog ordering:
 * - `backlog-added`: most recently queued first, so new picks are on top.
 * - `estimated-time`: shortest HLTB estimate first; games without data last.
 * - `recently-played`: most recent activity first; never-played games last.
 * Ties always fall back to the localized title so the order is stable.
 */
export function compareBacklogGames(
  left: BacklogGame,
  right: BacklogGame,
  sortOrder: BacklogSortOrder,
  collator: BacklogTitleCollator
): number {
  if (sortOrder === 'backlog-added') {
    const difference = (right.backlogStatusAt ?? 0) - (left.backlogStatusAt ?? 0)
    if (difference !== 0) return difference
  }
  if (sortOrder === 'estimated-time') {
    const leftMinutes = estimatedCompletionMinutes(left)
    const rightMinutes = estimatedCompletionMinutes(right)
    if (leftMinutes !== undefined && rightMinutes !== undefined && leftMinutes !== rightMinutes) {
      return leftMinutes - rightMinutes
    }
    if (leftMinutes !== undefined && rightMinutes === undefined) return -1
    if (leftMinutes === undefined && rightMinutes !== undefined) return 1
  }
  if (sortOrder === 'recently-played') {
    const difference = backlogLastPlayedAt(right) - backlogLastPlayedAt(left)
    if (difference !== 0) return difference
  }
  return collator.compare(left.name, right.name)
}

export function sortBacklogGames<T extends BacklogGame>(
  games: readonly T[],
  sortOrder: BacklogSortOrder,
  collator: BacklogTitleCollator
): T[] {
  return [...games].sort((left, right) => compareBacklogGames(left, right, sortOrder, collator))
}
