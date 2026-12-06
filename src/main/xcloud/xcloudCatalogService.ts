import { EventEmitter } from 'node:events'
import Store from 'electron-store'
import type {
  LibraryGame,
  XCloudCatalogGame,
  XCloudCatalogSnapshot,
  XCloudLibraryMatch
} from '@shared/ipc'
import {
  XCLOUD_CATALOG_BATCH_SIZE,
  XCLOUD_MAX_CATALOG_GAMES,
  buildXCloudDisplayCatalogUrl,
  buildXCloudSiglUrl,
  matchLibraryGamesWithXCloud,
  normalizeXCloudProductId,
  parseXCloudDisplayCatalogProducts,
  parseXCloudSiglIds,
  xCloudCatalogLocaleParams
} from '@shared/xcloud'
import { fetchWithElectronNet } from '../networkFetch'
import { settingsStore } from '../settingsStore'

const CATALOG_SCHEMA_VERSION = 1
const CATALOG_TTL_MS = 12 * 60 * 60 * 1_000
const REQUEST_TIMEOUT_MS = 45_000
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024
const BATCH_CONCURRENCY = 3

interface XCloudCacheSchema {
  schemaVersion: number
  locale?: string
  market?: string
  requestedMarket?: string
  updatedAt?: number
  catalogSize?: number
  games?: XCloudCatalogGame[]
}

const catalogStore = new Store<XCloudCacheSchema>({
  name: 'orbit-xcloud-catalog-v1',
  defaults: { schemaVersion: CATALOG_SCHEMA_VERSION }
})

function isValidCachedGame(value: unknown): value is XCloudCatalogGame {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const candidate = value as Partial<XCloudCatalogGame>
  return (
    Boolean(normalizeXCloudProductId(candidate.productId)) &&
    typeof candidate.title === 'string' &&
    candidate.title.trim().length > 0 &&
    typeof candidate.slug === 'string' &&
    candidate.slug.trim().length > 0
  )
}

function validCachedCatalog(value: XCloudCacheSchema): XCloudCacheSchema | null {
  if (
    value.schemaVersion !== CATALOG_SCHEMA_VERSION ||
    typeof value.locale !== 'string' ||
    typeof value.market !== 'string' ||
    !Number.isFinite(value.updatedAt) ||
    (value.updatedAt ?? 0) <= 0 ||
    !Number.isInteger(value.catalogSize) ||
    (value.catalogSize ?? 0) < 0 ||
    !Array.isArray(value.games) ||
    value.games.length === 0 ||
    value.games.length > XCLOUD_MAX_CATALOG_GAMES
  ) {
    return null
  }
  const games = value.games.filter(isValidCachedGame)
  if (games.length === 0) return null
  return { ...value, games }
}

async function fetchJsonBounded(url: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetchWithElectronNet(url, {
    headers: {
      accept: 'application/json',
      'user-agent': 'MT3K-Launcher/1.0'
    },
    signal
  })
  if (!response.ok) {
    throw new Error(`xCloud catalog request failed with HTTP ${response.status}`)
  }
  const body = await response.text()
  if (body.length > MAX_RESPONSE_BYTES) {
    throw new Error('xCloud catalog response exceeded size limit')
  }
  return JSON.parse(body) as unknown
}

async function fetchXCloudCatalog(
  languageValue: unknown,
  signal: AbortSignal
): Promise<{
  games: XCloudCatalogGame[]
  catalogSize: number
  locale: string
  market: string
}> {
  const params = xCloudCatalogLocaleParams(languageValue)
  let effectiveMarket = params.market

  let siglPayload = await fetchJsonBounded(
    buildXCloudSiglUrl(params.language, effectiveMarket),
    signal
  )
  let productIds = parseXCloudSiglIds(siglPayload)

  if (productIds.length === 0 && effectiveMarket !== params.fallbackMarket) {
    effectiveMarket = params.fallbackMarket
    siglPayload = await fetchJsonBounded(
      buildXCloudSiglUrl(params.language, effectiveMarket),
      signal
    )
    productIds = parseXCloudSiglIds(siglPayload)
  }

  if (productIds.length === 0) {
    throw new Error('xCloud SIGL catalog returned zero game IDs')
  }

  const batches: string[][] = []
  for (let i = 0; i < productIds.length; i += XCLOUD_CATALOG_BATCH_SIZE) {
    batches.push(productIds.slice(i, i + XCLOUD_CATALOG_BATCH_SIZE))
  }

  const byProductId = new Map<string, XCloudCatalogGame>()
  let nextBatch = 0

  const worker = async (): Promise<void> => {
    while (nextBatch < batches.length) {
      signal.throwIfAborted()
      const batch = batches[nextBatch++]
      if (!batch || batch.length === 0) continue
      const url = buildXCloudDisplayCatalogUrl(batch, params.language, effectiveMarket)
      const payload = await fetchJsonBounded(url, signal)
      const requested = new Set(batch)
      const parsed = parseXCloudDisplayCatalogProducts(payload, requested)
      for (const game of parsed) {
        byProductId.set(game.productId, game)
      }
    }
  }

  const workerCount = Math.min(BATCH_CONCURRENCY, batches.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))

  // Preserve SIGL ordering where possible, followed by any remaining parsed items.
  const ordered: XCloudCatalogGame[] = []
  for (const id of productIds) {
    const game = byProductId.get(id)
    if (game) ordered.push(game)
  }

  if (ordered.length === 0) {
    throw new Error('xCloud DisplayCatalog returned zero playable titles')
  }

  return {
    games: ordered,
    catalogSize: ordered.length,
    locale: params.locale,
    market: effectiveMarket
  }
}

