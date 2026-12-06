import { randomBytes } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { link, lstat, mkdir, rename, rm, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ROMM_API_TIMEOUT_MS,
  ROMM_DEFAULT_PAGE_SIZE,
  ROMM_DOWNLOAD_IDLE_TIMEOUT_MS,
  ROMM_MAX_PAGES_PER_PLATFORM,
  buildRommAuthorizationHeader,
  isDestinationWithinDirectory,
  mapRommPlatformToRetroSystem,
  resolveRommCoverUrl,
  rommDownloadFileName,
  validateRommServerUrl,
  type RommAuthCredentials,
  type RommErrorCode,
  type RommPlatformInput,
  type RommPlatformSummary,
  type RommRemoteRom
} from '../../shared/rommPolicy'

export type RommFetch = (input: string | URL, init?: RequestInit) => Promise<Response>

export class RommClientError extends Error {
  readonly code: RommErrorCode
  readonly status?: number

  constructor(code: RommErrorCode, message: string, status?: number) {
    super(message)
    this.name = 'RommClientError'
    this.code = code
    this.status = status
  }
}

export interface RommClientConfig {
  serverUrl: string
  credentials: RommAuthCredentials
  apiTimeoutMs?: number
  downloadIdleTimeoutMs?: number
  pageSize?: number
}

export interface RommHeartbeatInfo {
  version?: string
}

export interface RommConnectionCheckResult {
  serverVersion?: string
  platforms: RommPlatformSummary[]
  mappedPlatformCount: number
  romCount: number
}

export interface RommDownloadProgressUpdate {
  phase: 'starting' | 'downloading' | 'verifying' | 'completed' | 'failed' | 'cancelled'
  receivedBytes: number
  totalBytes?: number
  fileName: string
}

export interface RommDownloadFileResult {
  filePath: string
  fileName: string
  fileSizeBytes: number
}

const MAX_REDIRECTS = 3

interface RawRomItem {
  id?: unknown
  platform_id?: unknown
  platform_slug?: unknown
  platform_fs_slug?: unknown
  name?: unknown
  fs_name?: unknown
  fs_name_no_ext?: unknown
  fs_size_bytes?: unknown
  summary?: unknown
  path_cover_large?: unknown
  path_cover_small?: unknown
  url_cover?: unknown
  md5_hash?: unknown
  ra_hash?: unknown
  ra_id?: unknown
  has_multiple_files?: unknown
  has_simple_single_file?: unknown
  has_file_on_disk?: unknown
  missing_from_fs?: unknown
}

function isAbortLikeError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return (
    error.name === 'AbortError' ||
    error.name === 'TimeoutError' ||
    /aborted|timed?\s*out/iu.test(error.message)
  )
}

function mapHttpStatusToError(status: number, context: string): RommClientError {
  if (status === 401) {
    return new RommClientError('auth-failed', `${context}: HTTP 401 Unauthorized`, status)
  }
  if (status === 403) {
    return new RommClientError('forbidden', `${context}: HTTP 403 Forbidden`, status)
  }
  if (status === 404) {
    return new RommClientError('not-found', `${context}: HTTP 404 Not Found`, status)
  }
  if (status >= 500) {
    return new RommClientError('server-error', `${context}: HTTP ${status}`, status)
  }
  return new RommClientError('invalid-response', `${context}: HTTP ${status}`, status)
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function asNonNegativeInt(value: unknown): number {
  const num = Number(value)
  return Number.isFinite(num) && num >= 0 ? Math.trunc(num) : 0
}

function normalizeRawPlatform(raw: unknown): RommPlatformSummary | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const candidate = raw as RommPlatformInput
  const id = Number(candidate.id)
  if (!Number.isInteger(id) || id <= 0) return null
  if (candidate.missing_from_fs === true) return null
  const slug = asNonEmptyString(candidate.slug) ?? asNonEmptyString(candidate.fs_slug) ?? ''
  const fsSlug = asNonEmptyString(candidate.fs_slug) ?? slug
  if (!slug && !fsSlug) return null
  const name =
    asNonEmptyString(candidate.display_name) ??
    asNonEmptyString(candidate.custom_name) ??
    asNonEmptyString(candidate.name) ??
    slug
  return {
    id,
    slug,
    fsSlug,
    name,
    romCount: asNonNegativeInt(candidate.rom_count),
    mappedSystemId: mapRommPlatformToRetroSystem(candidate)
  }
}

