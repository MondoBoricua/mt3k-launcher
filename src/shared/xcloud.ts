import type {
  LibraryGame,
  XCloudCatalogGame,
  XCloudLibraryMatch
} from './ipc'
import { languageCountry, languageLocale, normalizeLanguage, type Language } from './language'

/**
 * Public Xbox Cloud Gaming ("All games") SIGL list ID used by xbox.com/play.
 * Verified live against catalog.gamepass.com/sigls/v2.
 */
export const XCLOUD_SIGL_ID = '29a81209-df6f-41fd-a528-2ae6b91f719c'
export const XCLOUD_SIGL_ENDPOINT = 'https://catalog.gamepass.com/sigls/v2'
export const XCLOUD_DISPLAY_CATALOG_ENDPOINT =
  'https://displaycatalog.mp.microsoft.com/v7.0/products'
export const XCLOUD_WEB_BASE_URL = 'https://www.xbox.com/'
export const XCLOUD_ALLOWED_HOST_SUFFIXES = ['xbox.com', 'play.xbox.com'] as const
export const XCLOUD_CATALOG_BATCH_SIZE = 25
export const XCLOUD_MAX_CATALOG_GAMES = 2_500

const PRODUCT_ID_PATTERN = /^[A-Z0-9]{12}$/
const MAX_TITLE_LENGTH = 240
const MAX_DESCRIPTION_LENGTH = 1_500
const MAX_URL_LENGTH = 2_048

export interface XCloudCatalogLocaleParams {
  language: Language
  locale: string
  market: string
  fallbackMarket: 'US'
  languagesParam: string
}

export function normalizeXCloudProductId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.trim().toUpperCase()
  return PRODUCT_ID_PATTERN.test(normalized) ? normalized : undefined
}

/**
 * Resolves SIGL & DisplayCatalog locale/market parameters from ORBIT's language.
 * Xbox Cloud Gaming is not offered in market=RU (SIGL returns 0 games), so Russian
 * queries market=US while requesting ru-RU with en-US fallback for localized titles.
 */
export function xCloudCatalogLocaleParams(languageValue: unknown): XCloudCatalogLocaleParams {
  const language = normalizeLanguage(languageValue)
  const locale = languageLocale(language)
  const rawMarket = languageCountry(language)
  const market = rawMarket === 'RU' ? 'US' : rawMarket
  const languagesParam = language === 'en' ? 'en-US' : `${locale},en-US`
  return {
    language,
    locale,
    market,
    fallbackMarket: 'US',
    languagesParam
  }
}

export function buildXCloudSiglUrl(
  languageValue: unknown,
  marketOverride?: string
): string {
  const params = xCloudCatalogLocaleParams(languageValue)
  const market = marketOverride?.trim().toUpperCase() || params.market
  const url = new URL(XCLOUD_SIGL_ENDPOINT)
  url.searchParams.set('id', XCLOUD_SIGL_ID)
  url.searchParams.set('language', params.locale.toLowerCase())
  url.searchParams.set('market', market)
  return url.toString()
}

export function buildXCloudDisplayCatalogUrl(
  productIds: readonly string[],
  languageValue: unknown,
  marketOverride?: string
): string {
  const params = xCloudCatalogLocaleParams(languageValue)
  const market = marketOverride?.trim().toUpperCase() || params.market
  const normalizedIds = [
    ...new Set(
      productIds
        .map((id) => normalizeXCloudProductId(id))
        .filter((id): id is string => Boolean(id))
    )
  ]
  if (normalizedIds.length === 0) {
    throw new Error('At least one valid Xbox product ID is required')
  }
  const url = new URL(XCLOUD_DISPLAY_CATALOG_ENDPOINT)
  url.searchParams.set('bigIds', normalizedIds.join(','))
  url.searchParams.set('market', market)
  url.searchParams.set('languages', params.languagesParam)
  return url.toString()
}

export function xCloudGameSlug(title: string): string {
  const slug = title
    .replace(/[™®©]/g, '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96)
  return slug || 'game'
}

export function createXCloudGameUrl(
  productId: string,
  title: string,
  languageValue: unknown
): string {
  const normalizedId = normalizeXCloudProductId(productId)
  if (!normalizedId) throw new Error('Invalid Xbox Cloud Gaming product ID')
  const locale = languageLocale(languageValue)
  const slug = xCloudGameSlug(title)
  return `https://www.xbox.com/${locale}/play/games/${slug}/${normalizedId}`
}

export function isAllowedXCloudLaunchTarget(value: string): boolean {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH) return false
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) {
      return false
    }
    const host = parsed.hostname.toLowerCase()
    if (host !== 'www.xbox.com' && host !== 'play.xbox.com') return false
    return /^\/[a-z]{2}-[a-z]{2}\/play(?:\/games\/[a-z0-9-]+\/[A-Z0-9]{12}|\/?)$/i.test(
      parsed.pathname
    )
  } catch {
    return false
  }
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function boundedString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.trim()
  return normalized ? normalized.slice(0, maxLength) : undefined
}

function normalizeImageUrl(value: unknown): string | undefined {
  const raw = boundedString(value, MAX_URL_LENGTH)
  if (!raw) return undefined
  const candidate = raw.startsWith('//') ? `https:${raw}` : raw
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return undefined
    return parsed.toString()
  } catch {
    return undefined
  }
}

