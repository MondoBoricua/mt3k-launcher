import { existsSync } from 'node:fs'
import { app, screen } from 'electron'
import Store from 'electron-store'
import { join } from 'node:path'
import type { LibraryGame } from '@shared/ipc'
import { diagnosticLog } from './diagnosticLogStartup'
import { settingsStore } from './settingsStore'
import { captureDisplay, listDisplayModes, applyDisplay, listVideoAdapters } from './displayModeService'
import {
  detectExternalPowerConflict,
  getEffectivePowerOverlay,
  probePowerOverlaySupport,
  setActivePowerOverlay
} from './powerOverlayService'
import {
  detectRtssInstallation,
  prepareRtssBackupAndPatch,
  reloadRtssProfilesAsync,
  reloadRtssProfilesSync,
  resolveRtssExecutableForGame,
  restoreRtssProfileFile,
  removeRtssBackup,
  type RtssReloadResult
} from './rtssProfileService'
import { RtssReloadJournal, type RtssReloadDebt } from './rtssReloadJournal'
import { clearRestoreJournal, readRestoreJournal, writeRestoreJournal } from './launchProfileJournal'
import {
  LaunchProfileTransaction,
  type PerformanceApplyPlan,
  type RestoreScope
} from './launchProfileTransaction'
import {
  POWER_OVERLAY_GUIDS,
  decideDiscardPendingRestore,
  decideLaunchWithPendingJournal,
  detectDisplayMode,
  detectPerformanceContext,
  hasAnyPerformanceProfile,
  isNoopPerformanceProfile,
  isPerformanceContext,
  isPerformanceProfile,
  isProfile,
  selectPerformanceProfile,
  selectProfile,
  shouldRecoverDisplayJournalOnStartup,
  shouldRetryPendingDisplayRestore,
  validateProfile,
  type DisplayMode,
  type DisplayModeList,
  type LaunchProfileDiscardResult,
  type LaunchProfileEntry,
  type LaunchProfileEvent,
  type PerformanceContext,
  type PerformanceGameView,
  type PerformanceProfileEntry,
  type PerformanceSystemStatus
} from '@shared/launchProfilePolicy'

let profiles: Store<Record<string, LaunchProfileEntry>> | undefined
let performanceProfiles: Store<Record<string, PerformanceProfileEntry>> | undefined
let transaction: LaunchProfileTransaction | undefined
let notify: (event: LaunchProfileEvent) => void = () => undefined
let recovered = false
let restoreBlocked = false
let displayListenersBound = false
let lastError: LaunchProfileEvent | null = null
let restoreSyncMode = false

const enabled = (): boolean => settingsStore.get('launchProfilesEnabled') === true
const performanceEnabled = (): boolean =>
  process.platform === 'win32' && settingsStore.get('performanceProfilesEnabled') === true

function logDiag(level: 'info' | 'warn', message: string): void {
  const formatted = `[perf-profiles] ${message}`
  if (level === 'warn') console.warn(formatted)
  else console.info(formatted)
  void diagnosticLog.write(level, formatted)
}

function emit(event: LaunchProfileEvent): void {
  if (event.kind === 'error' || event.kind === 'perf-warning') lastError = event
  notify(event)
}

function store(): Store<Record<string, LaunchProfileEntry>> {
  return (profiles ??= new Store<Record<string, LaunchProfileEntry>>({
    name: 'launch-profiles',
    accessPropertiesByDotNotation: false
  }))
}

function perfStore(): Store<Record<string, PerformanceProfileEntry>> {
  return (performanceProfiles ??= new Store<Record<string, PerformanceProfileEntry>>({
    name: 'performance-profiles',
    accessPropertiesByDotNotation: false
  }))
}

function journalFile(): string {
  return join(app.getPath('userData'), 'launch-profile-restore.json')
}

function backupDir(): string {
  return join(app.getPath('userData'), 'launch-profile-backups')
}

function pendingRtssReloadFile(): string {
  return join(app.getPath('userData'), 'launch-profile-rtss-reload.json')
}

