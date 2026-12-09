import * as nodeFs from 'node:fs'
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

/** The file system calls the backup makes; a test replaces them to inject failures. */
export type DataBackupFs = Pick<
  typeof nodeFs,
  'copyFileSync' | 'existsSync' | 'lstatSync' | 'mkdirSync' | 'readdirSync' | 'readFileSync' | 'renameSync' | 'rmSync'
>

/**
 * missing: no file. unreadable: the read itself failed (locked, denied, I/O), which says
 * nothing about the content, so the file is never touched. invalid: read fine, not a JSON object.
 */
type StoreFileState = 'missing' | 'usable' | 'invalid' | 'unreadable'

interface StoreFileRead {
  state: StoreFileState
  content?: string
}

const RECHECK_DELAY_MS = 250
const STAGING_PREFIX = '.staging-'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null ? (error as { code?: string }).code : undefined
}

function readStoreFile(fs: DataBackupFs, path: string): StoreFileRead {
  let content: string
  try {
    content = fs.readFileSync(path, 'utf8')
  } catch (error) {
    return { state: errorCode(error) === 'ENOENT' ? 'missing' : 'unreadable' }
  }
  return { state: isUsableStoreContent(content) ? 'usable' : 'invalid', content }
}

function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * Damaged means: read without error twice, a moment apart, with the same invalid
 * content both times. A file that is being written, locked or unreadable is not damaged.
 */
function confirmedDamagedContent(fs: DataBackupFs, path: string, report: DataBackupReport, file: string): string | undefined {
  const first = readStoreFile(fs, path)
  if (first.state === 'unreadable') report.errors.push(`${file}: could not be read, left untouched`)
  if (first.state !== 'invalid') return undefined
  pause(RECHECK_DELAY_MS)
  const second = readStoreFile(fs, path)
  return second.state === 'invalid' && second.content === first.content ? second.content : undefined
}

/** A name nothing uses yet, so an earlier set-aside file is never replaced. */
function freePath(fs: DataBackupFs, base: string): string {
  if (!fs.existsSync(base)) return base
  for (let n = 1; n < 1_000; n += 1) {
    if (!fs.existsSync(`${base}-${n}`)) return `${base}-${n}`
  }
  throw new Error(`no free name for ${base}`)
}

function removeQuietly(fs: DataBackupFs, path: string): void {
  try {
    fs.rmSync(path, { recursive: true, force: true })
  } catch {
    // Best effort: a leftover temporary file is harmless and is reported nowhere else.
  }
}

/** A real folder, not a link or junction: nothing is written or deleted through a link. */
function isPlainDirectory(fs: DataBackupFs, path: string): boolean {
  try {
    const stat = fs.lstatSync(path)
    return stat.isDirectory() && !stat.isSymbolicLink()
  } catch {
    return false
  }
}

function listSnapshots(fs: DataBackupFs, backupRoot: string): string[] {
  try {
    return sortDataBackupSnapshots(fs.readdirSync(backupRoot))
  } catch {
    return []
  }
}

function newestSnapshotWith(fs: DataBackupFs, backupRoot: string, snapshots: readonly string[], file: string): string | undefined {
  return snapshots.find((name) => readStoreFile(fs, join(backupRoot, name, file)).state === 'usable')
}

function restoreDamagedFile(
  fs: DataBackupFs, userData: string, backupRoot: string, file: string, tag: string, report: DataBackupReport
): void {
  const path = join(userData, file)
  const damaged = confirmedDamagedContent(fs, path, report, file)
  if (damaged === undefined) return
  const source = newestSnapshotWith(fs, backupRoot, listSnapshots(fs, backupRoot), file)
  const aside = freePath(fs, `${path}.damaged-${tag}`)
  if (!source) {
    fs.renameSync(path, aside)
    report.setAside.push(file)
    return
  }
  // The copy is prepared and checked next to the original before the original moves.
  const staged = freePath(fs, `${path}.restore-${tag}`)
  try {
    fs.copyFileSync(join(backupRoot, source, file), staged)
    if (readStoreFile(fs, staged).state !== 'usable') throw new Error('the restored copy could not be verified')
    const current = readStoreFile(fs, path)
    // Something replaced the file while the copy was prepared: it is no longer ours to move.
    if (current.state !== 'invalid' || current.content !== damaged) return
    fs.renameSync(path, aside)
    try {
      fs.renameSync(staged, path)
    } catch (error) {
      // Put the original back so the next start can try again instead of finding no file.
      try {
        fs.renameSync(aside, path)
      } catch {
        // The damaged original stays under its set-aside name.
      }
      throw error
    }
    report.restored.push({ file, snapshot: source })
  } finally {
    if (fs.existsSync(staged)) removeQuietly(fs, staged)
  }
}

