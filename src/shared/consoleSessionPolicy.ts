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
