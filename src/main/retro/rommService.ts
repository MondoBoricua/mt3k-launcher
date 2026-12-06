import { createHash } from 'node:crypto'
import type {
  LibraryGame,
  RommConnectionTestInput,
  RommConnectionTestResult,
  RommCredentialInput,
  RommCredentialStatus,
  RommDownloadProgress,
  RommStatus
} from '@shared/ipc'
import {
  buildRommAuthorizationHeader,
  validateRommServerUrl,
  type RommAuthCredentials,
  type RommErrorCode,
  type RommPlatformSummary,
  type RommRemoteRom
} from '@shared/rommPolicy'
import { diagnosticLog } from '../diagnosticLogStartup'
import { fetchWithElectronNet } from '../networkFetch'
import { settingsStore } from '../settingsStore'
import { RommClient, RommClientError } from './rommClient'
import { rommCredentials } from './rommCredentials'
import { normalizeRommCredentials } from './rommCredentialVault'
import { retroSetupService } from './retroSetup'

export interface RommSyncCatalogResult {
  ok: boolean
  platforms: RommPlatformSummary[]
  roms: RommRemoteRom[]
  error?: string
  errorCode?: RommErrorCode
}

const client = new RommClient(fetchWithElectronNet)

function sanitizeErrorForLog(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  // Scrub anything resembling Bearer/Basic auth tokens just in case.
  return raw
    .replace(/Bearer\s+\S+/giu, 'Bearer [redacted]')
    .replace(/Basic\s+\S+/giu, 'Basic [redacted]')
    .replace(/rmm_[a-f0-9]+/giu, 'rmm_[redacted]')
    .slice(0, 400)
}

export class RommService {
  private state: RommStatus['state'] = 'disabled'
  private serverVersion: string | undefined
  private platformCount = 0
  private mappedPlatformCount = 0
  private romCount = 0
  private remoteOnlyCount = 0
  private deduplicatedCount = 0
  private lastSyncedAt: number | undefined
  private lastError: string | undefined
  private lastErrorCode: RommErrorCode | undefined
  private catalogController: AbortController | undefined
  private connectionGeneration = 0
  private readonly activeDownloads = new Map<string, AbortController>()

  isEnabled(): boolean {
    return settingsStore.store.rommEnabled === true
  }

  getValidatedServerUrl(): { url: string; origin: string } | null {
    const validated = validateRommServerUrl(settingsStore.store.rommServerUrl)
    return validated.ok ? { url: validated.url, origin: validated.origin } : null
  }

  getServerIdentity(): string | undefined {
    const url = this.getValidatedServerUrl()?.url
    return url ? createHash('sha256').update(url).digest('hex') : undefined
  }

  invalidateConnection(): void {
    this.connectionGeneration++
    this.catalogController?.abort()
    for (const controller of this.activeDownloads.values()) controller.abort()
    this.resetDisabledState()
    this.serverVersion = undefined
    this.lastSyncedAt = undefined
  }

  getCredentialStatus(): RommCredentialStatus {
    return rommCredentials.getStatus()
  }

  setCredentials(input: RommCredentialInput | unknown): RommCredentialStatus {
    const status = rommCredentials.setCredentials(input)
    if (this.lastErrorCode === 'missing-credentials' || this.lastErrorCode === 'auth-failed') {
      this.lastError = undefined
      this.lastErrorCode = undefined
      this.state = this.isEnabled() ? 'idle' : 'disabled'
    }
    return status
  }

  clearCredentials(): RommCredentialStatus {
    const status = rommCredentials.clear()
    this.serverVersion = undefined
    this.platformCount = 0
    this.mappedPlatformCount = 0
    this.romCount = 0
    this.remoteOnlyCount = 0
    this.deduplicatedCount = 0
    this.lastError = undefined
    this.lastErrorCode = undefined
    this.state = this.isEnabled() ? 'unconfigured' : 'disabled'
    return status
  }