function normalizeRawRom(
  raw: unknown,
  platform: RommPlatformSummary,
  serverUrl: string
): RommRemoteRom | null {
  if (!platform.mappedSystemId) return null
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const item = raw as RawRomItem
  const id = Number(item.id)
  if (!Number.isInteger(id) || id <= 0) return null
  if (item.missing_from_fs === true || item.has_file_on_disk === false) return null
  const fsName = asNonEmptyString(item.fs_name)
  if (!fsName) return null
  const fsNameNoExt =
    asNonEmptyString(item.fs_name_no_ext) ??
    (fsName.includes('.') ? fsName.slice(0, fsName.lastIndexOf('.')) : fsName)
  const name = asNonEmptyString(item.name) ?? fsNameNoExt
  const raIdNum = Number(item.ra_id)
  const multiFile =
    item.has_multiple_files === true && item.has_simple_single_file !== true
  return {
    id,
    platformId: Number.isInteger(Number(item.platform_id)) && Number(item.platform_id) > 0
      ? Number(item.platform_id)
      : platform.id,
    platformSlug: asNonEmptyString(item.platform_slug) ?? platform.slug,
    platformFsSlug: asNonEmptyString(item.platform_fs_slug) ?? platform.fsSlug,
    systemId: platform.mappedSystemId,
    name,
    fsName,
    fsNameNoExt,
    fsSizeBytes: asNonNegativeInt(item.fs_size_bytes),
    summary: asNonEmptyString(item.summary),
    coverUrl: resolveRommCoverUrl(serverUrl, {
      path_cover_large: asNonEmptyString(item.path_cover_large),
      path_cover_small: asNonEmptyString(item.path_cover_small),
      url_cover: asNonEmptyString(item.url_cover)
    }),
    md5Hash: asNonEmptyString(item.md5_hash)?.toLocaleLowerCase('en-US'),
    raHash: asNonEmptyString(item.ra_hash)?.toLocaleLowerCase('en-US'),
    raId: Number.isInteger(raIdNum) && raIdNum > 0 ? raIdNum : undefined,
    multiFile,
    hasFileOnDisk: item.has_file_on_disk !== false
  }
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await lstat(targetPath)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function commitFileWithoutOverwrite(tempPath: string, destinationPath: string): Promise<void> {
  try {
    // Hard-link fails atomically with EEXIST if destination already exists.
    await link(tempPath, destinationPath)
    await unlink(tempPath).catch(() => undefined)
    return
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST') {
      throw new RommClientError('already-exists', 'ROM file already exists on disk')
    }
    if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EXDEV') {
      throw error
    }
  }

  // Fallback for filesystems without hard links: re-verify absence before atomic rename.
  if (await pathExists(destinationPath)) {
    throw new RommClientError('already-exists', 'ROM file already exists on disk')
  }
  await rename(tempPath, destinationPath)
}

async function readChunkWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleTimeoutMs: number,
  externalSignal?: AbortSignal
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (externalSignal?.aborted) {
    throw new RommClientError('cancelled', 'Download cancelled')
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  try {
    return await new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
      timer = setTimeout(() => {
        void reader.cancel().catch(() => undefined)
        reject(new RommClientError('timeout', 'ROM download timed out'))
      }, idleTimeoutMs)
      if (externalSignal) {
        onAbort = () => {
          void reader.cancel().catch(() => undefined)
          reject(new RommClientError('cancelled', 'Download cancelled'))
        }
        externalSignal.addEventListener('abort', onAbort, { once: true })
      }
      reader.read().then(resolve, reject)
    })
  } finally {
    if (timer) clearTimeout(timer)
    if (externalSignal && onAbort) {
      externalSignal.removeEventListener('abort', onAbort)
    }
  }
}