function reloadJournal(): RtssReloadJournal {
  return new RtssReloadJournal(pendingRtssReloadFile())
}

function handleRestoreRtssReloadResult(debt: RtssReloadDebt, result: RtssReloadResult): void {
  logDiag('info', `RTSS UpdateProfiles (restore): ${result}`)
  if (result === 'ok') {
    try {
      reloadJournal().complete(debt)
      return
    } catch (error) {
      logDiag('warn', `Could not clear RTSS reload marker: ${String(error)}`)
    }
  }
  logDiag('warn', `RTSS reload remains pending (${result}); will retry on next startup`)
  emit({ kind: 'perf-warning', reason: 'rtss-reload-failed' })
}

function reloadDebt(debt: RtssReloadDebt, sync: boolean): void {
  if (sync) {
    handleRestoreRtssReloadResult(debt, reloadRtssProfilesSync(debt.rtssDir))
  } else {
    void reloadRtssProfilesAsync(debt.rtssDir).then(
      (result) => handleRestoreRtssReloadResult(debt, result),
      () => handleRestoreRtssReloadResult(debt, 'failed')
    )
  }
}

function retryPendingRtssReload(sync = false): void {
  if (process.platform !== 'win32') return
  try {
    for (const debt of reloadJournal().read()) reloadDebt(debt, sync)
  } catch (error) {
    // Preserve unreadable markers for diagnosis rather than silently discarding debt.
    logDiag('warn', `Could not retry pending RTSS reload: ${String(error)}`)
    emit({ kind: 'perf-warning', reason: 'rtss-reload-failed' })
  }
}

function controller(): LaunchProfileTransaction {
  const file = journalFile()
  return (transaction ??= new LaunchProfileTransaction({
    read: () => readRestoreJournal(file),
    write: (journal) => writeRestoreJournal(file, journal),
    clear: () => clearRestoreJournal(file),
    apply: applyDisplay,
    applyPowerOverlay: (guid) => {
      setActivePowerOverlay(guid)
      logDiag('info', `Restored Windows power overlay to ${guid}`)
    },
    restoreRtss: (entry) => {
      // Persist the obligation before touching the cfg. If recording fails, keep
      // the existing restore journal/backup so recovery can safely retry.
      const debt = reloadJournal().record(entry.rtssDir)
      restoreRtssProfileFile(entry, true)
      logDiag('info', `Restored RTSS profile for ${entry.exeName} (existed=${entry.existed})`)
      reloadDebt(debt, restoreSyncMode)
    },
    cleanupRtssBackup: removeRtssBackup,
    onLog: (level, message) => {
      void diagnosticLog.write(level, `[launch-profiles] ${message}`)
    },
    emit,
    now: Date.now,
    schedule: (callback) => {
      const timer = setTimeout(callback, 15_000)
      return () => clearTimeout(timer)
    }
  }))
}

function journalPendingOnDisk(): boolean {
  return existsSync(journalFile())
}

function assertEnabled(): void {
  if (!enabled()) throw new Error('Launch profiles disabled')
}

function assertPerformanceEnabled(): void {
  if (!performanceEnabled()) throw new Error('Performance profiles disabled')
}

function readStoredPerformanceEntry(gameId: string): PerformanceProfileEntry {
  const value: unknown = perfStore().get(gameId, {})
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid stored performance profiles')
  }
  const entry = value as PerformanceProfileEntry
  for (const [key, profile] of Object.entries(entry)) {
    if (!isPerformanceContext(key) || (profile !== undefined && !isPerformanceProfile(profile))) {
      throw new Error('Invalid stored performance profile')
    }
  }
  return { ...entry }
}

/**
 * Lee el journal y trata de devolver el escritorio y cualquier cambio de rendimiento.
 * Un journal de una sesión que sigue en curso no se toca aquí:
 * eso espera al idle o al error. Si la restauración falla porque
 * el monitor no está, `restoreBlocked` queda prendido pa' reintentar.
 */
