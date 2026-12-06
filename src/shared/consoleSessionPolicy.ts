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
