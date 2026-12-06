export const LAUNCH_INPUT_GUARD_MS = 1_500
export const PROVIDER_WAIT_MS = 10_000

export function launchInputReady(requestedAt: number | undefined, now: number): boolean {
  return requestedAt !== undefined && now - requestedAt >= LAUNCH_INPUT_GUARD_MS
}

// Heuristic matches are sufficient for displaying activity, never for closing a process.
export function ownsSessionRoot(input: {
  pid: number
  created: number
  dispatch: number
  inBaseline: boolean
  direct: boolean
  providerReported: boolean
  exactPath: boolean
}): boolean {
  return Number.isSafeInteger(input.pid) && input.pid > 0 &&
    Number.isSafeInteger(input.created) && input.created >= input.dispatch &&
    !input.inBaseline && (input.direct || input.providerReported || input.exactPath)
}

/** How long ORBIT keeps watching the foreground after it restores itself at the end of a session. */
export const RETURN_FOCUS_GUARD_MS = 8_000
/** Upper bound of foreground reclaims per guard; a launcher that keeps winning is left alone. */
export const RETURN_FOCUS_MAX_RECLAIMS = 3
/** When the foreground owner cannot be read, keep watching this long before giving up (never reclaim blind). */
export const RETURN_FOCUS_UNKNOWN_OWNER_MS = 1_800

/**
 * orbit: ORBIT itself; input: the on-screen keyboard (never covered, keep watching);
 * reclaimable: the ended session's launcher, Steam Big Picture or the bare desktop;
 * other: a window the user chose; unknown: the owner could not be read.
 */
export type ReturnFocusOwner = 'orbit' | 'input' | 'reclaimable' | 'other' | 'unknown'
export type ReturnFocusDecision = 'hold' | 'reclaim' | 'yielded' | 'expired' | 'exhausted' | 'cancelled'

export interface ReturnFocusInput {
  elapsedMs: number
  reclaims: number
  /** A new launch/session owns the foreground slot (token changed or phase launching/running). */
  sessionActive: boolean
  /** The window still exists and was not hidden to the tray. */
  windowAvailable: boolean
  foreground: ReturnFocusOwner
}

/** Decide one guard tick after a session ends. Only a reclaimable owner (or an unreadable one right after the restore) is reclaimed. */
export function returnFocusDecision(input: ReturnFocusInput): ReturnFocusDecision {
  if (input.sessionActive || !input.windowAvailable) return 'cancelled'
  if (input.elapsedMs >= RETURN_FOCUS_GUARD_MS) return 'expired'
  if (input.foreground === 'orbit' || input.foreground === 'input') return 'hold'
  if (input.foreground === 'other') return 'yielded'
  // An unreadable owner is never reclaimed blind: keep watching briefly, then give up.
  if (input.foreground === 'unknown') return input.elapsedMs >= RETURN_FOCUS_UNKNOWN_OWNER_MS ? 'yielded' : 'hold'
  if (input.reclaims >= RETURN_FOCUS_MAX_RECLAIMS) return 'exhausted'
  return 'reclaim'
}

export function musicRetryDelay(failures: number): number {
  return Math.min(15 * 60_000, 30_000 * 2 ** Math.min(5, Math.max(0, failures - 1)))
}

type ProcessIdentity = { pid: number; created: number }
type ParentRow = { ParentProcessId?: number; StartedAt?: number }

/** Follow ancestry through helpers, but only return a root independently proven to belong to this session. */
export function highestOwnedRoot(
  owned: readonly ProcessIdentity[], rows: ReadonlyMap<number, ParentRow>, previous?: ProcessIdentity
): ProcessIdentity | undefined {
  const byPid = new Map(owned.map(identity => [identity.pid, identity]))
  let root = previous && byPid.get(previous.pid)
  if (!root || root.created !== previous?.created) root = owned[0]
  if (!root) return undefined
  let pid = root.pid
  let created = root.created
  const seen = new Set([pid])
  while (true) {
    const parentPid = rows.get(pid)?.ParentProcessId
    if (!parentPid || seen.has(parentPid)) break
    const parentCreated = rows.get(parentPid)?.StartedAt
    if (!parentCreated || parentCreated > created) break
    seen.add(parentPid)
    root = byPid.get(parentPid) ?? root
    pid = parentPid
    created = parentCreated
  }
  return root
}