function recoverJournal(): boolean {
  if (process.platform !== 'win32') return false
  if (transaction?.confirmationPending()) return false
  retryPendingRtssReload()
  const pending = journalPendingOnDisk() || transaction?.hasJournal() === true
  if (!shouldRecoverDisplayJournalOnStartup(pending)) {
    recovered = true
    restoreBlocked = false
    return true
  }
  const ok = controller().recover()
  const stillPending = controller().hasJournal() || journalPendingOnDisk()
  recovered = ok && !stillPending
  restoreBlocked = !ok && stillPending
  return ok
}

function retryPendingRestore(eventName: 'display-added' | 'display-metrics-changed'): void {
  if (!restoreBlocked) return
  if (
    !shouldRetryPendingDisplayRestore({
      eventName,
      confirmationPending: transaction?.confirmationPending() === true,
      journalPending: transaction?.hasJournal() === true || journalPendingOnDisk()
    })
  ) {
    return
  }
  try {
    recoverJournal()
  } catch (error) {
    console.warn('[launch-profiles] No se pudo reintentar la restauración:', error)
  }
}

function onDisplayAdded(): void {
  retryPendingRestore('display-added')
}

function onDisplayMetricsChanged(): void {
  retryPendingRestore('display-metrics-changed')
}

function bindDisplayRetry(): void {
  if (displayListenersBound || process.platform !== 'win32') return
  displayListenersBound = true
  // Cuando el monitor vuelve, se intenta el journal otra vez. Sin journal, no hace nada.
  screen.on('display-added', onDisplayAdded)
  screen.on('display-metrics-changed', onDisplayMetricsChanged)
}

