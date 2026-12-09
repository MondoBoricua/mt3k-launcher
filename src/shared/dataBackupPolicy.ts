/**
 * Daily copy of the launcher's own data. Only the files a user cannot get back
 * by signing in or rescanning are kept: settings (with collections), the
 * library (play time, favorites, backlog, custom games), custom artwork and
 * the per-game profiles. Caches and credentials are left out.
 */
export const DATA_BACKUP_FILES = [
  'orbit-settings.json',
  'orbit-library-v2.json',
  'orbit-custom-artwork.json',
  'orbit-applications.json',
  'orbit-profile-avatar.json',
  'launch-profiles.json',
  'performance-profiles.json',
  'lossless-scaling-games.json',
  'fsr4-lite-games.json'
] as const

export const DATA_BACKUP_DIRECTORY = 'backups'
export const DATA_BACKUP_KEEP = 7

const SNAPSHOT_NAME = /^\d{4}-\d{2}-\d{2}$/u

export function isDataBackupSnapshotName(name: string): boolean {
  return SNAPSHOT_NAME.test(name)
}

export function dataBackupDayKey(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** Newest first, so a restore tries the most recent copy before older ones. */
export function sortDataBackupSnapshots(names: readonly string[]): string[] {
  return names.filter(isDataBackupSnapshotName).sort((a, b) => b.localeCompare(a))
}

/**
 * Everything past the newest `keep`, except the snapshots named in
 * `protectedNames`: the ones holding the newest good copy of some file.
 */
export function dataBackupSnapshotsToPrune(
  names: readonly string[],
  keep: number = DATA_BACKUP_KEEP,
  protectedNames: readonly string[] = []
): string[] {
  const kept = new Set(protectedNames)
  return sortDataBackupSnapshots(names).slice(Math.max(0, keep)).filter((name) => !kept.has(name))
}

/** A store file is usable only when it holds a JSON object, as the store library requires. */
export function isUsableStoreContent(content: string): boolean {
  try {
    const parsed: unknown = JSON.parse(content)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
  } catch {
    return false
  }
}
