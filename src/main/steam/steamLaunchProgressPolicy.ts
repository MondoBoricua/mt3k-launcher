import type { SteamLaunchStage } from '@shared/ipc'

/**
 * Pure interpretation of Steam's own launch progress (console_log.txt and
 * content_log.txt). Steam stamps those lines with local wall-clock time and no
 * zone, so freshness is always measured with the moment MT3K read the line,
 * never by converting the stamp.
 */

/** Unrelated client chatter only counts while a cold-started client boots. */
export const STEAM_CLIENT_STARTUP_WINDOW_MS = 120_000
/**
 * Other apps' download/update activity may block our pending launch (measured:
 * RunningInstallScript waited ~51 s while another app committed an update),
 * but it never carries the wait further than this past our own last progress.
 */
export const STEAM_FOREIGN_ACTIVITY_WINDOW_MS = 60_000

export type SteamLaunchLogEvent =
  | { kind: 'exec'; appId: number }
  | { kind: 'task'; appId: number; actionId: number; task: string }
  | { kind: 'waiting-user'; appId: number; actionId: number; task: string }
  | { kind: 'user-responded'; appId: number; actionId: number }
  | { kind: 'process-added'; appId: number }
  | { kind: 'app-update'; appId: number; detail: string }
  | { kind: 'app-state'; appId: number; detail: string }
  | { kind: 'client-restart' }

export interface SteamLaunchProgressState {
  /** Steam's ActionID of the launch being followed; a newer one resets the action state. */
  readonly actionId?: number
  /**
   * Highest ActionID already superseded by a newer action or finished. Late
   * notifications for it (or anything older) are ignored until the client
   * restarts and renumbers its actions.
   */
  readonly retiredThrough?: number
  /** Latest LaunchApp task Steam reported for this app. */
  readonly task?: string
  readonly waitingForUser: boolean
  /** Steam acknowledged this launch (command line, action or process). */
  readonly actionSeen: boolean
  readonly outcome?: 'completed' | 'failed'
  readonly appUpdating: boolean
  /** MT3K clock when lines about this app were read. */
  readonly lastAppActivityAt?: number
  /** MT3K clock when any console line was read. */
  readonly lastClientActivityAt?: number
  /** MT3K clock when any content (download/update) line was read. */
  readonly lastContentActivityAt?: number
}

export const INITIAL_STEAM_LAUNCH_PROGRESS: SteamLaunchProgressState = Object.freeze({
  waitingForUser: false,
  actionSeen: false,
  appUpdating: false
})

export interface SteamLaunchLogBatch {
  source: 'console' | 'content'
  lines: readonly string[]
  appId: number
  readAt: number
}

const GAME_ACTION_PATTERN = /GameAction \[AppID (\d+), ActionID (\d+)\] : \w+ (.*)$/
const TASK_CHANGE_PATTERN = /^changed task to (\w+)/
const WAITING_USER_PATTERN = /^waiting for user response to (\w+)/
const USER_RESPONDED_PATTERN = /^continues with user response/
const EXEC_PATTERN = /ExecCommandLine:.*(?:-applaunch\s+|steam:\/\/(?:rungameid|run|launch)\/)(\d+)/i
const PROCESS_ADDED_PATTERN = /Game process added : AppID (\d+)/
const APP_UPDATE_PATTERN = /AppID (\d+) App update changed : (.*)$/
const APP_STATE_PATTERN = /AppID (\d+) state changed : (.*)$/
const CLIENT_RESTART_PATTERN = /Console Log Start/i
const UPDATE_ACTIVE_PATTERN =
  /running update|update running|update required|update started|downloading|staging|committing|validating|verifying|preallocating|reconfiguring/i
const FAILED_TASK_PATTERN = /^(failed|aborted|canceled|cancelled)$/i

