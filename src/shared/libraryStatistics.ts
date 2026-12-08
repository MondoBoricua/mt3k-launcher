import type { LibrarySessionRecord } from './ipc'

export const STATISTICS_RECENT_DAYS = 30
export const STATISTICS_TOP_GAMES = 5

export interface StatisticsGameInput {
  id: string
  name: string
  provider: string
  installed: boolean
  playtimeMinutes?: number
  playtimeSeconds?: number
}

export interface StatisticsTopGame {
  id: string
  name: string
  seconds: number
}

export interface StatisticsProvider {
  provider: string
  gameCount: number
  seconds: number
}

export interface StatisticsDay {
  /** Local midnight that starts the day. */
  dayStart: number
  seconds: number
}

export interface LibraryStatistics {
  gameCount: number
  installedCount: number
  playedCount: number
  /** Lifetime play time as reported by each store, plus the launcher's own tracking. */
  totalSeconds: number
  topGames: StatisticsTopGame[]
  providers: StatisticsProvider[]
  /** Oldest day first; always STATISTICS_RECENT_DAYS entries. Launcher-tracked sessions only. */
  recentDays: StatisticsDay[]
  recentSeconds: number
  recentSessionCount: number
  recentTopGames: StatisticsTopGame[]
}

function lifetimeSeconds(game: StatisticsGameInput): number {
  const seconds = game.playtimeSeconds ?? (game.playtimeMinutes ?? 0) * 60
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0
}

function byPlayTime(left: StatisticsTopGame, right: StatisticsTopGame): number {
  return right.seconds - left.seconds || left.name.localeCompare(right.name, 'en-US')
}

function localDayStarts(now: number, days: number): number[] {
  const today = new Date(now)
  return Array.from({ length: days + 1 }, (_, index) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1) + index).getTime()
  )
}

/** Played span of a session: its end minus its counted duration, never before its start. */
function playedSpan(session: LibrarySessionRecord): [number, number] | undefined {
  const { startedAt, endedAt, durationSeconds } = session
  if (![startedAt, endedAt, durationSeconds].every(Number.isFinite)) return undefined
  if (durationSeconds <= 0 || endedAt <= startedAt) return undefined
  return [Math.max(startedAt, endedAt - durationSeconds * 1_000), endedAt]
}

export function computeLibraryStatistics(
  games: readonly StatisticsGameInput[],
  sessions: readonly LibrarySessionRecord[],
  now: number
): LibraryStatistics {
  const played = games
    .map((game) => ({ id: game.id, name: game.name, seconds: lifetimeSeconds(game) }))
    .filter((game) => game.seconds > 0)

  const providerTotals = new Map<string, StatisticsProvider>()
  for (const game of games) {
    const current = providerTotals.get(game.provider) ?? { provider: game.provider, gameCount: 0, seconds: 0 }
    providerTotals.set(game.provider, {
      provider: game.provider,
      gameCount: current.gameCount + 1,
      seconds: current.seconds + lifetimeSeconds(game)
    })
  }

  const bounds = localDayStarts(now, STATISTICS_RECENT_DAYS)
  const daySeconds = new Array<number>(STATISTICS_RECENT_DAYS).fill(0)
  const recentByGame = new Map<string, number>()
  let recentSessionCount = 0
  for (const session of sessions) {
    const span = playedSpan(session)
    if (!span) continue
    let counted = 0
    for (let index = 0; index < STATISTICS_RECENT_DAYS; index += 1) {
      const overlap = Math.min(span[1], bounds[index + 1], now) - Math.max(span[0], bounds[index])
      if (overlap <= 0) continue
      const seconds = Math.round(overlap / 1_000)
      daySeconds[index] += seconds
      counted += seconds
    }
    if (counted <= 0) continue
    recentSessionCount += 1
    recentByGame.set(session.gameId, (recentByGame.get(session.gameId) ?? 0) + counted)
  }

  const namesById = new Map(games.map((game) => [game.id, game.name]))
  const recentTopGames = [...recentByGame]
    .filter(([id]) => namesById.has(id))
    .map(([id, seconds]) => ({ id, name: namesById.get(id) as string, seconds }))
    .sort(byPlayTime)
    .slice(0, STATISTICS_TOP_GAMES)

  return {
    gameCount: games.length,
    installedCount: games.filter((game) => game.installed).length,
    playedCount: played.length,
    totalSeconds: played.reduce((total, game) => total + game.seconds, 0),
    topGames: [...played].sort(byPlayTime).slice(0, STATISTICS_TOP_GAMES),
    providers: [...providerTotals.values()].sort(
      (left, right) =>
        right.seconds - left.seconds ||
        right.gameCount - left.gameCount ||
        left.provider.localeCompare(right.provider, 'en-US')
    ),
    recentDays: daySeconds.map((seconds, index) => ({ dayStart: bounds[index], seconds })),
    recentSeconds: daySeconds.reduce((total, seconds) => total + seconds, 0),
    recentSessionCount,
    recentTopGames
  }
}