export class XCloudCatalogService extends EventEmitter {
  private games: XCloudCatalogGame[] = []
  private catalogSize = 0
  private locale: string | undefined
  private market: string | undefined
  private requestedMarket: string | undefined
  private updatedAt: number | undefined
  private issue: XCloudCatalogSnapshot['issue']
  private refreshInFlight: Promise<void> | null = null
  private abortController: AbortController | null = null
  private disposed = false

  constructor() {
    super()
    const cached = validCachedCatalog(catalogStore.store)
    if (!cached) return
    this.games = cached.games ?? []
    this.catalogSize = cached.catalogSize ?? this.games.length
    this.locale = cached.locale
    this.market = cached.market
    this.requestedMarket = cached.requestedMarket ?? cached.market
    this.updatedAt = cached.updatedAt
  }

  isEnabled(): boolean {
    return settingsStore.get('xCloudEnabled') === true
  }

  getGameByProductId(productId: string): XCloudCatalogGame | undefined {
    const normalized = normalizeXCloudProductId(productId)
    if (!normalized) return undefined
    return this.games.find((game) => game.productId === normalized)
  }

  matchGame(game: LibraryGame): XCloudLibraryMatch | null {
    if (!this.isEnabled() || this.games.length === 0) return null
    return matchLibraryGamesWithXCloud([game], this.games)[0] ?? null
  }

  getSnapshot(libraryGames: readonly LibraryGame[]): XCloudCatalogSnapshot {
    const current = xCloudCatalogLocaleParams(settingsStore.get('language'))
    if (!this.isEnabled()) {
      return {
        enabled: false,
        state: 'disabled',
        games: [],
        matches: [],
        catalogSize: 0,
        locale: current.locale,
        market: current.market
      }
    }

    const hasCatalog = this.games.length > 0 && Boolean(this.updatedAt)
    const wrongLocale = this.locale !== current.locale || this.requestedMarket !== current.market
    const stale = !this.updatedAt || Date.now() - this.updatedAt >= CATALOG_TTL_MS || wrongLocale
    const state: XCloudCatalogSnapshot['state'] = !hasCatalog
      ? this.refreshInFlight
        ? 'loading'
        : this.issue
          ? 'error'
          : 'loading'
      : this.issue || stale
        ? 'stale'
        : 'ready'

    return {
      enabled: true,
      state,
      games: this.games,
      matches: matchLibraryGamesWithXCloud(libraryGames, this.games),
      catalogSize: this.catalogSize,
      locale: current.locale,
      market: this.market ?? current.market,
      updatedAt: this.updatedAt,
      issue: this.issue
    }
  }

  refreshIfStale(): void {
    if (this.disposed || !this.isEnabled()) return
    const current = xCloudCatalogLocaleParams(settingsStore.get('language'))
    const fresh =
      this.updatedAt &&
      Date.now() - this.updatedAt < CATALOG_TTL_MS &&
      this.locale === current.locale &&
      this.requestedMarket === current.market
    if (!fresh) void this.refresh().catch(() => undefined)
  }

  notifyPreferenceChanged(): void {
    if (!this.isEnabled()) {
      this.abortController?.abort()
      this.abortController = null
      this.issue = undefined
      this.emit('updated')
      return
    }
    this.emit('updated')
    this.refreshIfStale()
  }

  async refresh(force = false): Promise<void> {
    if (this.disposed) return
    if (!this.isEnabled()) {
      this.emit('updated')
      return
    }
    if (this.refreshInFlight) return this.refreshInFlight
    if (!force) {
      const current = xCloudCatalogLocaleParams(settingsStore.get('language'))
      if (
        this.updatedAt &&
        Date.now() - this.updatedAt < CATALOG_TTL_MS &&
        this.locale === current.locale &&
        this.requestedMarket === current.market
      ) {
        return
      }
    }

    const requestedLocale = xCloudCatalogLocaleParams(settingsStore.get('language')).locale
    this.refreshInFlight = this.doRefresh()
    this.emit('updated')
    try {
      await this.refreshInFlight
    } finally {
      this.refreshInFlight = null
      if (!this.disposed) {
        this.emit('updated')
        if (
          this.isEnabled() &&
          xCloudCatalogLocaleParams(settingsStore.get('language')).locale !== requestedLocale
        ) {
          this.refreshIfStale()
        }
      }
    }
  }

  dispose(): void {
    this.disposed = true
    this.abortController?.abort()
    this.abortController = null
  }

  private async doRefresh(): Promise<void> {
    const controller = new AbortController()
    this.abortController = controller
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    timeout.unref()
    try {
      const language = settingsStore.get('language')
      const { games, catalogSize, locale, market } = await fetchXCloudCatalog(
        language,
        controller.signal
      )
      if (controller.signal.aborted || this.disposed || !this.isEnabled()) return
      const updatedAt = Date.now()
      this.games = games
      this.catalogSize = catalogSize
      this.locale = locale
      this.market = market
      this.requestedMarket = xCloudCatalogLocaleParams(language).market
      this.updatedAt = updatedAt
      this.issue = undefined
      catalogStore.store = {
        schemaVersion: CATALOG_SCHEMA_VERSION,
        locale,
        market,
        requestedMarket: this.requestedMarket,
        updatedAt,
        catalogSize,
        games
      }
      console.info(`[xcloud] catalog refreshed: ${catalogSize} games (${locale}/${market})`)
    } catch (error) {
      if (!this.disposed && this.isEnabled()) {
        this.issue = 'catalog-unavailable'
        console.warn('[xcloud] catalog refresh failed:', error)
      }
    } finally {
      clearTimeout(timeout)
      if (this.abortController === controller) this.abortController = null
    }
  }
}

export const xCloudCatalogService = new XCloudCatalogService()
