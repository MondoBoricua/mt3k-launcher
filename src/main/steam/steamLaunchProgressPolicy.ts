import type { SteamLaunchStage } from '@shared/ipc'

/**
 * Pure interpretation of Steam's own launch progress (console_log.txt and
 * content_log.txt). Steam stamps those lines with local wall-clock time and no
 * zone, so freshness is always measured with the moment MT3K read the line,
 * never by converting the stamp.
 */

/** Unrelated client chatter only counts while a cold-started client boots. */
export const STEAM_CLIENT_STARTUP_WINDOW_MS = 120_000

export type SteamLaunchLogEvent =
  | { kind: 'exec'; appId: number }
  | { kind: 'task'; appId: number; actionId: number; task: string }
  | { kind: 'waiting-user'; appId: number; actionId: number; task: string }
  | { kind: 'user-responded'; appId: number; actionId: number }
  | { kind: 'process-added'; appId: number }
  | { kind: 'app-update'; appId: number; detail: string }
  | { kind: 'app-state'; appId: number; detail: string }

export interface SteamLaunchProgressState {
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

function applyEvent(
  state: SteamLaunchProgressState,
  event: SteamLaunchLogEvent,
  readAt: number
): SteamLaunchProgressState {
  const touched = { ...state, lastAppActivityAt: readAt }
  switch (event.kind) {
    case 'exec':
    case 'process-added':
      return { ...touched, actionSeen: true }
    case 'task':
      return {
        ...touched,
        actionSeen: true,
        task: event.task,
        waitingForUser: false,
        outcome: event.task === 'Completed'
          ? 'completed'
          : FAILED_TASK_PATTERN.test(event.task) ? 'failed' : undefined
      }
    case 'waiting-user':
      return { ...touched, actionSeen: true, waitingForUser: true }
    case 'user-responded':
      return { ...touched, actionSeen: true, waitingForUser: false }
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
    if (event && event.appId === batch.appId) next = applyEvent(next, event, batch.readAt)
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

function withinClientStartup(at: number | undefined, startedAt: number): at is number {
  return at !== undefined && at - startedAt <= STEAM_CLIENT_STARTUP_WINDOW_MS
}

/**
 * Latest moment Steam showed progress for this launch, or undefined when
 * nothing counts. A pending user prompt is progress by definition: Steam is
 * waiting on the player, so the caller's absolute cap is the only limit.
 */
export function steamLaunchProgressAt(
  state: SteamLaunchProgressState,
  { startedAt, now }: SteamLaunchProgressContext
): number | undefined {
  if (state.outcome === 'failed') return undefined
  if (state.waitingForUser) return now
  const launchPending = state.actionSeen && state.outcome === undefined
  const candidates = [
    state.lastAppActivityAt,
    launchPending || withinClientStartup(state.lastContentActivityAt, startedAt)
      ? state.lastContentActivityAt
      : undefined,
    !state.actionSeen && withinClientStartup(state.lastClientActivityAt, startedAt)
      ? state.lastClientActivityAt
      : undefined
  ].filter((value): value is number => value !== undefined && value <= now)
  return candidates.length > 0 ? Math.max(...candidates) : undefined
}
