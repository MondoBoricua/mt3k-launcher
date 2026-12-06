import { randomUUID } from 'node:crypto'
import {
  restorePlan,
  type DisplaySnapshot,
  type LaunchProfileEvent,
  type PerformanceRestoreJournal,
  type RestoreJournal,
  type RtssRestoreEntry
} from '../shared/launchProfilePolicy'

export type RestoreScope = 'all' | 'display' | 'performance'

export interface PerformanceApplyPlan {
  powerOverlay?: {
    previousGuid: string
    appliedGuid: string
    apply: () => void
  }
  rtss?: {
    entry: RtssRestoreEntry
    apply: () => void
  }
}

export interface PerformanceApplyResult {
  appliedPower: boolean
  appliedRtss: boolean
}

export interface DisplayTransactionDependencies {
  read: () => RestoreJournal | null
  write: (journal: RestoreJournal) => void
  clear: () => void
  apply: (snapshot: DisplaySnapshot) => void
  applyPowerOverlay?: (guid: string) => void
  restoreRtss?: (entry: RtssRestoreEntry) => void
  cleanupRtssBackup?: (entry: RtssRestoreEntry) => void
  onLog?: (level: 'info' | 'warn', message: string) => void
  emit: (event: LaunchProfileEvent) => void
  schedule: (callback: () => void) => () => void
  now: () => number
}

function buildJournal(
  display: { previous: DisplaySnapshot; applied: DisplaySnapshot } | null,
  performance: PerformanceRestoreJournal | null
): RestoreJournal | null {
  const perf =
    performance && (performance.powerOverlay || performance.rtss)
      ? {
          ...(performance.powerOverlay ? { powerOverlay: { ...performance.powerOverlay } } : {}),
          ...(performance.rtss ? { rtss: { ...performance.rtss } } : {})
        }
      : undefined
  if (!display && !perf) return null
  return {
    version: 1,
    ...(display ? { previous: display.previous, applied: display.applied } : {}),
    ...(perf ? { performance: perf } : {})
  }
}

/** Single owner for the journal and rollback deadline. Failed restores retain the journal. */
export class LaunchProfileTransaction {
  private journal: RestoreJournal | null = null
  private pending: {
    token: string
    expiresAt: number
    resolve: (confirmed: boolean) => void
    cancel: () => void
  } | null = null
  private readonly deps: DisplayTransactionDependencies
  constructor(deps: DisplayTransactionDependencies) {
    this.deps = deps
  }

  private log(level: 'info' | 'warn', message: string, error?: unknown): void {
    const detail = error instanceof Error ? `${message}: ${error.message}` : error ? `${message}: ${String(error)}` : message
    if (level === 'warn') console.warn(`[launch-profiles] ${detail}`)
    else console.info(`[launch-profiles] ${detail}`)
    this.deps.onLog?.(level, detail)
  }

  recover(): boolean {
    try {
      this.journal = this.deps.read()
      return this.restore('all')
    } catch (error) {
      console.warn('[launch-profiles] Recovery failed:', error)
      this.deps.onLog?.('warn', `Recovery failed: ${error instanceof Error ? error.message : String(error)}`)
      this.deps.emit({ kind: 'error' })
      return false
    }
  }

  begin(previous: DisplaySnapshot, applied: DisplaySnapshot): Promise<boolean> {
    if (this.pending || this.journal) return Promise.resolve(false)
    if (!restorePlan(previous, applied)) return Promise.resolve(true)
    try {
      const journal: RestoreJournal = { version: 1, previous, applied }
      this.deps.write(journal) // Durable before the first display mutation.
      this.journal = journal
      this.deps.apply(applied)
    } catch (error) {
      console.warn('[launch-profiles] Apply failed:', error)
      this.restore('all')
      this.deps.emit({ kind: 'error' })
      return Promise.resolve(false)
    }
    return new Promise((resolve) => {
      const token = randomUUID()
      this.pending = {
        token,
        expiresAt: this.deps.now() + 15_000,
        resolve,
        cancel: this.deps.schedule(() => {
          if (this.restore('all')) this.deps.emit({ kind: 'restored' })
        })
      }
      this.deps.emit({ kind: 'confirm', token, profile: { ...applied.profile } })
    })
  }