/**
 * Pure RomM REST API client + atomic ROM downloader.
 * Zero Electron dependencies so it can be verified end-to-end against a local
 * mock RomM server in Node (`scripts/verify-romm.ts`).
 */
export class RommClient {
  private readonly fetchImpl: RommFetch

  constructor(fetchImpl: RommFetch = (input, init) => fetch(input, init)) {
    this.fetchImpl = fetchImpl
  }

  private validatedBaseUrl(serverUrl: string): { url: string; origin: string } {
    const validated = validateRommServerUrl(serverUrl)
    if (!validated.ok) {
      throw new RommClientError('invalid-url', `Invalid RomM server URL (${validated.reason})`)
    }
    return { url: validated.url, origin: validated.origin }
  }

  private async fetchSameOrigin(
    targetUrl: string,
    expectedOrigin: string,
    options: {
      authorization?: string
      accept?: string
      timeoutMs?: number
      signal?: AbortSignal
      context: string
    }
  ): Promise<Response> {
    let currentUrl = targetUrl
    for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
      const controller = new AbortController()
      const timeoutMs = options.timeoutMs ?? ROMM_API_TIMEOUT_MS
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, timeoutMs)
      const onExternalAbort = (): void => controller.abort()
      options.signal?.addEventListener('abort', onExternalAbort, { once: true })
      if (options.signal?.aborted) controller.abort()

      try {
        const headers: Record<string, string> = {}
        if (options.authorization) headers.Authorization = options.authorization
        if (options.accept) headers.Accept = options.accept
        const response = await this.fetchImpl(currentUrl, {
          method: 'GET',
          headers,
          redirect: 'manual',
          signal: controller.signal
        })

        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location')
          await response.body?.cancel().catch(() => undefined)
          if (!location || redirectCount >= MAX_REDIRECTS) {
            throw new RommClientError('invalid-response', `${options.context}: invalid redirect`)
          }
          const resolved = new URL(location, currentUrl)
          if (resolved.origin !== expectedOrigin) {
            throw new RommClientError(
              'invalid-response',
              `${options.context}: blocked cross-origin redirect`
            )
          }
          currentUrl = resolved.toString()
          continue
        }

