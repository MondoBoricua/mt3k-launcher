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
  restoreRtssProfileFile
} from './rtssProfileService'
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
      restoreRtssProfileFile(entry)
      logDiag('info', `Restored RTSS profile for ${entry.exeName} (existed=${entry.existed})`)
      if (restoreSyncMode) {
        const reloaded = reloadRtssProfilesSync(entry.rtssDir)
        logDiag('info', `RTSS UpdateProfiles (sync restore): ${reloaded ? 'ok' : 'skipped-or-failed'}`)
      } else {
        void reloadRtssProfilesAsync(entry.rtssDir).then((reloaded) => {
          logDiag('info', `RTSS UpdateProfiles (restore): ${reloaded ? 'ok' : 'skipped-or-failed'}`)
        })
      }
    },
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
    if (!recovered || restoreBlocked) recoverJournal()
    const adapters = await listVideoAdapters(true)
    const detection = detectPerformanceContext({
      displays: screen.getAllDisplays(),
      adapters
    })
    const entry = readStoredPerformanceEntry(game.id)
    const profile = selectPerformanceProfile(entry, detection.context)
    if (!profile) return

    logDiag(
      'info',
      `Applying performance profile for ${game.id} in context=${detection.context} (power=${profile.powerMode}, fps=${profile.fpsLimit ?? 'off'}, egpu=${detection.egpuReason})`
    )

    const plan: PerformanceApplyPlan = {}
    let targetPowerGuid: string | null = null
    let appliedRtssDir: string | null = null

    if (profile.powerMode !== 'unchanged') {
      const conflict = await detectExternalPowerConflict()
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

    if (profile.fpsLimit !== null) {
      const rtss = await detectRtssInstallation()
      if (!rtss.installed || !rtss.installDir) {
        logDiag('warn', `RTSS not installed; skipping ${profile.fpsLimit} FPS limit for ${game.id}`)
        emit({ kind: 'perf-warning', reason: 'rtss-missing' })
      } else {
        const exeName = await resolveRtssExecutableForGame(game)
        if (!exeName) {
          logDiag('warn', `Could not resolve executable name for ${game.id}; skipping RTSS FPS limit`)
          emit({ kind: 'perf-warning', reason: 'rtss-no-exe' })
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

    if (!plan.powerOverlay && !plan.rtss) return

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
      const reloaded = await reloadRtssProfilesAsync(appliedRtssDir)
      logDiag(
        'info',
        `RTSS profile written for ${plan.rtss?.entry.exeName} (Limit=${plan.rtss?.entry.appliedLimit}); UpdateProfiles=${reloaded ? 'ok' : 'skipped-or-failed'}`
      )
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
      detectRtssInstallation(),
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
