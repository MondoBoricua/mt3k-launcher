import { canonicalLibraryDuplicateTitle } from './libraryContentPolicy'

/**
 * Optional view of the "All" library where a game owned in several stores is
 * shown once. Records stay untouched; every store tab still lists its own
 * copy. Only PC store libraries take part: local, retro and streaming entries
 * are added on purpose, and a PlayStation copy is a console license that cannot
 * stand in for a PC one, so none of those collapse.
 */
const CROSS_STORE_PROVIDERS = ['steam', 'epic', 'gog', 'xbox', 'ea', 'ubisoft', 'amazon'] as const

export interface CrossStoreRecord {
  id: string
  name: string
  provider?: string
  installed: boolean
  lastPlayedTimestamp?: number
  playtimeMinutes?: number
}

export interface CrossStoreProjection<T> {
  games: T[]
  /** Copies left out because another store's copy of the same game is shown. */
  hiddenCount: number
}

function providerRank(provider: string | undefined): number {
  const index = CROSS_STORE_PROVIDERS.indexOf(provider as (typeof CROSS_STORE_PROVIDERS)[number])
  return index < 0 ? CROSS_STORE_PROVIDERS.length : index
}

function duplicateKey(record: CrossStoreRecord): string | undefined {
  if (providerRank(record.provider) === CROSS_STORE_PROVIDERS.length) return undefined
  return canonicalLibraryDuplicateTitle(record.name) || undefined
}

/** The copy worth showing: installed, then most recently played, then most played, then store order. */
function preferCopy<T extends CrossStoreRecord>(left: T, right: T): T {
  const comparisons = [
    Number(right.installed) - Number(left.installed),
    (right.lastPlayedTimestamp ?? 0) - (left.lastPlayedTimestamp ?? 0),
    (right.playtimeMinutes ?? 0) - (left.playtimeMinutes ?? 0),
    providerRank(left.provider) - providerRank(right.provider)
  ]
  const decision = comparisons.find((comparison) => comparison !== 0)
  if (decision !== undefined) return decision > 0 ? right : left
  return right.id.localeCompare(left.id, 'en-US') < 0 ? right : left
}

function groupByTitle<T extends CrossStoreRecord>(records: readonly T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const record of records) {
    const key = duplicateKey(record)
    if (key) groups.set(key, [...(groups.get(key) ?? []), record])
  }
  return groups
}

export function countCrossStoreDuplicates(records: readonly CrossStoreRecord[]): number {
  let hidden = 0
  for (const group of groupByTitle(records).values()) {
    if (new Set(group.map((record) => record.provider)).size > 1) hidden += group.length - 1
  }
  return hidden
}

export function collapseCrossStoreDuplicates<T extends CrossStoreRecord>(
  records: readonly T[]
): CrossStoreProjection<T> {
  const hiddenIds = new Set<string>()
  for (const group of groupByTitle(records).values()) {
    if (new Set(group.map((record) => record.provider)).size < 2) continue
    const shown = group.reduce(preferCopy)
    for (const record of group) if (record.id !== shown.id) hiddenIds.add(record.id)
  }
  return {
    games: records.filter((record) => !hiddenIds.has(record.id)),
    hiddenCount: hiddenIds.size
  }
}
