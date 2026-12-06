import type { RetroGameConfig, RetroSystemId } from './ipc'
import { cleanRetroGameName } from './retroSystems'

export type RommAuthMode = 'token' | 'basic'

export type RommUrlValidationError =
  | 'empty'
  | 'invalid-url'
  | 'unsupported-protocol'
  | 'embedded-credentials'
  | 'control-chars'

export type RommErrorCode =
  | 'disabled'
  | 'invalid-url'
  | 'missing-credentials'
  | 'auth-failed'
  | 'forbidden'
  | 'not-found'
  | 'timeout'
  | 'unreachable'
  | 'invalid-response'
  | 'server-error'
  | 'already-exists'
  | 'size-mismatch'
  | 'cancelled'
  | 'download-failed'

export interface RommServerUrlValid {
  ok: true
  url: string
  origin: string
}

export interface RommServerUrlInvalid {
  ok: false
  reason: RommUrlValidationError
}

export type RommServerUrlResult = RommServerUrlValid | RommServerUrlInvalid

export type RommAuthCredentials =
  | { authMode: 'token'; token: string }
  | { authMode: 'basic'; username: string; password: string }

export interface RommPlatformInput {
  id: number
  slug?: string | null
  fs_slug?: string | null
  name?: string | null
  custom_name?: string | null
  display_name?: string | null
  igdb_slug?: string | null
  libretro_slug?: string | null
  rom_count?: number | null
  missing_from_fs?: boolean | null
}

export interface RommPlatformSummary {
  id: number
  slug: string
  fsSlug: string
  name: string
  romCount: number
  mappedSystemId?: RetroSystemId
}

export interface RommRemoteRom {
  id: number
  platformId: number
  platformSlug: string
  platformFsSlug: string
  systemId: RetroSystemId
  name: string
  fsName: string
  fsNameNoExt: string
  fsSizeBytes: number
  summary?: string
  coverUrl?: string
  md5Hash?: string
  raHash?: string
  raId?: number
  multiFile: boolean
  hasFileOnDisk: boolean
}

export interface RommLocalMatchCandidate {
  providerGameId: string
  romPath: string
  systemId: RetroSystemId
  fallbackName: string
  retroAchievementsHash?: string
}

export interface RommReconcileResult {
  /** Keyed by local providerGameId -> matching RomM ROM metadata. */
  localEnrichments: Map<string, RommRemoteRom>
  /** RomM ROMs that have no local copy and should appear as downloadable. */
  remoteOnly: RommRemoteRom[]
  deduplicatedCount: number
}

export const ROMM_SOURCE_DIRECTORY = 'romm'
export const ROMM_API_TIMEOUT_MS = 10_000
export const ROMM_DOWNLOAD_IDLE_TIMEOUT_MS = 30_000
export const ROMM_DEFAULT_PAGE_SIZE = 100
export const ROMM_MAX_PAGES_PER_PLATFORM = 200
const MAX_URL_LENGTH = 2048
const MAX_FILENAME_LENGTH = 200

/**
 * Mapping from RomM UniversalPlatformSlug / fs_slug / igdb_slug / libretro_slug
 * values (verified against rommapp/romm@5.4.1 backend/utils/platform_slugs.py)
 * to ORBIT's supported RetroSystemId consoles.
 */
