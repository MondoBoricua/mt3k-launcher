import { existsSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import type {
  LibraryProviderIssue,
  LibraryProviderState,
  LibrarySnapshot
} from '@shared/ipc'
import { artworkService } from '../imageCache'
import { gameRepository } from '../library/gameRepository'
import type { LibraryProviderAdapter } from '../library/libraryProvider'
import { settingsStore } from '../settingsStore'
import { syncCoordinator } from '../sync/syncCoordinator'
import {
  amazonInstallInfoDatabasePath,
  readAmazonInstallInfoRows
} from './amazonInstallInfoDatabase'
import {
  AMAZON_LOG,
  amazonLibraryScanAllowed,
  normalizeAmazonGames,
  type AmazonLibraryGame
} from './amazonGamesPolicy'

interface AmazonLibraryStatusExtras {
  state: LibraryProviderState
  connection: 'connected' | 'not-connected' | 'automatic'
  issue?: LibraryProviderIssue
  lastCheckedAt?: number
}

const METHODS_WHEN_SCANNED = ['launcher-cache'] as const

/** Adaptador de solo lectura para la base local de la app de Amazon Games. */
export class AmazonLibraryService
  extends EventEmitter
  implements LibraryProviderAdapter<void>
{
  readonly provider = 'amazon' as const
  private refreshInFlight: Promise<LibrarySnapshot> | null = null
  private installedRefreshInFlight: Promise<LibrarySnapshot> | null = null
  private statusExtras: AmazonLibraryStatusExtras = {
    state: 'idle',
    connection: 'not-connected'
  }

  private get featureEnabled(): boolean {
    return amazonLibraryScanAllowed({
      enabled: settingsStore.store.amazonLibraryEnabled,
      platform: process.platform
    })
  }

  getProviderStatus() {
    return {
      provider: this.provider,
      ...gameRepository.getProviderCounts('amazon'),
      ...this.statusExtras,
      methods: this.featureEnabled && this.statusExtras.state !== 'idle'
        ? [...METHODS_WHEN_SCANNED]
        : [],
      installableCount: 0
    }
  }

  refresh(): Promise<LibrarySnapshot> {
    if (this.refreshInFlight) return this.refreshInFlight
    const refresh = this.doRefresh().finally(() => {
      if (this.refreshInFlight === refresh) this.refreshInFlight = null
    })
    this.refreshInFlight = refresh
    return refresh
  }

  /** Reconcilia solo las filas instaladas de la base de la app. */
  refreshInstalledGames(): Promise<LibrarySnapshot> {
    if (this.installedRefreshInFlight) return this.installedRefreshInFlight
    const refresh = this.doRefreshInstalledGames().finally(() => {
      if (this.installedRefreshInFlight === refresh) this.installedRefreshInFlight = null
    })
    this.installedRefreshInFlight = refresh
    return refresh
  }

  /** Estado visto por el usuario cuando la función está apagada. */
  reportDisabled(): LibrarySnapshot {
    this.setStatus({ state: 'idle', connection: 'not-connected' })
    this.emitSnapshot()
    return gameRepository.getSnapshot()
  }

  private async scanInstalledGames(): Promise<AmazonLibraryGame[]> {
    const localAppData = process.env.LOCALAPPDATA
    if (!localAppData) throw new Error('LOCALAPPDATA is unavailable')
    const databasePath = amazonInstallInfoDatabasePath(localAppData)
    // La app sin instalar no es un error: la base simplemente no existe y el
    // proveedor se queda en cero juegos (mismo resultado que GOG/EA sin juegos).
    if (!existsSync(databasePath)) return []
    const rows = readAmazonInstallInfoRows(databasePath)
    const discovery = normalizeAmazonGames(rows, (installDir) => existsSync(installDir))
    return [...discovery.games.values()]
  }

  private async doRefreshInstalledGames(): Promise<LibrarySnapshot> {
    const activeRefresh = this.refreshInFlight
    if (activeRefresh) await activeRefresh.catch(() => undefined)
    if (!this.featureEnabled) return gameRepository.getSnapshot()
    syncCoordinator.begin('library', 1, 0, 'amazon-installed', 'amazon')
    try {
      const games = await this.scanInstalledGames()
      const changedInstalled = games.filter((game) => {
        const existing = gameRepository.getGame(`amazon:${game.providerGameId}`)
        return (
          !existing?.installed ||
          existing.installDir !== game.installDir ||
          existing.name !== game.name
        )
      })
      if (changedInstalled.length > 0) {
        gameRepository.applyInstalledProviderPatch(
          'amazon',
          changedInstalled.map((game) => ({
            providerGameId: game.providerGameId,
            name: game.name,
            installDir: game.installDir,
            metadata: game.metadata
          }))
        )
        const updated = changedInstalled
          .map((game) => gameRepository.getGame(`amazon:${game.providerGameId}`))
          .filter((game): game is NonNullable<typeof game> => Boolean(game))
        if (updated.length > 0) artworkService.syncProvider(updated, 'amazon')
        this.emitSnapshot()
      }
      syncCoordinator.complete('library', 'amazon-installed', 'amazon')
    } catch (error) {
      console.warn(`${AMAZON_LOG} installed-games reconciliation failed`, error)
      syncCoordinator.fail('library', 'amazon-installed', 'amazon')
    }
    return gameRepository.getSnapshot()
  }

  private async doRefresh(): Promise<LibrarySnapshot> {
    if (!this.featureEnabled) {
      this.setStatus({ state: 'idle', connection: 'not-connected' })
      this.emitSnapshot()
      return gameRepository.getSnapshot()
    }

    syncCoordinator.begin('library', 1, 0, 'amazon', 'amazon')
    this.setStatus({ state: 'scanning', connection: 'automatic' })
    try {
      const games = await this.scanInstalledGames()
      gameRepository.applyInstalledProviderDelta(
        'amazon',
        games.map((game) => ({
          providerGameId: game.providerGameId,
          name: game.name,
          installDir: game.installDir,
          metadata: game.metadata
        }))
      )
      artworkService.syncProvider(gameRepository.getGamesByProvider('amazon'), 'amazon')
      const counts = gameRepository.getProviderCounts('amazon')
      this.setStatus({
        state: 'ready',
        connection: 'automatic',
        issue: counts.gameCount === 0 ? 'no-games-found' : undefined,
        lastCheckedAt: Date.now()
      })
      syncCoordinator.complete('library', 'amazon', 'amazon')
    } catch (error) {
      console.warn(`${AMAZON_LOG} library scan failed`, error)
      this.setStatus({
        state: 'error',
        connection: 'automatic',
        issue: 'source-unavailable',
        lastCheckedAt: Date.now()
      })
      syncCoordinator.fail('library', 'amazon', 'amazon')
    }

    this.emitSnapshot()
    return gameRepository.getSnapshot()
  }

  private setStatus(next: AmazonLibraryStatusExtras): void {
    this.statusExtras = { ...next }
    this.emitSnapshot()
  }

  private emitSnapshot(): void {
    this.emit('updated', gameRepository.getSnapshot())
  }
}

export const amazonLibraryService = new AmazonLibraryService()