export function parseXCloudSiglIds(payload: unknown): string[] {
  if (!Array.isArray(payload)) {
    throw new Error('Invalid Xbox Cloud Gaming SIGL response')
  }
  const seen = new Set<string>()
  const ids: string[] = []
  for (const item of payload) {
    const entry = objectValue(item)
    const id = normalizeXCloudProductId(entry?.id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
    if (ids.length >= XCLOUD_MAX_CATALOG_GAMES) break
  }
  return ids
}

interface CatalogImageCandidate {
  url: string
  purpose: string
  area: number
}

function pickBestImage(
  images: readonly CatalogImageCandidate[],
  purposes: readonly string[]
): string | undefined {
  for (const purpose of purposes) {
    const match = images.find((candidate) => candidate.purpose === purpose)
    if (match) return match.url
  }
  return undefined
}

export function parseXCloudDisplayCatalogProducts(
  payload: unknown,
  requestedIds?: ReadonlySet<string>
): XCloudCatalogGame[] {
  const root = objectValue(payload)
  const products = Array.isArray(root?.Products) ? root.Products : null
  if (!products) throw new Error('Invalid Microsoft DisplayCatalog response')

  const result: XCloudCatalogGame[] = []
  const seen = new Set<string>()

  for (const rawProduct of products) {
    const product = objectValue(rawProduct)
    const productId = normalizeXCloudProductId(product?.ProductId)
    if (!product || !productId || seen.has(productId)) continue
    if (requestedIds && !requestedIds.has(productId)) continue

    const localized = Array.isArray(product.LocalizedProperties)
      ? objectValue(product.LocalizedProperties[0])
      : null
    const title =
      boundedString(localized?.ProductTitle, MAX_TITLE_LENGTH) ??
      boundedString(localized?.ShortTitle, MAX_TITLE_LENGTH)
    if (!localized || !title) continue

    const rawImages = Array.isArray(localized.Images) ? localized.Images : []
    const images: CatalogImageCandidate[] = []
    for (const item of rawImages) {
      const image = objectValue(item)
      const url = normalizeImageUrl(image?.Uri)
      const purpose = boundedString(image?.ImagePurpose, 64)?.toLowerCase() ?? ''
      if (!url || !purpose) continue
      const width = Math.max(0, Number(image?.Width ?? 0))
      const height = Math.max(0, Number(image?.Height ?? 0))
      images.push({ url, purpose, area: width * height })
    }
    images.sort((left, right) => right.area - left.area)

    const boxArtUrl =
      pickBestImage(images, ['poster', 'brandedkeyart', 'boxart', 'featurepromotionalsquareart']) ??
      images[0]?.url
    const heroArtUrl = pickBestImage(images, [
      'superheroart',
      'titledheroart',
      'screenshot',
      'boxart'
    ])

    const properties = objectValue(product.Properties)
    const rawGenres = Array.isArray(properties?.Categories)
      ? properties.Categories
      : typeof properties?.Category === 'string'
        ? [properties.Category]
        : []
    const genres = [
      ...new Set(
        rawGenres
          .map((genre) => boundedString(genre, 64))
          .filter((genre): genre is string => Boolean(genre))
      )
    ].slice(0, 8)

    seen.add(productId)
    result.push({
      productId,
      title,
      slug: xCloudGameSlug(title),
      boxArtUrl,
      heroArtUrl,
      developer: boundedString(localized.DeveloperName, 160),
      publisher: boundedString(localized.PublisherName, 160),
      description:
        boundedString(localized.ShortDescription, MAX_DESCRIPTION_LENGTH) ??
        boundedString(localized.ProductDescription, MAX_DESCRIPTION_LENGTH),
      genres: genres.length > 0 ? genres : undefined
    })
  }

  return result
}

export function normalizeCloudMatchTitle(title: string): string {
  return title
    .replace(/[™®©]/g, '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export function xboxProductIdForLibraryGame(game: LibraryGame): string | undefined {
  const fromMetadata = normalizeXCloudProductId(game.metadata.providerStoreId)
  if (fromMetadata) return fromMetadata
  if (game.provider === 'xbox') {
    return normalizeXCloudProductId(game.providerGameId)
  }
  return undefined
}

/**
 * Matches local/account library games against the cached xCloud catalog.
 * Priority 1: exact 12-character Microsoft Store ProductId.
 * Priority 2: unambiguous normalized title match across providers.
 */
export function matchLibraryGamesWithXCloud(
  libraryGames: readonly LibraryGame[],
  catalogGames: readonly XCloudCatalogGame[]
): XCloudLibraryMatch[] {
  if (libraryGames.length === 0 || catalogGames.length === 0) return []

  const byProductId = new Map<string, XCloudCatalogGame>()
  const byTitle = new Map<string, XCloudCatalogGame | null>()

  for (const entry of catalogGames) {
    byProductId.set(entry.productId, entry)
    const key = normalizeCloudMatchTitle(entry.title)
    if (!key) continue
    if (!byTitle.has(key)) byTitle.set(key, entry)
    else if (byTitle.get(key)?.productId !== entry.productId) byTitle.set(key, null)
  }

  const matches: XCloudLibraryMatch[] = []
  for (const game of libraryGames) {
    if (game.provider === 'moonlight') continue
    const productId = xboxProductIdForLibraryGame(game)
    let matched = productId ? byProductId.get(productId) : undefined
    let matchReason: XCloudLibraryMatch['matchReason'] = 'product-id'

    if (!matched) {
      const normalized = normalizeCloudMatchTitle(game.name)
      const candidate = normalized ? byTitle.get(normalized) : undefined
      if (candidate) {
        matched = candidate
        matchReason = 'title'
      }
    }

    if (!matched) continue
    matches.push({
      gameId: game.id,
      productId: matched.productId,
      xcloudTitle: matched.title,
      slug: matched.slug,
      boxArtUrl: matched.boxArtUrl,
      matchReason
    })
  }

  return matches
}