export const ROMM_PLATFORM_SLUG_MAP: Readonly<Record<string, RetroSystemId>> = {
  // Nintendo
  nes: 'nes',
  famicom: 'nes',
  fc: 'nes',
  fds: 'fds',
  'famicom-disk-system': 'fds',
  snes: 'snes',
  sfam: 'snes',
  sfc: 'snes',
  'super-nintendo': 'snes',
  'super-famicom': 'snes',
  satellaview: 'snes',
  gb: 'gb',
  gameboy: 'gb',
  'game-boy': 'gb',
  gbc: 'gbc',
  'game-boy-color': 'gbc',
  gba: 'gba',
  'game-boy-advance': 'gba',
  n64: 'n64',
  '64dd': 'n64',
  'nintendo-64': 'n64',
  nds: 'nds',
  'nintendo-ds': 'nds',
  'nintendo-dsi': 'nds',
  dsi: 'nds',
  ngc: 'gamecube',
  gc: 'gamecube',
  gamecube: 'gamecube',
  'nintendo-gamecube': 'gamecube',
  wii: 'wii',
  'nintendo-wii': 'wii',
  wiiu: 'wiiu',
  'wii-u': 'wiiu',
  'nintendo-wii-u': 'wiiu',
  virtualboy: 'virtualboy',
  'virtual-boy': 'virtualboy',
  vb: 'virtualboy',

  // Sega
  genesis: 'megadrive',
  megadrive: 'megadrive',
  'mega-drive': 'megadrive',
  'genesis-slash-megadrive': 'megadrive',
  'sega-mega-drive-genesis': 'megadrive',
  md: 'megadrive',
  sms: 'mastersystem',
  mastersystem: 'mastersystem',
  'master-system': 'mastersystem',
  'sega-master-system': 'mastersystem',
  gamegear: 'gamegear',
  'game-gear': 'gamegear',
  gg: 'gamegear',
  sega32: 'sega32x',
  sega32x: 'sega32x',
  'sega-32x': 'sega32x',
  '32x': 'sega32x',
  segacd: 'segacd',
  segacd32: 'segacd',
  'sega-cd': 'segacd',
  megacd: 'segacd',
  'mega-cd': 'segacd',
  saturn: 'saturn',
  'sega-saturn': 'saturn',
  dc: 'dreamcast',
  dreamcast: 'dreamcast',
  'sega-dreamcast': 'dreamcast',

  // Sony
  psx: 'ps1',
  ps1: 'ps1',
  ps: 'ps1',
  playstation: 'ps1',
  'sony-playstation': 'ps1',
  ps2: 'ps2',
  'playstation-2': 'ps2',
  'sony-playstation-2': 'ps2',
  ps3: 'ps3',
  'playstation-3': 'ps3',
  'sony-playstation-3': 'ps3',
  psp: 'psp',
  'psp-minis': 'psp',
  'playstation-portable': 'psp',
  'sony-playstation-portable': 'psp',

  // Microsoft
  xbox360: 'xbox360',
  'xbox-360': 'xbox360',
  x360: 'xbox360',

  // Atari
  atari2600: 'atari2600',
  'atari-2600': 'atari2600',
  a2600: 'atari2600',
  atari7800: 'atari7800',
  'atari-7800': 'atari7800',
  a7800: 'atari7800',
  lynx: 'atarilynx',
  atarilynx: 'atarilynx',
  'atari-lynx': 'atarilynx',

  // NEC / Bandai / SNK / Coleco
  tg16: 'pce',
  turbografx16: 'pce',
  'turbografx-16': 'pce',
  'turbografx-16-slash-pc-engine': 'pce',
  'turbografx-cd': 'pce',
  'turbografx-16-slash-pc-engine-cd': 'pce',
  pce: 'pce',
  'pc-engine': 'pce',
  supergrafx: 'pce',
  'pc-engine-supergrafx': 'pce',
  wonderswan: 'wonderswan',
  ws: 'wonderswan',
  'wonderswan-color': 'wonderswancolor',
  wonderswancolor: 'wonderswancolor',
  wsc: 'wonderswancolor',
  'neo-geo-pocket': 'ngp',
  neogeopocket: 'ngp',
  ngp: 'ngp',
  'neo-geo-pocket-color': 'ngpc',
  neogeopocketcolor: 'ngpc',
  ngpc: 'ngpc',
  colecovision: 'colecovision',
  coleco: 'colecovision',

  // Arcade
  arcade: 'arcade',
  mame: 'arcade',
  fbneo: 'arcade',
  fba: 'arcade',
  cps1: 'arcade',
  cps2: 'arcade',
  cps3: 'arcade',
  neogeoaes: 'arcade',
  neogeomvs: 'arcade',
  neogeo: 'arcade',
  'neo-geo': 'arcade',
  model1: 'arcade',
  model2: 'arcade',
  model3: 'arcade'
}

function normalizeSlugKey(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value
    .trim()
    .toLocaleLowerCase('en-US')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
  return normalized || undefined
}

export function mapRommPlatformToRetroSystem(
  platform: Pick<RommPlatformInput, 'slug' | 'fs_slug' | 'igdb_slug' | 'libretro_slug'>
): RetroSystemId | undefined {
  const candidates = [
    platform.slug,
    platform.fs_slug,
    platform.igdb_slug,
    platform.libretro_slug
  ]
  for (const candidate of candidates) {
    const key = normalizeSlugKey(candidate)
    if (!key) continue
    const direct = ROMM_PLATFORM_SLUG_MAP[key]
    if (direct) return direct
    // Libretro slugs occasionally look like "Nintendo - Super Nintendo Entertainment System"
    const compact = key.replace(/[^a-z0-9]/g, '')
    if (compact && ROMM_PLATFORM_SLUG_MAP[compact]) return ROMM_PLATFORM_SLUG_MAP[compact]
  }
  return undefined
}