  getStatus(): RommStatus {
    const enabled = this.isEnabled()
    const validatedUrl = this.getValidatedServerUrl()
    const credentialStatus = this.getCredentialStatus()

    let state = this.state
    if (!enabled) {
      state = 'disabled'
    } else if (!validatedUrl || !credentialStatus.configured) {
      state = 'unconfigured'
    } else if (state === 'disabled' || state === 'unconfigured') {
      state = 'idle'
    }

    return {
      enabled,
      serverUrl: validatedUrl?.url ?? settingsStore.store.rommServerUrl,
      state,
      credentialStatus,
      serverVersion: this.serverVersion,
      platformCount: this.platformCount,
      mappedPlatformCount: this.mappedPlatformCount,
      romCount: this.romCount,
      remoteOnlyCount: this.remoteOnlyCount,
      deduplicatedCount: this.deduplicatedCount,
      lastSyncedAt: this.lastSyncedAt,
      lastError: enabled ? this.lastError : undefined,
      lastErrorCode: enabled ? this.lastErrorCode : undefined
    }
  }

  recordReconciliationCounts(remoteOnlyCount: number, deduplicatedCount: number): void {
    this.remoteOnlyCount = remoteOnlyCount
    this.deduplicatedCount = deduplicatedCount
  }

  resetDisabledState(): void {
    this.state = 'disabled'
    this.platformCount = 0
    this.mappedPlatformCount = 0
    this.romCount = 0
    this.remoteOnlyCount = 0
    this.deduplicatedCount = 0
    this.lastError = undefined
    this.lastErrorCode = undefined
  }

  /**
   * Used by imageCache.ts to fetch RomM cover art with the configured
   * Authorization header — ONLY when RomM is enabled and the target URL matches
   * the exact configured RomM server origin.
   */
  isAuthorizedRommUrl(rawUrl: string): boolean {
    if (!this.isEnabled()) return false
    const server = this.getValidatedServerUrl()
    if (!server) return false
    try {
      const parsed = new URL(rawUrl)
      return (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        !parsed.username &&
        !parsed.password &&
        parsed.origin === server.origin
      )
    } catch {
      return false
    }
  }