        return response
      } catch (error) {
        if (error instanceof RommClientError) throw error
        if (options.signal?.aborted) {
          throw new RommClientError('cancelled', `${options.context}: cancelled`)
        }
        if (timedOut || isAbortLikeError(error)) {
          throw new RommClientError('timeout', `${options.context}: request timed out`)
        }
        throw new RommClientError(
          'unreachable',
          `${options.context}: ${error instanceof Error ? error.message : 'network error'}`
        )
      } finally {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onExternalAbort)
      }
    }
    throw new RommClientError('invalid-response', `${options.context}: too many redirects`)
  }

  private async fetchJson<T>(
    targetUrl: string,
    expectedOrigin: string,
    options: {
      authorization?: string
      timeoutMs?: number
      signal?: AbortSignal
      context: string
    }
  ): Promise<T> {
    const response = await this.fetchSameOrigin(targetUrl, expectedOrigin, {
      ...options,
      accept: 'application/json'
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw mapHttpStatusToError(response.status, options.context)
    }
    try {
      return (await response.json()) as T
    } catch {
      throw new RommClientError('invalid-response', `${options.context}: malformed JSON response`)
    }
  }

  async getHeartbeat(
    serverUrl: string,
    options?: { timeoutMs?: number; signal?: AbortSignal }
  ): Promise<RommHeartbeatInfo> {
    const { url, origin } = this.validatedBaseUrl(serverUrl)
    const payload = await this.fetchJson<Record<string, unknown>>(
      `${url}/api/heartbeat`,
      origin,
      {
        timeoutMs: options?.timeoutMs ?? ROMM_API_TIMEOUT_MS,
        signal: options?.signal,
        context: 'RomM heartbeat'
      }
    )
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new RommClientError('invalid-response', 'Unexpected RomM heartbeat payload')
    }
    const system = payload.SYSTEM as Record<string, unknown> | undefined
    const version = asNonEmptyString(system?.VERSION)
    if (!version && !('SYSTEM' in payload)) {
      throw new RommClientError('invalid-response', 'Server did not respond like a RomM instance')
    }
    return { version }
  }

  async listPlatforms(
    config: RommClientConfig,
    options?: { signal?: AbortSignal }
  ): Promise<RommPlatformSummary[]> {
    const { url, origin } = this.validatedBaseUrl(config.serverUrl)
    const authorization = buildRommAuthorizationHeader(config.credentials)
    const payload = await this.fetchJson<unknown>(`${url}/api/platforms`, origin, {
      authorization,
      timeoutMs: config.apiTimeoutMs ?? ROMM_API_TIMEOUT_MS,
      signal: options?.signal,
      context: 'RomM platforms'
    })
    if (!Array.isArray(payload)) {
      throw new RommClientError('invalid-response', 'RomM /api/platforms did not return an array')
    }
    return payload
      .map((item) => normalizeRawPlatform(item))
      .filter((item): item is RommPlatformSummary => item !== null)
  }

  async testConnection(
    config: RommClientConfig,
    options?: { signal?: AbortSignal }
  ): Promise<RommConnectionCheckResult> {
    const heartbeat = await this.getHeartbeat(config.serverUrl, {
      timeoutMs: config.apiTimeoutMs,
      signal: options?.signal
    })
    const platforms = await this.listPlatforms(config, options)
    const mapped = platforms.filter((platform) => Boolean(platform.mappedSystemId))
    const romCount = mapped.reduce((total, platform) => total + platform.romCount, 0)
    return {
      serverVersion: heartbeat.version,
      platforms,
      mappedPlatformCount: mapped.length,
      romCount
    }
  }

  async listRomsForPlatform(
    config: RommClientConfig,
    platform: RommPlatformSummary,
    options?: { signal?: AbortSignal; maxPages?: number }
  ): Promise<RommRemoteRom[]> {
    if (!platform.mappedSystemId) return []
    const { url, origin } = this.validatedBaseUrl(config.serverUrl)
    const authorization = buildRommAuthorizationHeader(config.credentials)
    const limit = Math.max(1, Math.min(config.pageSize ?? ROMM_DEFAULT_PAGE_SIZE, 1000))
    const maxPages = options?.maxPages ?? ROMM_MAX_PAGES_PER_PLATFORM

    const collected: RommRemoteRom[] = []
    const seenIds = new Set<number>()
    let offset = 0

    for (let page = 0; page < maxPages; page += 1) {
      const query = new URLSearchParams({
        platform_ids: String(platform.id),
        limit: String(limit),
        offset: String(offset),
        with_char_index: 'false',
        with_filter_values: 'false',
        with_rom_id_index: 'false'
      })
      const payload = await this.fetchJson<unknown>(`${url}/api/roms?${query.toString()}`, origin, {
        authorization,
        timeoutMs: config.apiTimeoutMs ?? ROMM_API_TIMEOUT_MS,
        signal: options?.signal,
        context: `RomM roms (platform ${platform.id}, offset ${offset})`
      })
      if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
        throw new RommClientError('invalid-response', 'RomM /api/roms returned an invalid page')
      }
      const pageObj = payload as { items?: unknown; total?: unknown }
      if (!Array.isArray(pageObj.items)) {
        throw new RommClientError('invalid-response', 'RomM /api/roms page is missing items[]')
      }

      for (const rawItem of pageObj.items) {
        const rom = normalizeRawRom(rawItem, platform, url)
        if (!rom || seenIds.has(rom.id)) continue
        seenIds.add(rom.id)
        collected.push(rom)
      }

      const receivedCount = pageObj.items.length
      if (receivedCount === 0) break
      offset += receivedCount
      const total = Number(pageObj.total)
      if (Number.isFinite(total) && total >= 0) {
        if (offset >= total) break
      } else if (receivedCount < limit) {
        break
      }
    }

    return collected
  }

  async listAllMappedRoms(
    config: RommClientConfig,
    options?: { signal?: AbortSignal }
  ): Promise<{ platforms: RommPlatformSummary[]; roms: RommRemoteRom[] }> {
    const platforms = await this.listPlatforms(config, options)
    const mapped = platforms.filter(
      (platform) => Boolean(platform.mappedSystemId) && platform.romCount > 0
    )
    const roms: RommRemoteRom[] = []
    for (const platform of mapped) {
      const platformRoms = await this.listRomsForPlatform(config, platform, options)
      roms.push(...platformRoms)
    }
    return { platforms, roms }
  }

  async fetchCoverBytes(
    config: RommClientConfig,
    coverUrl: string,
    options?: { signal?: AbortSignal; maxBytes?: number }
  ): Promise<{ buffer: Buffer; contentType: string }> {
    const { origin } = this.validatedBaseUrl(config.serverUrl)
    const parsedCover = new URL(coverUrl)
    const sameOrigin = parsedCover.origin === origin
    if (parsedCover.protocol !== 'https:' && !(sameOrigin && parsedCover.protocol === 'http:')) {
      throw new RommClientError('invalid-url', 'Unsupported RomM cover URL')
    }
    const response = await this.fetchSameOrigin(parsedCover.toString(), parsedCover.origin, {
      authorization: sameOrigin ? buildRommAuthorizationHeader(config.credentials) : undefined,
      timeoutMs: config.apiTimeoutMs ?? ROMM_API_TIMEOUT_MS,
      signal: options?.signal,
      context: 'RomM cover'
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw mapHttpStatusToError(response.status, 'RomM cover')
    }
    const maxBytes = options?.maxBytes ?? 20 * 1024 * 1024
    const arrayBuffer = await response.arrayBuffer()
    if (arrayBuffer.byteLength === 0 || arrayBuffer.byteLength > maxBytes) {
      throw new RommClientError('invalid-response', 'Invalid RomM cover size')
    }
    return {
      buffer: Buffer.from(arrayBuffer),
      contentType: response.headers.get('content-type') ?? 'application/octet-stream'
    }
  }

  async downloadRomToDirectory(
    config: RommClientConfig,
    rom: Pick<RommRemoteRom, 'id' | 'fsName' | 'fsNameNoExt' | 'fsSizeBytes' | 'multiFile'>,
    targetDirectory: string,
    options?: {
      signal?: AbortSignal
      onProgress?: (progress: RommDownloadProgressUpdate) => void
    }
  ): Promise<RommDownloadFileResult> {
    const { url, origin } = this.validatedBaseUrl(config.serverUrl)
    const authorization = buildRommAuthorizationHeader(config.credentials)
    const fileName = rommDownloadFileName(rom)
    const destinationPath = join(targetDirectory, fileName)
    if (!isDestinationWithinDirectory(targetDirectory, destinationPath)) {
      throw new RommClientError('download-failed', 'Invalid destination path for ROM download')
    }

    await mkdir(targetDirectory, { recursive: true })
    if (await pathExists(destinationPath)) {
      throw new RommClientError('already-exists', `ROM file already exists: ${fileName}`)
    }

    const requestFileName = rom.multiFile
      ? fileName.replace(/\.zip$/iu, '')
      : rom.fsName || fileName
    const downloadUrl = `${url}/api/roms/${rom.id}/content/${encodeURIComponent(requestFileName)}`

    options?.onProgress?.({
      phase: 'starting',
      receivedBytes: 0,
      totalBytes: rom.fsSizeBytes > 0 ? rom.fsSizeBytes : undefined,
      fileName
    })

    const response = await this.fetchSameOrigin(downloadUrl, origin, {
      authorization,
      timeoutMs: config.apiTimeoutMs ?? ROMM_API_TIMEOUT_MS,
      signal: options?.signal,
      context: `RomM download (${rom.id})`
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw mapHttpStatusToError(response.status, `RomM download (${rom.id})`)
    }
    if (!response.body) {
      throw new RommClientError('invalid-response', 'RomM download response had no body')
    }

    const headerLengthRaw = response.headers.get('content-length')
    const headerLength =
      headerLengthRaw !== null && /^\d+$/u.test(headerLengthRaw.trim())
        ? Number(headerLengthRaw.trim())
        : undefined
    const totalBytes =
      headerLength && headerLength > 0
        ? headerLength
        : !rom.multiFile && rom.fsSizeBytes > 0
          ? rom.fsSizeBytes
          : undefined

    const tempPath = join(
      targetDirectory,
      `.romm-${rom.id}-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}.part`
    )
    const stream = createWriteStream(tempPath, { flags: 'wx' })
    const reader = response.body.getReader()
    const idleTimeoutMs = config.downloadIdleTimeoutMs ?? ROMM_DOWNLOAD_IDLE_TIMEOUT_MS
    let receivedBytes = 0
    let lastEmitAt = 0

    try {
      while (true) {
        const { done, value } = await readChunkWithIdleTimeout(
          reader,
          idleTimeoutMs,
          options?.signal
        )
        if (done) break
        if (!value || value.byteLength === 0) continue

        receivedBytes += value.byteLength
        const canContinue = stream.write(value)
        if (!canContinue) {
          await new Promise<void>((resolve, reject) => {
            stream.once('drain', resolve)
            stream.once('error', reject)
          })
        }

        const now = Date.now()
        if (now - lastEmitAt >= 120) {
          lastEmitAt = now
          options?.onProgress?.({
            phase: 'downloading',
            receivedBytes,
            totalBytes,
            fileName
          })
        }
      }

      await new Promise<void>((resolve, reject) => {
        stream.end((error?: Error | null) => (error ? reject(error) : resolve()))
      })

      options?.onProgress?.({
        phase: 'verifying',
        receivedBytes,
        totalBytes,
        fileName
      })

      if (receivedBytes <= 0) {
        throw new RommClientError('size-mismatch', 'Downloaded ROM file was empty')
      }
      if (headerLength !== undefined && receivedBytes !== headerLength) {
        throw new RommClientError(
          'size-mismatch',
          `Downloaded ROM size mismatch: expected ${headerLength} bytes (Content-Length), got ${receivedBytes}`
        )
      }
      if (!rom.multiFile && rom.fsSizeBytes > 0 && receivedBytes !== rom.fsSizeBytes) {
        throw new RommClientError(
          'size-mismatch',
          `Downloaded ROM size mismatch: expected ${rom.fsSizeBytes} bytes, got ${receivedBytes}`
        )
      }

      if (options?.signal?.aborted) throw new RommClientError('cancelled', 'RomM download cancelled')
      await commitFileWithoutOverwrite(tempPath, destinationPath)
      options?.onProgress?.({
        phase: 'completed',
        receivedBytes,
        totalBytes: receivedBytes,
        fileName
      })

      return {
        filePath: destinationPath,
        fileName,
        fileSizeBytes: receivedBytes
      }
    } catch (error) {
      stream.destroy()
      await reader.cancel().catch(() => undefined)
      await rm(tempPath, { force: true }).catch(() => undefined)
      if (error instanceof RommClientError) {
        options?.onProgress?.({
          phase: error.code === 'cancelled' ? 'cancelled' : 'failed',
          receivedBytes,
          totalBytes,
          fileName
        })
        throw error
      }
      const wrapped = new RommClientError(
        'download-failed',
        error instanceof Error ? error.message : 'ROM download failed'
      )
      options?.onProgress?.({
        phase: 'failed',
        receivedBytes,
        totalBytes,
        fileName
      })
      throw wrapped
    }
  }
}
