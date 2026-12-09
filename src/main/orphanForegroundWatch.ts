import type { ForegroundProcess } from './foregroundWindowProbe'

/** First check after ORBIT loses the foreground; Windows dialogs settle within about a second. */
export const ORPHAN_FOCUS_FIRST_CHECK_MS = 1_500
/** Each further check waits this many times longer than the previous one. */
export const ORPHAN_FOCUS_BACKOFF_FACTOR = 2
/** Checks per lost-focus episode (1.5 s, 3 s, 6 s, 12 s). */
export const ORPHAN_FOCUS_MAX_CHECKS = 4
/** Successful reclaims from one foreground window before it is left alone for the rest of the run. */
export const ORPHAN_FOCUS_MAX_RECLAIMS_PER_WINDOW = 2
/** An invisible owner must still be the same window after this pause before it is reclaimed. */
export const ORPHAN_FOCUS_CONFIRM_MS = 1_000

const TOUCH_KEYBOARD_PROCESSES = new Set(['tabtip.exe', 'textinputhost.exe'])

export type OrphanForegroundDecision = 'reclaim' | 'wait' | 'leave' | 'exhausted' | 'done'

export interface OrphanForegroundInput {
  /** ORBIT's window exists, is visible (not hidden to the tray) and is not minimized. */
  windowReady: boolean
  orbitFocused: boolean
  /** No game session, launch or cloud hand-off owns the foreground. */
  sessionIdle: boolean
  /** An explicit external open or the post-session return guard is in charge right now. */
  busy: boolean
  /** The current foreground owner; null when it could not be read. */
  owner: ForegroundProcess | null
  orbitProcessId: number
  reclaimsFromWindow: number
}

/**
 * Only a foreground window nobody can see (hidden or zero-sized) is taken back,
 * e.g. a vendor "Error" dialog created invisible at boot. A visible window is the
 * user's, and the touch keyboard is never taken over.
 */
export function orphanForegroundDecision(input: OrphanForegroundInput): OrphanForegroundDecision {
  if (!input.windowReady || input.orbitFocused || !input.sessionIdle) return 'done'
  if (input.busy || !input.owner) return 'wait'
  const owner = input.owner
  if (owner.pid === input.orbitProcessId || TOUCH_KEYBOARD_PROCESSES.has(owner.name)) return 'done'
  const seen = owner.visible === true && (owner.width ?? 0) > 0 && (owner.height ?? 0) > 0
  // Unknown visibility counts as visible: never take over a window that might be on screen.
  if (seen || owner.visible === undefined) return 'leave'
  if (input.reclaimsFromWindow >= ORPHAN_FOCUS_MAX_RECLAIMS_PER_WINDOW) return 'exhausted'
  return 'reclaim'
}

export function orphanCheckDelay(check: number): number {
  return ORPHAN_FOCUS_FIRST_CHECK_MS * ORPHAN_FOCUS_BACKOFF_FACTOR ** Math.max(0, check)
}

interface OrphanEpisode {
  check: number
  /** An invisible owner was seen at least once, so running out of checks is worth a trace. */
  orphanSeen?: boolean
  /** Last owner written to the trace, so a visible window that stays is logged once. */
  tracedOwner?: string
  timer?: ReturnType<typeof setTimeout>
  activation?: AbortController
}

export type OrphanActivationResult = 'activated' | 'already' | 'rejected' | 'error'

type WatchedWindowEvent = 'blur' | 'focus' | 'show'

interface WatchedWindow {
  isDestroyed(): boolean
  isVisible(): boolean
  isMinimized(): boolean
  isFocused(): boolean
  on(event: WatchedWindowEvent, listener: () => void): unknown
  off(event: WatchedWindowEvent, listener: () => void): unknown
}

export interface OrphanForegroundWatchOptions {
  window: WatchedWindow
  sessionIdle: () => boolean
  busy: () => boolean
  readForeground: () => Promise<ForegroundProcess | null>
  /** 'already': ORBIT had the foreground before the helper acted, so nothing was reclaimed. */
  activate: (owner: ForegroundProcess, signal: AbortSignal) => Promise<OrphanActivationResult>
  trace: (event: string, detail: string, failed?: boolean) => void
  orbitProcessId: number
}