export function validateRommServerUrl(raw: unknown): RommServerUrlResult {
  if (typeof raw !== 'string') return { ok: false, reason: 'empty' }
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, reason: 'empty' }
  if (trimmed.length > MAX_URL_LENGTH || /[\u0000-\u001f\u007f]/u.test(trimmed)) {
    return { ok: false, reason: 'control-chars' }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, reason: 'invalid-url' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'unsupported-protocol' }
  }
  if (parsed.username || parsed.password || trimmed.includes('@') && parsed.href.includes('@')) {
    // Reject embedded credentials in authority (user:pass@host or user@host).
    const authority = trimmed.slice(parsed.protocol.length + 2).split(/[/?#]/, 1)[0] ?? ''
    if (parsed.username || parsed.password || authority.includes('@')) {
      return { ok: false, reason: 'embedded-credentials' }
    }
  }
  if (!parsed.hostname) return { ok: false, reason: 'invalid-url' }
  // Preserve reverse-proxy base path if present, strip query/hash and trailing slashes.
  const basePath = parsed.pathname.replace(/\/+$/u, '')
  const normalizedUrl = `${parsed.origin}${basePath}`
  return { ok: true, url: normalizedUrl, origin: parsed.origin }
}

export function buildRommAuthorizationHeader(credentials: RommAuthCredentials): string {
  if (credentials.authMode === 'token') {
    return `Bearer ${credentials.token}`
  }
  const encoded = Buffer.from(`${credentials.username}:${credentials.password}`, 'utf8').toString(
    'base64'
  )
  return `Basic ${encoded}`
}

export function resolveRommCoverUrl(
  serverUrl: string,
  rom: {
    path_cover_large?: string | null
    path_cover_small?: string | null
    url_cover?: string | null
  }
): string | undefined {
  const validatedServer = validateRommServerUrl(serverUrl)
  if (!validatedServer.ok) return undefined

  const candidates = [rom.path_cover_large, rom.path_cover_small, rom.url_cover]
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed || /[\u0000-\u001f\u007f]/u.test(trimmed)) continue
    try {
      const resolved = trimmed.startsWith('/')
        ? new URL(trimmed, `${validatedServer.origin}/`)
        : new URL(trimmed)
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue
      if (resolved.username || resolved.password) continue
      // Only permit HTTP on the configured RomM server origin; external covers must be HTTPS.
      if (resolved.protocol === 'http:' && resolved.origin !== validatedServer.origin) continue
      return resolved.toString()
    } catch {
      continue
    }
  }
  return undefined
}

const WINDOWS_FORBIDDEN_CHARS = /[<>:"/\\|?*\u0000-\u001f\u007f]/gu
const WINDOWS_RESERVED_BASENAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu

export function sanitizeRommFileName(rawName: unknown): string | undefined {
  if (typeof rawName !== 'string') return undefined
  const trimmed = rawName.trim()
  if (!trimmed) return undefined
  // Reject explicit directory traversal segments before flattening.
  const segments = trimmed.split(/[/\\]+/u).filter(Boolean)
  if (segments.length === 0 || segments.some((segment) => segment === '.' || segment === '..')) {
    return undefined
  }
  const base = segments[segments.length - 1]
  const cleaned = base
    .replace(WINDOWS_FORBIDDEN_CHARS, '_')
    .replace(/\.+$/u, '')
    .trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') return undefined
  if (WINDOWS_RESERVED_BASENAME.test(cleaned)) {
    return `_${cleaned}`.slice(0, MAX_FILENAME_LENGTH)
  }
  if (cleaned.length <= MAX_FILENAME_LENGTH) return cleaned
  const dot = cleaned.lastIndexOf('.')
  if (dot > 0 && cleaned.length - dot <= 16) {
    const ext = cleaned.slice(dot)
    return `${cleaned.slice(0, MAX_FILENAME_LENGTH - ext.length)}${ext}`
  }
  return cleaned.slice(0, MAX_FILENAME_LENGTH)
}

export function rommDownloadFileName(
  rom: Pick<RommRemoteRom, 'id' | 'fsName' | 'fsNameNoExt' | 'multiFile'>
): string {
  const baseName = rom.multiFile
    ? `${(rom.fsNameNoExt || rom.fsName || `rom-${rom.id}`).replace(/\.zip$/iu, '')}.zip`
    : rom.fsName || `rom-${rom.id}`
  return sanitizeRommFileName(baseName) ?? `rom-${rom.id}${rom.multiFile ? '.zip' : '.rom'}`
}

export function isDestinationWithinDirectory(directory: string, destinationPath: string): boolean {
  const normalize = (value: string): string =>
    value
      .replace(/\\/g, '/')
      .replace(/\/+$/u, '')
      .toLocaleLowerCase('en-US')
  const normalizedDir = normalize(directory)
  const normalizedDest = normalize(destinationPath)
  if (!normalizedDir || !normalizedDest) return false
  if (!normalizedDest.startsWith(`${normalizedDir}/`)) return false
  const relative = normalizedDest.slice(normalizedDir.length + 1)
  return Boolean(relative) && !relative.includes('/') && relative !== '.' && relative !== '..'
}

export function rommRemoteProviderGameId(romId: number): string {
  return `romm:${romId}`
}

export function isRommRemoteGame(game: {
  provider: string
  installed: boolean
  retro?: Pick<RetroGameConfig, 'romm'>
}): boolean {
  return game.provider === 'retro' && !game.installed && Boolean(game.retro?.romm?.remoteOnly)
}

function fileBasename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  return normalized.slice(normalized.lastIndexOf('/') + 1)
}

