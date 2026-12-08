/**
 * The settings file is JSON, so the store rejects `undefined` values and throws
 * on the whole write. A settings snapshot can carry such keys (an unset RomM
 * server URL reads as `undefined`), so every write goes through this plan:
 * defined values are written, keys the caller cleared on purpose are deleted,
 * and any other `undefined` key is left alone.
 */
export interface SettingsWritePlan {
  values: Record<string, unknown>
  deletions: string[]
}

export function planSettingsWrite(
  next: Readonly<Record<string, unknown>>,
  partial: Readonly<Record<string, unknown>>
): SettingsWritePlan {
  const values = Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined))
  const deletions = Object.keys(partial).filter((key) => next[key] === undefined)
  return { values, deletions }
}