/**
 * Event-driven (window blur), not a permanent poll: after ORBIT loses the
 * foreground it checks a few times with backoff and reclaims only from an
 * invisible owner, through the validated native helper.
 */
export class OrphanForegroundWatch {
  private episode: OrphanEpisode | null = null
  private readonly reclaimsByWindow = new Map<string, number>()
  /** Every native activation still running, so cancel() and dispose() reach one whose episode already ended. */
  private readonly activations = new Set<AbortController>()
  private started = false
  private readonly onBlur = (): void => this.beginEpisode()
  // The watch starts before the window is first shown; a window shown without the foreground is checked too.
  private readonly onShow = (): void => { if (!this.options.window.isFocused()) this.beginEpisode() }
  // ORBIT got the foreground back (possibly through our own pending activation): stop checking, keep the activation.
  private readonly onFocus = (): void => this.endEpisode(false)

  private readonly options: OrphanForegroundWatchOptions

  constructor(options: OrphanForegroundWatchOptions) {
    this.options = options
  }

  start(): void {
    if (this.started || this.options.window.isDestroyed()) return
    this.started = true
    this.options.window.on('blur', this.onBlur)
    this.options.window.on('focus', this.onFocus)
    this.options.window.on('show', this.onShow)
    // The window may already have lost the foreground before the watch started.
    if (!this.options.window.isFocused()) this.beginEpisode()
  }

  /** A session, launch or explicit open took over: stop the current episode and any pending activation. */
  cancel(): void {
    this.endEpisode()
    this.abortActivations()
  }

  dispose(): void {
    this.endEpisode()
    this.abortActivations()
    if (!this.started) return
    this.started = false
    if (this.options.window.isDestroyed()) return
    this.options.window.off('blur', this.onBlur)
    this.options.window.off('focus', this.onFocus)
    this.options.window.off('show', this.onShow)
  }

  private beginEpisode(): void {
    if (this.episode || !this.started) return
    this.episode = { check: 0 }
    this.schedule(this.episode)
  }

  private endEpisode(abortActivation = true): void {
    const episode = this.episode
    if (!episode) return
    this.episode = null
    if (episode.timer) clearTimeout(episode.timer)
    if (abortActivation) episode.activation?.abort()
  }

  private abortActivations(): void {
    for (const activation of [...this.activations]) activation.abort()
    this.activations.clear()
  }

  private static windowKey(owner: ForegroundProcess): string {
    return `${owner.windowHandle}:${owner.pid}`
  }

  private wait(episode: OrphanEpisode, ms: number): Promise<void> {
    return new Promise((resolve) => {
      episode.timer = setTimeout(() => {
        episode.timer = undefined
        resolve()
      }, ms)
    })
  }

  private schedule(episode: OrphanEpisode): void {
    if (episode.check >= ORPHAN_FOCUS_MAX_CHECKS) {
      if (episode.orphanSeen) this.options.trace('orphan-foreground-exhausted', `checks=${episode.check}`)
      if (this.episode === episode) this.episode = null
      return
    }
    episode.timer = setTimeout(() => {
      episode.timer = undefined
      void this.check(episode).catch((error: unknown) => {
        this.options.trace('orphan-foreground-failed', `error=${error instanceof Error ? error.message : String(error)}`, true)
        if (this.episode === episode) this.episode = null
      })
    }, orphanCheckDelay(episode.check))
  }

  private input(owner: ForegroundProcess | null): OrphanForegroundInput {
    const window = this.options.window
    const windowReady = !window.isDestroyed() && window.isVisible() && !window.isMinimized()
    return {
      windowReady,
      orbitFocused: windowReady && window.isFocused(),
      sessionIdle: this.options.sessionIdle(),
      busy: this.options.busy(),
      owner,
      orbitProcessId: this.options.orbitProcessId,
      reclaimsFromWindow: owner ? this.reclaimsByWindow.get(OrphanForegroundWatch.windowKey(owner)) ?? 0 : 0
    }
  }