async function applyPerformanceForLaunch(game: LibraryGame): Promise<void> {
  if (!performanceEnabled() || process.platform !== 'win32') return
  try {
    // Check per-game configuration first so games without a profile pay zero spawns on launch.
    const entry = readStoredPerformanceEntry(game.id)
    if (!hasAnyPerformanceProfile(entry)) return

    if (!recovered || restoreBlocked) recoverJournal()
    // Use cached GPU enumeration (8s TTL) to keep launch latency low.
    const adapters = await listVideoAdapters(false)
    const detection = detectPerformanceContext({
      displays: screen.getAllDisplays(),
      adapters
    })
    const profile = selectPerformanceProfile(entry, detection.context)
    if (!profile) return

    logDiag(
      'info',
      `Applying performance profile for ${game.id} in context=${detection.context} (power=${profile.powerMode}, fps=${profile.fpsLimit ?? 'off'}, egpu=${detection.egpuReason})`
    )

    const [conflict, rtss] = await Promise.all([
      profile.powerMode !== 'unchanged' ? detectExternalPowerConflict() : Promise.resolve(null),
      profile.fpsLimit !== null ? detectRtssInstallation(false) : Promise.resolve(null)
    ])

    if (!performanceEnabled()) return
    const plan: PerformanceApplyPlan = {}
    let targetPowerGuid: string | null = null
    let appliedRtssDir: string | null = null

    if (profile.powerMode !== 'unchanged' && conflict) {
      if (conflict.detected) {
        const managerList = conflict.managers.join(', ')
        logDiag(
          'warn',
          `Skipping Windows power mode (${profile.powerMode}) because external power manager is active: ${managerList} (scheme=${conflict.activeSchemeName ?? conflict.activeSchemeGuid ?? 'unknown'})`
        )
        emit({ kind: 'perf-warning', reason: 'power-conflict', manager: managerList })
      } else {
        try {
          const previousGuid = getEffectivePowerOverlay()
          const desiredGuid = POWER_OVERLAY_GUIDS[profile.powerMode]
          if (previousGuid !== desiredGuid) {
            targetPowerGuid = desiredGuid
            plan.powerOverlay = {
              previousGuid,
              appliedGuid: desiredGuid,
              apply: () => setActivePowerOverlay(desiredGuid)
            }
          } else {
            logDiag('info', `Power overlay already at ${profile.powerMode} (${desiredGuid}); skipping mutation`)
          }
        } catch (error) {
          logDiag(
            'warn',
            `Could not read Windows power overlay before launch: ${error instanceof Error ? error.message : String(error)}`
          )
          emit({ kind: 'perf-warning', reason: 'power-apply-failed' })
        }
      }
    }

    if (profile.fpsLimit !== null && rtss) {
      if (!rtss.installed || !rtss.installDir) {
        logDiag('warn', `RTSS not installed; skipping ${profile.fpsLimit} FPS limit for ${game.id}`)
        emit({ kind: 'perf-warning', reason: 'rtss-missing' })
      } else {
        const exeName = await resolveRtssExecutableForGame(game)
        if (!performanceEnabled()) return
        if (!exeName) {
          logDiag('warn', `Could not resolve executable name for ${game.id}; skipping RTSS FPS limit`)
          emit({ kind: 'perf-warning', reason: 'rtss-no-exe' })
        } else if (!controller().canPrepareRtss()) {
          logDiag('warn', `Skipping RTSS profile for ${exeName}: previous restore or confirmation pending`)
          emit({ kind: 'perf-warning', reason: 'rtss-apply-failed' })
        } else {
          try {
            const prepared = prepareRtssBackupAndPatch({
              rtssDir: rtss.installDir,
              exeName,
              limit: profile.fpsLimit,
              backupDir: backupDir()
            })
            appliedRtssDir = rtss.installDir
            plan.rtss = prepared
          } catch (error) {
            logDiag(
              'warn',
              `Could not prepare RTSS profile backup/patch for ${exeName}: ${error instanceof Error ? error.message : String(error)}`
            )
            emit({ kind: 'perf-warning', reason: 'rtss-apply-failed' })
          }
        }
      }
    }

    if (!performanceEnabled() || (!plan.powerOverlay && !plan.rtss)) return

    const result = controller().applyPerformance(plan)

    if (result.appliedPower && targetPowerGuid) {
      try {
        const effective = getEffectivePowerOverlay()
        if (effective !== targetPowerGuid) {
          logDiag(
            'warn',
            `PowerSetActiveOverlayScheme succeeded, but effective overlay is ${effective} instead of ${targetPowerGuid} (non-Balanced base plan or OEM override such as Armoury Crate)`
          )
          emit({ kind: 'perf-warning', reason: 'power-no-effect' })
        } else {
          logDiag('info', `Windows power overlay active: ${effective}`)
        }
      } catch (error) {
        logDiag(
          'warn',
          `Could not verify power overlay after apply: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }

    if (result.appliedRtss && appliedRtssDir) {
      const exeName = plan.rtss?.entry.exeName ?? 'unknown'
      const appliedLimit = plan.rtss?.entry.appliedLimit ?? 0
      // The .cfg file is already flushed on disk; reload RTSS asynchronously so launch is not delayed.
      void reloadRtssProfilesAsync(appliedRtssDir).then((reloadResult) => {
        logDiag(
          'info',
          `RTSS profile written for ${exeName} (Limit=${appliedLimit}); UpdateProfiles=${reloadResult}`
        )
        if (reloadResult !== 'ok') {
          logDiag('warn', `RTSS UpdateProfiles failed after applying ${exeName} limit`)
          emit({ kind: 'perf-warning', reason: 'rtss-reload-failed' })
        }
      })
    }
  } catch (error) {
    // Performance profile errors must NEVER block launching a game.
    logDiag(
      'warn',
      `Unexpected error applying performance profile for ${game.id}: ${error instanceof Error ? error.message : String(error)}`
    )
    emit({ kind: 'perf-warning', reason: 'power-apply-failed' })
  }
}

export const launchProfileService = {
  initialize(send: typeof notify): void {
    notify = send
    bindDisplayRetry()
    this.preferencesChanged()
  },
  dispose(): void {
    if (transaction?.hasJournal()) {
      this.restore({ sync: true })
    }
    // A previous async reload may still be outstanding even without a restore journal.
    retryPendingRtssReload(true)
    if (!displayListenersBound) return
    screen.removeListener('display-added', onDisplayAdded)
    screen.removeListener('display-metrics-changed', onDisplayMetricsChanged)
    displayListenersBound = false
  },
  preferencesChanged(): void {
    // Apagar el toggle cancela una confirmación en curso y devuelve lo que corresponda.
    if (!enabled() && transaction?.hasDisplayJournal()) this.restore({ scope: 'display' })
    if (!performanceEnabled() && transaction?.hasPerformanceJournal()) this.restore({ scope: 'performance' })
    // Al arrancar, o si el intento anterior quedó bloqueado, se lee el journal
    // aunque los toggles estén apagados.
    if (!recovered || restoreBlocked) recoverJournal()
  },
  takeError(): LaunchProfileEvent | null {
    const error = lastError
    lastError = null
    return error
  },
  hasPendingRestore(): boolean {
    if (transaction?.confirmationPending()) return false
    return transaction?.hasJournal() === true || journalPendingOnDisk()
  },
  discardPendingRestore(): LaunchProfileDiscardResult {
    const tx = controller()
    const decision = decideDiscardPendingRestore({
      confirmed: true,
      confirmationPending: tx.confirmationPending(),
      journalPending: tx.hasJournal() || journalPendingOnDisk()
    })
    if (decision === 'busy') return 'busy'
    if (decision === 'keep') return 'absent'
    if (!tx.forget()) return 'busy'
    recovered = true
    restoreBlocked = false
    return 'forgotten'
  },
  listModes(): DisplayModeList {
    assertEnabled()
    return {
      mode: detectDisplayMode(screen.getAllDisplays()),
      modes: process.platform === 'win32' ? listDisplayModes() : [],
      hdrAvailable: false,
      supported: process.platform === 'win32'
    }
  },
  async getPerformanceStatus(forceRefresh = false): Promise<PerformanceSystemStatus> {
    if (process.platform !== 'win32') {
      return {
        supported: false,
        detection: {
          context: 'handheld',
          displayMode: 'handheld',
          egpuDetected: false,
          egpuReason: 'none',
          adapters: []
        },
        rtssInstalled: false,
        rtssPath: null,
        rtssReloadSupported: false,
        powerOverlaySupported: false,
        currentPowerOverlay: 'unknown',
        powerConflict: {
          detected: false,
          managers: [],
          activeSchemeGuid: null,
          activeSchemeName: null,
          nonBalancedPlan: false
        }
      }
    }
    const [adapters, rtss, powerConflict] = await Promise.all([
      listVideoAdapters(forceRefresh),
      detectRtssInstallation(forceRefresh),
      detectExternalPowerConflict()
    ])
    const detection = detectPerformanceContext({
      displays: screen.getAllDisplays(),
      adapters
    })
    const power = probePowerOverlaySupport()
    return {
      supported: true,
      detection,
      rtssInstalled: rtss.installed,
      rtssPath: rtss.installDir,
      rtssReloadSupported: Boolean(rtss.hooksDllPath),
      powerOverlaySupported: power.supported && !powerConflict.nonBalancedPlan,
      currentPowerOverlay: power.current,
      powerConflict
    }
  },
  async getPerformance(game: LibraryGame, forceRefresh = false): Promise<PerformanceGameView> {
    assertPerformanceEnabled()
    const [status, exeName] = await Promise.all([
      this.getPerformanceStatus(forceRefresh),
      resolveRtssExecutableForGame(game)
    ])
    return {
      entry: readStoredPerformanceEntry(game.id),
      status,
      exeName
    }
  },
  savePerformance(gameId: string, context: unknown, profile: unknown): PerformanceProfileEntry {
    assertPerformanceEnabled()
    if (!isPerformanceContext(context)) throw new Error('Invalid performance context')
    const entry = readStoredPerformanceEntry(gameId)
    if (profile === null) {
      const next = Object.fromEntries(
        Object.entries(entry).filter(([key]) => key !== context)
      ) as PerformanceProfileEntry
      perfStore().set(gameId, next)
      return next
    }
    if (!isPerformanceProfile(profile)) throw new Error('Invalid performance profile')
    if (isNoopPerformanceProfile(profile)) {
      const next = Object.fromEntries(
        Object.entries(entry).filter(([key]) => key !== context)
      ) as PerformanceProfileEntry
      perfStore().set(gameId, next)
      return next
    }
    const next: PerformanceProfileEntry = {
      ...entry,
      [context as PerformanceContext]: {
        powerMode: profile.powerMode,
        fpsLimit: profile.fpsLimit
      }
    }
    perfStore().set(gameId, next)
    return next
  },
  get(gameId: string): LaunchProfileEntry {
    assertEnabled()
    const value: unknown = store().get(gameId, {})
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid stored launch profiles')
    const entry = value as LaunchProfileEntry
    if (
      Object.keys(entry).some((key) => key !== 'handheld' && key !== 'docked') ||
      (entry.handheld !== undefined && !isProfile(entry.handheld)) ||
      (entry.docked !== undefined && !isProfile(entry.docked))
    ) {
      throw new Error('Invalid stored launch profile')
    }
    return { ...entry }
  },
  save(gameId: string, mode: unknown, profile: unknown): LaunchProfileEntry {
    assertEnabled()
    if (mode !== 'handheld' && mode !== 'docked') throw new Error('Invalid display mode')
    const entry = this.get(gameId)
    if (profile === null) {
      const next = Object.fromEntries(Object.entries(entry).filter(([key]) => key !== mode))
      store().set(gameId, next)
      return next
    }
    const available = this.listModes()
    if (mode !== available.mode || !validateProfile(profile, available.modes)) {
      throw new Error('Unsupported display profile')
    }
    const next = { ...entry, [mode]: { ...profile } }
    store().set(gameId, next)
    return next
  },
  async beforeLaunch(game: LibraryGame): Promise<boolean> {
    if (process.platform !== 'win32') return true
    if (enabled()) {
      try {
        const tx = controller()
        if (tx.confirmationPending()) return false
        // Si el monitor faltaba, se reintenta. Un journal de la sesión viva no se revierte aquí.
        if (!recovered || restoreBlocked) recoverJournal()
        const mode: DisplayMode = detectDisplayMode(screen.getAllDisplays())
        const profile = selectProfile(this.get(game.id), mode)
        const stuckJournal = tx.hasDisplayJournal() && restoreBlocked
        const decision = decideLaunchWithPendingJournal({
          journalPending: stuckJournal,
          hasProfileForMode: profile !== undefined
        })
        if (decision === 'refuse-pending-journal') {
          emit({ kind: 'error', reason: 'pending-journal' })
          return false
        }
        if (decision === 'apply-profile' && profile) {
          const previous = captureDisplay()
          if (!validateProfile(profile, listDisplayModes(previous))) {
            throw new Error('Stored profile no longer supported')
          }
          const started = await tx.begin(previous, { ...previous, profile: { ...profile } })
          if (!started) {
            if (tx.hasJournal()) emit({ kind: 'error', reason: 'pending-journal' })
            return false
          }
        }
      } catch (error) {
        console.warn('[launch-profiles] Launch profile failed:', error)
        emit({ kind: 'error' })
        return false
      }
    }

    await applyPerformanceForLaunch(game)
    return true
  },
  confirm(token: unknown): boolean {
    return enabled() && (transaction?.confirm(token) ?? false)
  },
  restore(options?: { sync?: boolean; scope?: RestoreScope }): void {
    if (!transaction) return
    const prevSync = restoreSyncMode
    restoreSyncMode = options?.sync === true
    try {
      const ok = transaction.restore(options?.scope ?? 'all')
      const stillPending = transaction.hasJournal()
      recovered = ok && !stillPending
      restoreBlocked = !ok && stillPending
    } finally {
      restoreSyncMode = prevSync
    }
  }
}
