import type { MoonlightHostIssue } from './ipc'

/** Official Moonlight PC website and GitHub releases (moonlight-qt). */
export const MOONLIGHT_OFFICIAL_URL = 'https://moonlight-stream.org/'
export const MOONLIGHT_DOWNLOAD_URL =
  'https://github.com/moonlight-stream/moonlight-qt/releases'
export const MOONLIGHT_EXECUTABLE_NAME = 'Moonlight.exe'
export const MOONLIGHT_MAX_HOSTS = 8
export const MOONLIGHT_HOST_MAX_LENGTH = 253
export const MOONLIGHT_APP_NAME_MAX_LENGTH = 200
export const MOONLIGHT_MAX_APPS_PER_HOST = 250

const HOST_ALLOWED_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,252}$/i
const BRACKETED_IPV6_PATTERN = /^\[[0-9a-f:]+\](?::[0-9]{1,5})?$/i
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f-\u009f]/

export interface MoonlightHostApp {
  name: string
  appId?: number
  hdrSupported?: boolean
  hidden?: boolean
  boxArtUrl?: string
}

export function isMoonlightSupportedPlatform(platform: NodeJS.Platform): boolean {
  return platform === 'win32'
}

/**
 * Validates a Moonlight host target (hostname, UUID, IPv4, or IPv6).
 * Rejects leading dashes (CLI flag injection), whitespace, quotes, and shell characters.
 */
export function normalizeMoonlightHost(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (
    !trimmed ||
    trimmed.length > MOONLIGHT_HOST_MAX_LENGTH ||
    trimmed.startsWith('-') ||
    CONTROL_CHAR_PATTERN.test(trimmed) ||
    /\s/.test(trimmed)
  ) {
    return undefined
  }
  if (BRACKETED_IPV6_PATTERN.test(trimmed)) return trimmed
  if (HOST_ALLOWED_PATTERN.test(trimmed)) return trimmed
  return undefined
}

export function normalizeMoonlightHosts(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const hosts: string[] = []
  for (const entry of value) {
    const host = normalizeMoonlightHost(entry)
    if (!host) continue
    const key = host.toLocaleLowerCase('en-US')
    if (seen.has(key)) continue
    seen.add(key)
    hosts.push(host)
    if (hosts.length >= MOONLIGHT_MAX_HOSTS) break
  }
  return hosts
}

export function isValidMoonlightAppName(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  return (
    trimmed.length > 0 &&
    trimmed.length <= MOONLIGHT_APP_NAME_MAX_LENGTH &&
    !CONTROL_CHAR_PATTERN.test(trimmed)
  )
}

/**
 * Upstream moonlight-qt CLI syntax (app/cli/commandlineparser.cpp):
 *   Moonlight.exe list [--csv] <host>
 */
export function moonlightListArguments(host: string, csv = true): string[] {
  const normalized = normalizeMoonlightHost(host)
  if (!normalized) throw new Error('Invalid Moonlight host')
  return csv ? ['list', '--csv', normalized] : ['list', normalized]
}

/**
 * Upstream moonlight-qt CLI syntax (app/cli/commandlineparser.cpp):
 *   Moonlight.exe stream <host> <app>
 */
export function moonlightStreamArguments(host: string, appName: string): string[] {
  const normalizedHost = normalizeMoonlightHost(host)
  if (!normalizedHost) throw new Error('Invalid Moonlight host')
  if (!isValidMoonlightAppName(appName)) throw new Error('Invalid Moonlight app name')
  return ['stream', normalizedHost, appName.trim()]
}

/** Durable, filesystem-safe providerGameId for a Moonlight host + app entry. */
export function moonlightProviderGameId(host: string, appName: string): string {
  const normalizedHost = normalizeMoonlightHost(host)
  if (!normalizedHost) throw new Error('Invalid Moonlight host')
  if (!isValidMoonlightAppName(appName)) throw new Error('Invalid Moonlight app name')
  const slug = (value: string): string =>
    value
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'app'
  // Deterministic 32-bit FNV-1a hash prevents collisions between punctuation/unicode variants.
  const raw = `${normalizedHost.toLowerCase()}\0${appName.trim().toLowerCase()}`
  let hash = 0x811c9dc5
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  const suffix = (hash >>> 0).toString(16).padStart(8, '0')
  return `${slug(normalizedHost)}-${slug(appName)}-${suffix}`
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"'
        i++
      } else {
        inQuotes = !inQuotes
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  fields.push(current)
  return fields
}

function safeBoxArtUrl(value: string | undefined): string | undefined {
  const raw = value?.trim()
  if (!raw || raw.length > 2_048) return undefined
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'https:') return parsed.toString()
    return undefined
  } catch {
    return undefined
  }
}

/**
 * Parses stdout of `Moonlight.exe list --csv <host>` or plain `Moonlight.exe list <host>`.
 * Matches upstream app/cli/listapps.cpp format:
 *   Header: Name, ID, HDR Support, App Collection Game, Hidden, Direct Launch, Boxart URL
 *   Row:    "Steam",12345,true,false,false,false,"file:///..."
 */
export function parseMoonlightListOutput(stdout: string): MoonlightHostApp[] {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  if (lines.length === 0) return []

  const isCsv = /^Name,\s*ID,\s*HDR Support/i.test(lines[0])
  const seen = new Set<string>()
  const apps: MoonlightHostApp[] = []

  if (isCsv) {
    for (const line of lines.slice(1)) {
      const columns = parseCsvLine(line)
      if (columns.length < 2) continue
      const name = columns[0]?.trim()
      if (!isValidMoonlightAppName(name)) continue
      const hidden = columns[4]?.trim().toLowerCase() === 'true'
      if (hidden) continue
      const key = name.toLocaleLowerCase('en-US')
      if (seen.has(key)) continue
      seen.add(key)

      const parsedId = Number.parseInt(columns[1]?.trim() ?? '', 10)
      const hdrSupported = columns[2]?.trim().toLowerCase() === 'true'
      const boxArtUrl = safeBoxArtUrl(columns[6])
      apps.push({
        name,
        appId: Number.isSafeInteger(parsedId) && parsedId > 0 ? parsedId : undefined,
        hdrSupported,
        hidden: false,
        boxArtUrl
      })
      if (apps.length >= MOONLIGHT_MAX_APPS_PER_HOST) break
    }
    return apps
  }

  for (const line of lines) {
    if (!isValidMoonlightAppName(line)) continue
    // Ignore status lines if --verbose was ever enabled by the environment.
    if (/^(?:Establishing connection to PC|Loading app list)\.\.\.$/i.test(line)) continue
    const key = line.toLocaleLowerCase('en-US')
    if (seen.has(key)) continue
    seen.add(key)
    apps.push({ name: line })
    if (apps.length >= MOONLIGHT_MAX_APPS_PER_HOST) break
  }

  return apps
}

export function isMoonlightUnknownCsvOptionError(stderr: string): boolean {
  return /unknown options?.*\bcsv\b/i.test(stderr)
}

export function classifyMoonlightCliError(
  stderr: string,
  timedOut = false
): MoonlightHostIssue {
  if (timedOut) return 'unreachable'
  const text = stderr.toLowerCase()
  if (text.includes('has not been paired') || text.includes('pair before')) {
    return 'not-paired'
  }
  if (
    text.includes('failed to connect') ||
    text.includes('timed out') ||
    text.includes('timeout') ||
    text.includes('host not found') ||
    text.includes('unreachable')
  ) {
    return 'unreachable'
  }
  return 'cli-error'
}
