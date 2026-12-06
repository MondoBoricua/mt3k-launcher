import type { TranslationKey } from '@renderer/i18n/translations'
import type { GameProvider } from '@shared/ipc'
import { homeGameKey, type HomeGameEntry } from '@renderer/lib/homeGameEntries'

/**
 * Pulse Home groups the installed library into narrow collections. The rail
 * always starts with the full library followed by one entry per provider that
 * actually has installed games, in the fixed provider order below so switching
 * collections with LB/RB never reorders entries mid navigation.
 */
export interface PulseCollection {
  id: 'all' | GameProvider
  labelKey: TranslationKey
  games: HomeGameEntry[]
}

const PULSE_PROVIDER_ORDER: GameProvider[] = [
  'steam',
  'epic',
  'gog',
  'xbox',
  'playstation',
  'ea',
  'ubisoft',
  'local',
  'retro'
]

/**
 * The cover row is a stage for the selected collection, not a full browser —
 * the Library view owns the complete list. Large collections cap here so a
 * huge library cannot mount hundreds of cards inside Home.
 */
export const PULSE_MAX_ROW_GAMES = 60

export function buildPulseCollections(homeGames: readonly HomeGameEntry[]): PulseCollection[] {
  const byProvider = new Map<GameProvider, HomeGameEntry[]>()
  for (const game of homeGames) {
    const bucket = byProvider.get(game.provider)
    if (bucket) bucket.push(game)
    else byProvider.set(game.provider, [game])
  }

  const collections: PulseCollection[] = [
    { id: 'all', labelKey: 'library.source.all', games: [...homeGames] }
  ]
  for (const provider of PULSE_PROVIDER_ORDER) {
    const games = byProvider.get(provider)
    if (!games || games.length === 0) continue
    collections.push({ id: provider, labelKey: `library.source.${provider}`, games })
  }
  return collections
}

export function pulseCollectionGames(collection: PulseCollection): HomeGameEntry[] {
  return collection.games.slice(0, PULSE_MAX_ROW_GAMES)
}

export const PULSE_COLLECTION_EVENT = 'orbit:pulse-collection'

/**
 * LB/RB (and Q/E on keyboard) hand their normal top-tab cycling to Pulse while
 * a Pulse control owns focus. Returning false keeps the existing binding, so
 * every other Home style and view behaves exactly as before.
 */
export function requestPulseCollectionStep(step: 1 | -1): boolean {
  const pulseHome = document.querySelector<HTMLElement>('[data-pulse-home="true"]')
  if (!pulseHome) return false
  const focus = document.activeElement as HTMLElement | null
  if (!focus || !pulseHome.contains(focus)) return false
  window.dispatchEvent(new CustomEvent(PULSE_COLLECTION_EVENT, { detail: { step } }))
  return true
}

export function pulseGameKeyOf(game: HomeGameEntry | null | undefined): string {
  return homeGameKey(game)
}