/** Copies the good files into a staging folder, checks what landed there and publishes it as today's snapshot. */
function takeSnapshot(fs: DataBackupFs, userData: string, backupRoot: string, today: string, tag: string): boolean {
  const usable = DATA_BACKUP_FILES.filter((file) => readStoreFile(fs, join(userData, file)).state === 'usable')
  if (usable.length === 0) return false
  const staging = freePath(fs, join(backupRoot, `${STAGING_PREFIX}${tag}`))
  try {
    fs.mkdirSync(staging, { recursive: true })
    let copied = 0
    for (const file of usable) {
      const target = join(staging, file)
      fs.copyFileSync(join(userData, file), target)
      // The file may have changed between the check and the copy: keep only what reads back good.
      if (readStoreFile(fs, target).state === 'usable') copied += 1
      else removeQuietly(fs, target)
    }
    if (copied === 0) return false
    fs.renameSync(staging, join(backupRoot, today))
    return true
  } finally {
    if (fs.existsSync(staging)) removeQuietly(fs, staging)
  }
}

function pruneSnapshots(fs: DataBackupFs, backupRoot: string, report: DataBackupReport): void {
  const snapshots = listSnapshots(fs, backupRoot)
  // The newest good copy of every file survives, however old its snapshot is.
  const protectedNames = DATA_BACKUP_FILES
    .map((file) => newestSnapshotWith(fs, backupRoot, snapshots, file))
    .filter((name): name is string => name !== undefined)
  for (const name of dataBackupSnapshotsToPrune(snapshots, DATA_BACKUP_KEEP, protectedNames)) {
    const path = join(backupRoot, name)
    if (!isPlainDirectory(fs, path)) continue
    fs.rmSync(path, { recursive: true, force: true })
    report.pruned.push(name)
  }
}

/**
 * Runs once per launcher start, in the process that holds the single-instance
 * lock and before any store opens its file. A store file that is not valid JSON
 * would stop the launcher at startup, so it is set aside and replaced with the
 * newest good copy; then today's snapshot is taken from the files that are
 * good. Every step is best effort: a failure is reported, never thrown.
 */
export function runStartupDataBackup(
  userData: string, now: Date, fs: DataBackupFs = nodeFs, processId: number = process.pid
): DataBackupReport {
  const report: DataBackupReport = { restored: [], setAside: [], pruned: [], errors: [] }
  const backupRoot = join(userData, DATA_BACKUP_DIRECTORY)
  const tag = `${now.getTime()}-${processId}`

  for (const file of DATA_BACKUP_FILES) {
    try {
      restoreDamagedFile(fs, userData, backupRoot, file, tag, report)
    } catch (error) {
      report.errors.push(`${file}: ${errorText(error)}`)
    }
  }

  // Snapshots are written and pruned only inside a real folder of the profile.
  if (fs.existsSync(backupRoot) && !isPlainDirectory(fs, backupRoot)) {
    report.errors.push('snapshot: the backups path is not a plain folder')
    return report
  }

  const today = dataBackupDayKey(now)
  let snapshotFailed = false
  try {
    if (!fs.existsSync(join(backupRoot, today)) && takeSnapshot(fs, userData, backupRoot, today, tag)) {
      report.snapshot = today
    }
  } catch (error) {
    snapshotFailed = true
    report.errors.push(`snapshot: ${errorText(error)}`)
  }

  // Nothing is deleted in a run that could not write: the old copies may be all there is.
  if (snapshotFailed) return report
  try {
    pruneSnapshots(fs, backupRoot, report)
  } catch (error) {
    report.errors.push(`prune: ${errorText(error)}`)
  }

  return report
}