function positiveInteger(value: string): number | undefined {
  const parsed = Number.parseInt(value, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
}

function parseGameAction(line: string): SteamLaunchLogEvent | undefined {
  const match = GAME_ACTION_PATTERN.exec(line)
  if (!match) return undefined
  const appId = positiveInteger(match[1])
  const actionId = Number.parseInt(match[2], 10)
  if (!appId || !Number.isSafeInteger(actionId)) return undefined
  const rest = match[3]
  const task = TASK_CHANGE_PATTERN.exec(rest)?.[1]
  if (task) return { kind: 'task', appId, actionId, task }
  const awaited = WAITING_USER_PATTERN.exec(rest)?.[1]
  if (awaited) return { kind: 'waiting-user', appId, actionId, task: awaited }
  if (USER_RESPONDED_PATTERN.test(rest)) return { kind: 'user-responded', appId, actionId }
  return undefined
}

function parseAppLine(
  line: string,
  pattern: RegExp,
  kind: 'app-update' | 'app-state'
): SteamLaunchLogEvent | undefined {
  const match = pattern.exec(line)
  const appId = match ? positiveInteger(match[1]) : undefined
  return match && appId ? { kind, appId, detail: match[2].trim() } : undefined
}

/** Recognises the Steam log lines that describe a launch; others are chatter. */
export function parseSteamLaunchLogLine(line: string): SteamLaunchLogEvent | undefined {
  if (CLIENT_RESTART_PATTERN.test(line)) return { kind: 'client-restart' }
  const action = parseGameAction(line)
  if (action) return action
  const exec = EXEC_PATTERN.exec(line)
  const execAppId = exec ? positiveInteger(exec[1]) : undefined
  if (execAppId) return { kind: 'exec', appId: execAppId }
  const added = PROCESS_ADDED_PATTERN.exec(line)
  const addedAppId = added ? positiveInteger(added[1]) : undefined
  if (addedAppId) return { kind: 'process-added', appId: addedAppId }
  return (
    parseAppLine(line, APP_UPDATE_PATTERN, 'app-update') ??
    parseAppLine(line, APP_STATE_PATTERN, 'app-state')
  )
}

/** Drops everything learned about the current launch action (retired IDs stay). */
function withoutAction(state: SteamLaunchProgressState): SteamLaunchProgressState {
  return { ...state, actionId: undefined, task: undefined, waitingForUser: false, outcome: undefined }
}

function retire(state: SteamLaunchProgressState, actionId: number): SteamLaunchProgressState {
  return { ...state, retiredThrough: Math.max(state.retiredThrough ?? actionId, actionId) }
}

/** A late line of a superseded, finished or older action must not revive it. */
function isStaleAction(state: SteamLaunchProgressState, actionId: number): boolean {
  return (state.retiredThrough !== undefined && actionId <= state.retiredThrough) ||
    (state.actionId !== undefined && actionId < state.actionId)
}

/** Follows the current action; a newer ActionID supersedes and retires it. */
function inAction(state: SteamLaunchProgressState, actionId: number): SteamLaunchProgressState {
  if (state.actionId === undefined || state.actionId === actionId) {
    return { ...state, actionId, actionSeen: true }
  }
  return { ...withoutAction(retire(state, state.actionId)), actionId, actionSeen: true }
}

function actionIdOf(event: SteamLaunchLogEvent): number | undefined {
  return event.kind === 'task' || event.kind === 'waiting-user' || event.kind === 'user-responded'
    ? event.actionId
    : undefined
}

function applyEvent(
  state: SteamLaunchProgressState,
  event: SteamLaunchLogEvent,
  readAt: number
): SteamLaunchProgressState {
  const actionId = actionIdOf(event)
  if (actionId !== undefined && isStaleAction(state, actionId)) return state
  const touched = { ...state, lastAppActivityAt: readAt }
  switch (event.kind) {
    case 'client-restart':
      // Steam renumbers actions per client session; nothing earlier applies.
      return { ...withoutAction(state), retiredThrough: undefined }
    case 'exec': {
      // A new launch command opens a new action scope. The current action is
      // retired even if it never finished, so its late notifications cannot
      // revive the wait; only a client restart clears retired IDs.
      const retired = touched.actionId === undefined ? touched : retire(touched, touched.actionId)
      return { ...withoutAction(retired), actionSeen: true }
    }
    case 'process-added':
      return { ...touched, actionSeen: true }
    case 'task': {
      const outcome = event.task === 'Completed'
        ? 'completed'
        : FAILED_TASK_PATTERN.test(event.task) ? 'failed' : undefined
      const current = inAction(touched, event.actionId)
      // Any task change, terminal ones included, ends a pending prompt; a
      // finished action is retired so its late lines are ignored.
      return {
        ...(outcome ? retire(current, event.actionId) : current),
        task: event.task,
        waitingForUser: false,
        outcome
      }
    }
    case 'waiting-user':
      return { ...inAction(touched, event.actionId), waitingForUser: true }
    case 'user-responded':
      return { ...inAction(touched, event.actionId), waitingForUser: false }
    case 'app-update':
    case 'app-state':
      return { ...touched, appUpdating: UPDATE_ACTIVE_PATTERN.test(event.detail) }
  }
}

/** Folds newly read lines into a new state; the input state is never mutated. */
export function reduceSteamLaunchProgress(
  state: SteamLaunchProgressState,
  batch: SteamLaunchLogBatch
): SteamLaunchProgressState {
  if (batch.lines.length === 0) return state
  let next: SteamLaunchProgressState =
    batch.source === 'console'
      ? { ...state, lastClientActivityAt: batch.readAt }
      : { ...state, lastContentActivityAt: batch.readAt }
  for (const line of batch.lines) {
    const event = parseSteamLaunchLogLine(line)
    if (event && (event.kind === 'client-restart' || event.appId === batch.appId)) {
      next = applyEvent(next, event, batch.readAt)
    }
  }
  return next
}

/** Maps a Steam LaunchApp task to the stage the launch splash describes. */
export function steamLaunchStageForTask(task: string): SteamLaunchStage {
  if (/cloud/i.test(task)) return 'cloud-sync'
  if (/installscript|redist/i.test(task)) return 'installing-components'
  if (/update|download|workshop|processingshader|verif|validat/i.test(task)) return 'updating'
  return 'launching'
}

export function steamLaunchStage(state: SteamLaunchProgressState): SteamLaunchStage {
  if (state.waitingForUser) return 'waiting-user'
  if (state.appUpdating) return 'updating'
  return state.task ? steamLaunchStageForTask(state.task) : 'starting'
}

export interface SteamLaunchProgressContext {
  startedAt: number
  now: number
}

function cappedAt(at: number | undefined, limit: number | undefined): number | undefined {
  return at === undefined || limit === undefined ? undefined : Math.min(at, limit)
}

/**
 * Latest moment unrelated activity may count as ours. Before Steam
 * acknowledges the launch, that is the cold-start window; afterwards only a
 * short window after our own last progress, and nothing once the action ended.
 */
function foreignActivityLimit(state: SteamLaunchProgressState, startedAt: number): number | undefined {
  if (state.outcome !== undefined) return undefined
  const ownLimit = state.lastAppActivityAt === undefined
    ? undefined
    : state.lastAppActivityAt + STEAM_FOREIGN_ACTIVITY_WINDOW_MS
  if (state.actionSeen) return ownLimit
  return Math.max(startedAt + STEAM_CLIENT_STARTUP_WINDOW_MS, ownLimit ?? Number.NEGATIVE_INFINITY)
}

/**
 * Latest moment Steam showed progress for this launch, or undefined when
 * nothing counts. A pending user prompt of the current action is progress by
 * definition: Steam waits on the player, so the caller's absolute cap is the
 * only limit. Long waits always require progress of this app itself.
 */
export function steamLaunchProgressAt(
  state: SteamLaunchProgressState,
  { startedAt, now }: SteamLaunchProgressContext
): number | undefined {
  if (state.outcome === 'failed') return undefined
  if (state.waitingForUser) return now
  const foreignLimit = foreignActivityLimit(state, startedAt)
  const candidates = [
    state.lastAppActivityAt,
    cappedAt(state.lastContentActivityAt, foreignLimit),
    state.actionSeen ? undefined : cappedAt(state.lastClientActivityAt, foreignLimit)
  ].filter((value): value is number => value !== undefined && value <= now)
  return candidates.length > 0 ? Math.max(...candidates) : undefined
}