  private async check(episode: OrphanEpisode): Promise<void> {
    if (this.episode !== episode) return
    episode.check++
    // Cheap checks first: no PowerShell while ORBIT is focused, hidden, in a session or busy.
    if (orphanForegroundDecision(this.input(null)) === 'done') return this.finish(episode)
    const owner = this.options.busy() ? null : await this.options.readForeground()
    if (this.episode !== episode) return
    const decision = orphanForegroundDecision(this.input(owner))
    if (decision === 'exhausted') {
      this.options.trace('orphan-foreground-exhausted',
        `reason=window-cap foreground=${owner?.name}(${owner?.className}) reclaims=${ORPHAN_FOCUS_MAX_RECLAIMS_PER_WINDOW}`)
      return this.finish(episode)
    }
    if (decision === 'done') return this.finish(episode)
    this.traceCheck(episode, decision, owner)
    // A visible owner is left alone but still watched: it can hand the foreground to an invisible window.
    if (decision === 'reclaim' && owner && await this.confirmed(episode, owner)) await this.reclaim(episode, owner)
    if (this.episode === episode) this.schedule(episode)
  }

  /**
   * Windows passes the foreground through hidden helper windows for an instant while apps start.
   * Only an invisible owner that is still the same window after a pause is an orphan.
   */
  private async confirmed(episode: OrphanEpisode, first: ForegroundProcess): Promise<boolean> {
    await this.wait(episode, ORPHAN_FOCUS_CONFIRM_MS)
    if (this.episode !== episode) return false
    const owner = this.options.busy() ? null : await this.options.readForeground()
    if (this.episode !== episode) return false
    return orphanForegroundDecision(this.input(owner)) === 'reclaim' &&
      owner !== null && OrphanForegroundWatch.windowKey(owner) === OrphanForegroundWatch.windowKey(first)
  }

  private traceCheck(episode: OrphanEpisode, decision: OrphanForegroundDecision, owner: ForegroundProcess | null): void {
    if (decision === 'reclaim') episode.orphanSeen = true
    const key = owner ? `${owner.windowHandle}:${decision}` : decision
    if (episode.tracedOwner === key) return
    episode.tracedOwner = key
    const foreground = owner
      ? `${owner.name}(${owner.className}) visible=${owner.visible} size=${owner.width}x${owner.height}`
      : 'unknown'
    this.options.trace('orphan-foreground-check', `check=${episode.check} decision=${decision} foreground=${foreground}`)
  }

  private async reclaim(episode: OrphanEpisode, owner: ForegroundProcess): Promise<void> {
    const activation = new AbortController()
    episode.activation = activation
    this.activations.add(activation)
    let result: OrphanActivationResult
    try {
      result = await this.options.activate(owner, activation.signal)
    } finally {
      this.activations.delete(activation)
      if (episode.activation === activation) episode.activation = undefined
    }
    const detail = `foreground=${owner.name}(${owner.className}) visible=${owner.visible} size=${owner.width}x${owner.height}`
    if (activation.signal.aborted || this.options.window.isDestroyed()) return
    if (result === 'already') {
      // ORBIT got the foreground by another path: nothing was taken from this window.
      if (this.options.window.isFocused()) this.finish(episode)
      return
    }
    if (result !== 'activated') {
      this.options.trace('orphan-foreground-rejected', `${detail} result=${result}`, result === 'error')
      return
    }
    // Only a completed reclaim counts toward the cap: a rejected helper changed nothing.
    const key = OrphanForegroundWatch.windowKey(owner)
    this.reclaimsByWindow.set(key, (this.reclaimsByWindow.get(key) ?? 0) + 1)
    const focused = this.options.window.isFocused()
    this.options.trace('orphan-foreground-reclaimed', `${detail} method=native-activation focused=${focused}`, !focused)
    if (focused) this.finish(episode)
  }

  private finish(episode: OrphanEpisode): void {
    if (this.episode === episode) this.episode = null
  }
}