function fileStem(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return (dot > 0 ? fileName.slice(0, dot) : fileName).toLocaleLowerCase('en-US').trim()
}

function normalizeTitleKey(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase('en-US')
    .replace(/['’`]/gu, '')
    .replace(/[^a-z0-9\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function normalizeHash(value: string | undefined): string | undefined {
  if (!value) return undefined
  const trimmed = value.trim().toLocaleLowerCase('en-US')
  return /^[a-f0-9]{32}$/u.test(trimmed) ? trimmed : undefined
}

/**
 * Reconciles local scanned ROMs with RomM server ROMs.
 * Any ROM that already exists locally appears ONCE using the local copy,
 * optionally enriched with RomM metadata (cover/summary). Only ROMs missing
 * locally are returned in `remoteOnly`.
 */
export function reconcileLocalAndRommRoms(
  localRoms: readonly RommLocalMatchCandidate[],
  rommRoms: readonly RommRemoteRom[]
): RommReconcileResult {
  const localBySystem = new Map<RetroSystemId, RommLocalMatchCandidate[]>()
  for (const local of localRoms) {
    const list = localBySystem.get(local.systemId) ?? []
    list.push(local)
    localBySystem.set(local.systemId, list)
  }

  const localEnrichments = new Map<string, RommRemoteRom>()
  const remoteOnly: RommRemoteRom[] = []
  let deduplicatedCount = 0

  for (const remote of rommRoms) {
    if (!remote.hasFileOnDisk) continue
    const candidates = localBySystem.get(remote.systemId) ?? []
    const remoteHashes = new Set(
      [normalizeHash(remote.raHash), normalizeHash(remote.md5Hash)].filter(
        (value): value is string => Boolean(value)
      )
    )
    const remoteBaseName = fileBasename(remote.fsName).toLocaleLowerCase('en-US')
    const remoteDownloadName = rommDownloadFileName(remote).toLocaleLowerCase('en-US')
    const remoteStem = fileStem(remoteBaseName)
    const remoteDownloadStem = fileStem(remoteDownloadName)
    const remoteTitles = new Set(
      [
        normalizeTitleKey(remote.name),
        normalizeTitleKey(cleanRetroGameName(remote.fsName))
      ].filter(Boolean)
    )

    const match =
      // 1. Exact hash match (strongest identity)
      (remoteHashes.size > 0
        ? candidates.find((local) => {
            const localHash = normalizeHash(local.retroAchievementsHash)
            return Boolean(localHash && remoteHashes.has(localHash))
          })
        : undefined) ??
      // 2. Exact filename match (original or downloaded filename)
      candidates.find((local) => {
        const localName = fileBasename(local.romPath).toLocaleLowerCase('en-US')
        return localName === remoteBaseName || localName === remoteDownloadName
      }) ??
      // 3. Exact filename stem match within same system
      candidates.find((local) => {
        const localStem = fileStem(fileBasename(local.romPath))
        return Boolean(localStem) && (localStem === remoteStem || localStem === remoteDownloadStem)
      }) ??
      // 4. Cleaned title match within same system
      candidates.find((local) => {
        const localTitle = normalizeTitleKey(local.fallbackName)
        return Boolean(localTitle) && remoteTitles.has(localTitle)
      })

    if (match) {
      deduplicatedCount += 1
      if (!localEnrichments.has(match.providerGameId)) {
        localEnrichments.set(match.providerGameId, remote)
      }
      continue
    }

    remoteOnly.push(remote)
  }

  return { localEnrichments, remoteOnly, deduplicatedCount }
}