  getAuthorizedImageFetchConfig(targetUrl: URL): { headers: Record<string, string> } | null {
    if (!this.isEnabled()) return null
    const server = this.getValidatedServerUrl()
    if (!server) return null
    if (
      (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') ||
      targetUrl.username ||
      targetUrl.password ||
      targetUrl.origin !== server.origin
    ) {
      return null
    }
    const credentials = rommCredentials.getCredentials()
    if (!credentials) return null
    return {
      headers: {
        Authorization: buildRommAuthorizationHeader(credentials)
      }
    }
  }

  async testConnection(input?: RommConnectionTestInput): Promise<RommConnectionTestResult> {
    const rawUrl = input?.serverUrl !== undefined ? input.serverUrl : settingsStore.store.rommServerUrl
    const validatedUrl = validateRommServerUrl(rawUrl)
    if (!validatedUrl.ok) {
      const message = `Invalid RomM server URL (${validatedUrl.reason})`
      void diagnosticLog.write('warn', `[romm] testConnection rejected URL: ${validatedUrl.reason}`)
      return { ok: false, errorCode: 'invalid-url', message }
    }

    let credentials: RommAuthCredentials | undefined
    const hasDraftToken = input?.authMode === 'token' && typeof input.token === 'string' && input.token.trim().length > 0
    const hasDraftBasic =
      input?.authMode === 'basic' &&
      typeof input.username === 'string' &&
      input.username.trim().length > 0 &&
      typeof input.password === 'string' &&
      input.password.length > 0

    if (hasDraftToken || hasDraftBasic) {
      try {
        credentials = normalizeRommCredentials(input)
      } catch (error) {
        return {
          ok: false,
          errorCode: 'missing-credentials',
          message: error instanceof Error ? error.message : 'Invalid RomM credentials'
        }
      }
    } else {
      credentials = rommCredentials.getCredentials()
    }

    if (!credentials) {
      return {
        ok: false,
        errorCode: 'missing-credentials',
        message: 'RomM credentials are not configured'
      }
    }

    const generation = this.connectionGeneration
    try {
      const check = await client.testConnection({
        serverUrl: validatedUrl.url,
        credentials
      })
      if (generation !== this.connectionGeneration) return { ok: false, errorCode: 'cancelled', message: 'RomM connection changed' }
      this.serverVersion = check.serverVersion
      this.platformCount = check.platforms.length
      this.mappedPlatformCount = check.mappedPlatformCount
      this.romCount = check.romCount
      this.lastError = undefined
      this.lastErrorCode = undefined
      if (this.isEnabled()) this.state = 'connected'
      void diagnosticLog.write(
        'info',
        `[romm] Connection verified (${validatedUrl.origin}, version=${check.serverVersion ?? 'unknown'}, platforms=${check.platforms.length}, mapped=${check.mappedPlatformCount})`
      )
      return {
        ok: true,
        serverVersion: check.serverVersion,
        platformCount: check.platforms.length,
        mappedPlatformCount: check.mappedPlatformCount,
        romCount: check.romCount
      }
    } catch (error) {
      if (generation !== this.connectionGeneration) return { ok: false, errorCode: 'cancelled', message: 'RomM connection changed' }
      const code: RommErrorCode = error instanceof RommClientError ? error.code : 'unreachable'
      const message = sanitizeErrorForLog(error)
      this.lastError = message
      this.lastErrorCode = code
      if (this.isEnabled()) this.state = 'error'
      void diagnosticLog.write(
        'warn',
        `[romm] Connection test failed (${validatedUrl.origin}, code=${code}): ${message}`
      )
      return { ok: false, errorCode: code, message }
    }
  }

  async syncCatalog(): Promise<RommSyncCatalogResult> {
    if (!this.isEnabled()) {
      this.resetDisabledState()
      return { ok: false, platforms: [], roms: [], errorCode: 'disabled', error: 'RomM is disabled' }
    }

    const server = this.getValidatedServerUrl()
    if (!server) {
      this.state = 'unconfigured'
      this.lastErrorCode = 'invalid-url'
      this.lastError = 'RomM server URL is not configured or invalid'
      return {
        ok: false,
        platforms: [],
        roms: [],
        errorCode: 'invalid-url',
        error: this.lastError
      }
    }

    const credentials = rommCredentials.getCredentials()
    if (!credentials) {
      this.state = 'unconfigured'
      this.lastErrorCode = 'missing-credentials'
      this.lastError = 'RomM credentials are not configured'
      return {
        ok: false,
        platforms: [],
        roms: [],
        errorCode: 'missing-credentials',
        error: this.lastError
      }
    }

    this.state = 'syncing'
    const controller = new AbortController()
    this.catalogController = controller
    const stale = (): boolean => controller.signal.aborted
    try {
      const { platforms, roms } = await client.listAllMappedRoms({
        serverUrl: server.url,
        credentials
      }, { signal: controller.signal })
      if (stale()) return { ok: false, platforms: [], roms: [], errorCode: 'cancelled' }
      const mapped = platforms.filter((platform) => Boolean(platform.mappedSystemId))
      this.platformCount = platforms.length
      this.mappedPlatformCount = mapped.length
      this.romCount = roms.length
      this.lastSyncedAt = Date.now()
      this.lastError = undefined
      this.lastErrorCode = undefined
      this.state = 'connected'
      void diagnosticLog.write(
        'info',
        `[romm] Synced catalog (${server.origin}): ${platforms.length} platforms (${mapped.length} mapped), ${roms.length} ROMs`
      )
      return { ok: true, platforms, roms }
    } catch (error) {
      if (stale()) return { ok: false, platforms: [], roms: [], errorCode: 'cancelled' }
      const code: RommErrorCode = error instanceof RommClientError ? error.code : 'unreachable'
      const message = sanitizeErrorForLog(error)
      this.state = 'error'
      this.lastError = message
      this.lastErrorCode = code
      void diagnosticLog.write(
        'warn',
        `[romm] Catalog sync failed (${server.origin}, code=${code}): ${message}`
      )
      return { ok: false, platforms: [], roms: [], errorCode: code, error: message }
    } finally {
      if (this.catalogController === controller) this.catalogController = undefined
    }
  }

  async downloadRom(
    game: LibraryGame,
    onProgress: (progress: RommDownloadProgress) => void
  ): Promise<{ filePath: string; fileSizeBytes: number; romId: number }> {
    if (!this.isEnabled()) {
      throw new RommClientError('disabled', 'RomM integration is disabled')
    }
    const retro = game.provider === 'retro' ? game.retro : undefined
    const romm = retro?.romm
    if (!retro || !romm || !romm.remoteOnly) {
      throw new RommClientError('download-failed', 'Game is not a downloadable RomM entry')
    }
    const server = this.getValidatedServerUrl()
    if (!server) {
      throw new RommClientError('invalid-url', 'RomM server URL is not configured or invalid')
    }
    if (romm.serverIdentity !== this.getServerIdentity() || !romm.serverIdentity) {
      throw new RommClientError('download-failed', 'RomM catalog must be refreshed')
    }
    const credentials = rommCredentials.getCredentials()
    if (!credentials) {
      throw new RommClientError('missing-credentials', 'RomM credentials are not configured')
    }
    if (this.activeDownloads.has(game.id)) {
      throw new RommClientError('download-failed', 'A download for this ROM is already in progress')
    }

    const controller = new AbortController()
    this.activeDownloads.set(game.id, controller)
    try {
      const systemDir = await retroSetupService.ensureSystemDirectory(retro.systemId)
      if (controller.signal.aborted) throw new RommClientError('cancelled', 'RomM download cancelled')
      const result = await client.downloadRomToDirectory(
        { serverUrl: server.url, credentials },
        {
          id: romm.romId,
          fsName: romm.fileName,
          fsNameNoExt: romm.fileName.includes('.')
            ? romm.fileName.slice(0, romm.fileName.lastIndexOf('.'))
            : romm.fileName,
          fsSizeBytes: romm.fileSizeBytes,
          multiFile: romm.multiFile
        },
        systemDir.directoryPath,
        {
          signal: controller.signal,
          onProgress: (update) => {
            onProgress({
              gameId: game.id,
              romId: romm.romId,
              systemId: retro.systemId,
              fileName: update.fileName,
              phase: update.phase,
              receivedBytes: update.receivedBytes,
              totalBytes: update.totalBytes
            })
          }
        }
      )
      void diagnosticLog.write(
        'info',
        `[romm] Downloaded ROM ${romm.romId} (${retro.systemId}) -> ${result.fileName} (${result.fileSizeBytes} bytes)`
      )
      return {
        filePath: result.filePath,
        fileSizeBytes: result.fileSizeBytes,
        romId: romm.romId
      }
    } catch (error) {
      const code: RommErrorCode = error instanceof RommClientError ? error.code : 'download-failed'
      const message = sanitizeErrorForLog(error)
      onProgress({
        gameId: game.id,
        romId: romm.romId,
        systemId: retro.systemId,
        fileName: romm.fileName,
        phase: code === 'cancelled' ? 'cancelled' : 'failed',
        receivedBytes: 0,
        totalBytes: romm.fileSizeBytes > 0 ? romm.fileSizeBytes : undefined,
        error: message,
        errorCode: code
      })
      void diagnosticLog.write(
        'warn',
        `[romm] Download failed for ROM ${romm.romId} (code=${code}): ${message}`
      )
      throw error
    } finally {
      this.activeDownloads.delete(game.id)
    }
  }

  cancelDownload(gameId: string): boolean {
    const controller = this.activeDownloads.get(gameId)
    if (!controller) return false
    controller.abort()
    return true
  }
}

export const rommService = new RommService()