  /**
   * Apply Windows power overlay and/or RTSS framerate limit inside the same durable journal.
   * Failures are logged and emitted as warnings without throwing so the game still launches.
   * If a previous performance journal entry is still retained, its true original `previousGuid`
   * is preserved (never overwritten by an intermediate value), and a retained RTSS entry is not
   * clobbered by another launch.
   */
  applyPerformance(plan: PerformanceApplyPlan): PerformanceApplyResult {
    if (!plan.powerOverlay && !plan.rtss) return { appliedPower: false, appliedRtss: false }
    if (this.pending) {
      this.log('warn', 'Skipping performance profile while display confirmation is pending')
      if (plan.powerOverlay) this.deps.emit({ kind: 'perf-warning', reason: 'power-apply-failed' })
      if (plan.rtss) this.deps.emit({ kind: 'perf-warning', reason: 'rtss-apply-failed' })
      return { appliedPower: false, appliedRtss: false }
    }

    const existingDisplay =
      this.journal?.previous && this.journal?.applied
        ? { previous: this.journal.previous, applied: this.journal.applied }
        : null
    const existingPerf = this.journal?.performance

    // Refuse clobbering an un-restored RTSS journal entry so its backup/file is never orphaned.
    let effectiveRtssPlan = plan.rtss
    if (effectiveRtssPlan && existingPerf?.rtss) {
      this.log(
        'warn',
        `Skipping RTSS FPS limit for ${effectiveRtssPlan.entry.exeName}: previous RTSS restore for ${existingPerf.rtss.exeName} is still pending`
      )
      this.deps.emit({ kind: 'perf-warning', reason: 'rtss-apply-failed' })
      effectiveRtssPlan = undefined
    }

    if (!plan.powerOverlay && !effectiveRtssPlan) {
      return { appliedPower: false, appliedRtss: false }
    }

    // Always preserve the true original previousGuid if a prior power overlay entry was retained.
    const preservedPowerPreviousGuid =
      existingPerf?.powerOverlay?.previousGuid ?? plan.powerOverlay?.previousGuid

    const plannedPerf: PerformanceRestoreJournal = {
      ...(existingPerf?.powerOverlay ? { powerOverlay: existingPerf.powerOverlay } : {}),
      ...(existingPerf?.rtss ? { rtss: existingPerf.rtss } : {}),
      ...(plan.powerOverlay && preservedPowerPreviousGuid
        ? {
            powerOverlay: {
              previousGuid: preservedPowerPreviousGuid,
              appliedGuid: plan.powerOverlay.appliedGuid
            }
          }
        : {}),
      ...(effectiveRtssPlan ? { rtss: { ...effectiveRtssPlan.entry } } : {})
    }

    const candidateJournal = buildJournal(existingDisplay, plannedPerf)
    if (!candidateJournal) return { appliedPower: false, appliedRtss: false }

    try {
      this.deps.write(candidateJournal) // Durable before mutating power overlay or RTSS.
      this.journal = candidateJournal
    } catch (error) {
      this.log('warn', 'Performance journal write failed', error)
      if (plan.powerOverlay) this.deps.emit({ kind: 'perf-warning', reason: 'power-apply-failed' })
      if (effectiveRtssPlan) this.deps.emit({ kind: 'perf-warning', reason: 'rtss-apply-failed' })
      return { appliedPower: false, appliedRtss: false }
    }

    let appliedPower = false
    let appliedRtss = false
    const finalPerf: PerformanceRestoreJournal = {
      ...(existingPerf?.powerOverlay ? { powerOverlay: existingPerf.powerOverlay } : {}),
      ...(existingPerf?.rtss ? { rtss: existingPerf.rtss } : {})
    }

    if (plan.powerOverlay && preservedPowerPreviousGuid) {
      try {
        plan.powerOverlay.apply()
        appliedPower = true
        finalPerf.powerOverlay = {
          previousGuid: preservedPowerPreviousGuid,
          appliedGuid: plan.powerOverlay.appliedGuid
        }
      } catch (error) {
        this.log('warn', 'Power overlay apply failed', error)
        this.deps.emit({ kind: 'perf-warning', reason: 'power-apply-failed' })
      }
    }

    if (effectiveRtssPlan) {
      try {
        effectiveRtssPlan.apply()
        appliedRtss = true
        finalPerf.rtss = { ...effectiveRtssPlan.entry }
      } catch (error) {
        this.log('warn', 'RTSS profile apply failed', error)
        this.deps.emit({ kind: 'perf-warning', reason: 'rtss-apply-failed' })
      }
    }

    // Reconcile disk journal if any planned step failed before taking effect.
    const changedFromPlanned =
      Boolean(plan.powerOverlay) !== appliedPower || Boolean(effectiveRtssPlan) !== appliedRtss
    if (changedFromPlanned) {
      const reconciled = buildJournal(existingDisplay, finalPerf)
      try {
        if (reconciled) {
          this.deps.write(reconciled)
          this.journal = reconciled
        } else {
          this.deps.clear()
          this.journal = null
        }
      } catch (error) {
        this.log('warn', 'Could not reconcile performance journal after partial apply', error)
      }
    }

    return { appliedPower, appliedRtss }
  }

