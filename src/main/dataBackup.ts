import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync
} from 'node:fs'
import { join } from 'node:path'
import {
  DATA_BACKUP_DIRECTORY,
  DATA_BACKUP_FILES,
  DATA_BACKUP_KEEP,
  dataBackupDayKey,
  dataBackupSnapshotsToPrune,
  isUsableStoreContent,
  sortDataBackupSnapshots
} from '../shared/dataBackupPolicy'

export interface DataBackupReport {
  /** Damaged files replaced with the newest good copy. */
  restored: { file: string; snapshot: string }[]
  /** Damaged files with no good copy: set aside so the launcher starts with defaults. */
  setAside: string[]
  /** Snapshot created in this run, if today had none. */
  snapshot?: string
  pruned: string[]
  errors: string[]
}

function isUsableFile(path: string): boolean {
  try {
    return isUsableStoreContent(readFileSync(path, 'utf8'))
  } catch {
    return false
  }
}

const RECHECK_DELAY_MS = 250

/**
 * A file that looks damaged is read a second time after a short pause before
 * anything is moved: another launcher process may be in the middle of
 * replacing it. Only the rare damaged path pays for the pause.
 */
function isConfirmedDamaged(path: string): boolean {
  if (isUsableFile(path)) return false
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RECHECK_DELAY_MS)
  return existsSync(path) && !isUsableFile(path)
}

function listSnapshots(backupRoot: string): string[] {
  try {
    return sortDataBackupSnapshots(readdirSync(backupRoot))
  } catch {
    return []
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Runs before any store opens its file. A store file that is not valid JSON
 * would stop the launcher at startup, so it is set aside and replaced with the
 * newest good copy; then today's snapshot is taken from the files that are
 * good. Every step is best effort: a failure is reported, never thrown.
 */
export function runStartupDataBackup(userData: string, now: Date): DataBackupReport {
  const report: DataBackupReport = { restored: [], setAside: [], pruned: [], errors: [] }
  const backupRoot = join(userData, DATA_BACKUP_DIRECTORY)
  const stamp = now.getTime()

  for (const file of DATA_BACKUP_FILES) {
    const path = join(userData, file)
    try {
      if (!existsSync(path) || !isConfirmedDamaged(path)) continue
      renameSync(path, `${path}.damaged-${stamp}`)
      const source = listSnapshots(backupRoot).find((name) => isUsableFile(join(backupRoot, name, file)))
      if (source) {
        copyFileSync(join(backupRoot, source, file), path)
        report.restored.push({ file, snapshot: source })
      } else {
        report.setAside.push(file)
      }
    } catch (error) {
      report.errors.push(`${file}: ${errorText(error)}`)
    }
  }

  const today = dataBackupDayKey(now)
  try {
    if (!existsSync(join(backupRoot, today))) {
      const usable = DATA_BACKUP_FILES.filter((file) => isUsableFile(join(userData, file)))
      if (usable.length > 0) {
        const staging = join(backupRoot, `.staging-${stamp}`)
        mkdirSync(staging, { recursive: true })
        for (const file of usable) copyFileSync(join(userData, file), join(staging, file))
        renameSync(staging, join(backupRoot, today))
        report.snapshot = today
      }
    }
  } catch (error) {
    report.errors.push(`snapshot: ${errorText(error)}`)
  }

  try {
    for (const name of dataBackupSnapshotsToPrune(listSnapshots(backupRoot), DATA_BACKUP_KEEP)) {
      rmSync(join(backupRoot, name), { recursive: true, force: true })
      report.pruned.push(name)
    }
  } catch (error) {
    report.errors.push(`prune: ${errorText(error)}`)
  }

  return report
}