  confirm(token: unknown): boolean {
    if (typeof token !== 'string' || token !== this.pending?.token) return false
    if (this.deps.now() >= this.pending.expiresAt) {
      if (this.restore('all')) this.deps.emit({ kind: 'restored' })
      return false
    }
    const pending = this.pending
    this.pending = null
    pending.cancel()
    this.deps.emit({ kind: 'closed' })
    pending.resolve(true)
    return true
  }

  /** Hay un journal en memoria que todavía no se pudo devolver. */
  hasJournal(): boolean {
    return this.journal !== null
  }

  hasDisplayJournal(): boolean {
    return Boolean(this.journal?.previous && this.journal?.applied)
  }

  canPrepareRtss(): boolean {
    return !this.pending && !this.journal?.performance?.rtss
  }

  hasPerformanceJournal(): boolean {
    return Boolean(this.journal?.performance?.powerOverlay || this.journal?.performance?.rtss)
  }

  /** El usuario todavía está en el aviso de "¿ves esta pantalla?". */
  confirmationPending(): boolean {
    return this.pending !== null
  }

  /**
   * Borra el journal sin tocar la pantalla ni el sistema.
   * Si hay una confirmación en curso, no hace nada: ese aviso tiene su propio cancelar.
   */
  forget(): boolean {
    if (this.pending) return false
    this.journal = null
    this.deps.clear()
    return true
  }

  restore(scope: RestoreScope = 'all'): boolean {
    const cancelPending = scope === 'all' || scope === 'display'
    const pending = cancelPending ? this.pending : null
    if (cancelPending) {
      this.pending = null
      pending?.cancel()
    }

    if (!this.journal) {
      if (pending) {
        this.deps.emit({ kind: 'closed' })
        pending.resolve(false)
      }
      return true
    }

    let remainingDisplay =
      this.journal.previous && this.journal.applied
        ? { previous: this.journal.previous, applied: this.journal.applied }
        : null
    let remainingPower = this.journal.performance?.powerOverlay
    let remainingRtss = this.journal.performance?.rtss

    let requestedOk = true
    let mutatedState = false

    if ((scope === 'all' || scope === 'display') && remainingDisplay) {
      try {
        this.deps.apply(remainingDisplay.previous)
        remainingDisplay = null
        mutatedState = true
      } catch (error) {
        console.warn('[launch-profiles] Restore failed; retaining journal:', error)
        this.deps.onLog?.('warn', `Display restore failed: ${error instanceof Error ? error.message : String(error)}`)
        this.deps.emit({ kind: 'error' })
        requestedOk = false
      }
    }

    let restoredRtss: RtssRestoreEntry | undefined
    if (scope === 'all' || scope === 'performance') {
      if (remainingPower) {
        try {
          if (!this.deps.applyPowerOverlay) throw new Error('Power overlay restore unavailable')
          this.deps.applyPowerOverlay(remainingPower.previousGuid)
          remainingPower = undefined
          mutatedState = true
        } catch (error) {
          this.log('warn', 'Power overlay restore failed; retaining journal', error)
          this.deps.emit({ kind: 'perf-warning', reason: 'power-restore-failed' })
          requestedOk = false
        }
      }
      if (remainingRtss) {
        try {
          if (!this.deps.restoreRtss) throw new Error('RTSS restore unavailable')
          this.deps.restoreRtss(remainingRtss)
          restoredRtss = remainingRtss
          remainingRtss = undefined
          mutatedState = true
        } catch (error) {
          this.log('warn', 'RTSS profile restore failed; retaining journal', error)
          this.deps.emit({ kind: 'perf-warning', reason: 'rtss-restore-failed' })
          requestedOk = false
        }
      }
    }

    const nextJournal = buildJournal(
      remainingDisplay,
      remainingPower || remainingRtss
        ? {
            ...(remainingPower ? { powerOverlay: remainingPower } : {}),
            ...(remainingRtss ? { rtss: remainingRtss } : {})
          }
        : null
    )

    try {
      if (!nextJournal) {
        this.deps.clear()
        this.journal = null
      } else if (mutatedState) {
        this.deps.write(nextJournal)
        this.journal = nextJournal
      }
    } catch (error) {
      this.log('warn', 'Could not update restore journal on disk', error)
      requestedOk = false
    }

    if (restoredRtss && !this.journal?.performance?.rtss) {
      try {
        this.deps.cleanupRtssBackup?.(restoredRtss)
      } catch (error) {
        this.log('warn', 'Could not clean up restored RTSS backup', error)
      }
    }

    if (pending) {
      if (requestedOk) this.deps.emit({ kind: 'closed' })
      pending.resolve(false)
    }

    return requestedOk
  }
}
