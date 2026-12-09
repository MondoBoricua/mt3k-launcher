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
  'copyFileSync' | 'existsSync' | 'linkSync' | 'lstatSync' | 'mkdirSync' | 'readdirSync' | 'readFileSync' | 'renameSync' | 'rmSync'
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

/** Dated folders of a real backups folder; a root or a dated folder that is a link is never used. */
function listSnapshots(fs: DataBackupFs, backupRoot: string): string[] {
  if (!isPlainDirectory(fs, backupRoot)) return []
  try {
    return sortDataBackupSnapshots(fs.readdirSync(backupRoot)).filter((name) => isPlainDirectory(fs, join(backupRoot, name)))
  } catch {
    return []
  }
}

type FolderKind = 'plain' | 'missing' | 'other' | 'unknown'

/** 'unknown' when the folder could not be inspected right now, which is not the same as not being there. */
function folderKind(fs: DataBackupFs, path: string): FolderKind {
  try {
    const stat = fs.lstatSync(path)
    return stat.isDirectory() && !stat.isSymbolicLink() ? 'plain' : 'other'
  } catch (error) {
    return errorCode(error) === 'ENOENT' ? 'missing' : 'unknown'
  }
}

/**
 * The newest good copy of `file`. `complete` is false when a folder or a newer copy could not be
 * inspected: then "no copy" is not known, and a newer good copy may exist behind the failure.
 */
function findRestoreSource(fs: DataBackupFs, backupRoot: string, file: string): { source?: string; complete: boolean } {
  const root = folderKind(fs, backupRoot)
  if (root === 'unknown') return { complete: false }
  if (root !== 'plain') return { complete: true }
  let names: string[]
  try {
    names = sortDataBackupSnapshots(fs.readdirSync(backupRoot))
  } catch {
    return { complete: false }
  }
  for (const name of names) {
    const kind = folderKind(fs, join(backupRoot, name))
    if (kind === 'unknown') return { complete: false }
    if (kind !== 'plain') continue
    const { state } = readStoreFile(fs, join(backupRoot, name, file))
    if (state === 'unreadable') return { complete: false }
    if (state === 'usable') return { source: name, complete: true }
  }
  return { complete: true }
}

/**
 * Snapshots that must survive for `file`: the newest one with a good copy, and every newer
 * one whose copy could not be read just now, because one of those may be the good copy.
 */
function snapshotsToKeepFor(fs: DataBackupFs, backupRoot: string, snapshots: readonly string[], file: string): string[] {
  const keep: string[] = []
  for (const name of snapshots) {
    const { state } = readStoreFile(fs, join(backupRoot, name, file))
    if (state === 'unreadable' || state === 'usable') keep.push(name)
    if (state === 'usable') break
  }
  return keep
}

/** True while the file still holds exactly the damaged content that was confirmed. */
function stillDamaged(fs: DataBackupFs, path: string, damaged: string): boolean {
  const current = readStoreFile(fs, path)
  return current.state === 'invalid' && current.content === damaged
}

/**
 * Moves the damaged file out of the way and checks what was actually moved. If another writer
 * replaced the file between the last read and the move, its file goes back, unless a newer
 * one already took the place. False when nothing damaged ended up set aside.
 */
function setAsideDamaged(
  fs: DataBackupFs, path: string, aside: string, damaged: string, file: string, report: DataBackupReport
): boolean {
  if (!stillDamaged(fs, path, damaged)) return false
  fs.renameSync(path, aside)
  const moved = readStoreFile(fs, aside)
  if (moved.state === 'invalid' && moved.content === damaged) return true
  const putBack = placeWithoutReplacing(fs, aside, path)
  if (moved.state === 'unreadable') {
    report.errors.push(`${file}: the file set aside could not be checked, ${putBack ? 'it was put back' : 'it stays set aside'}`)
  }
  return false
}

/**
 * Moves `from` to `to` only if nothing is there: a file another writer published in the meantime
 * is never replaced. A hard link is the one step that fails when the name is taken; where links
 * are not supported, an exclusive copy does the same. False when `to` already exists.
 */
function placeWithoutReplacing(fs: DataBackupFs, from: string, to: string): boolean {
  try {
    fs.linkSync(from, to)
  } catch (linkError) {
    if (errorCode(linkError) === 'EEXIST') return false
    try {
      fs.copyFileSync(from, to, nodeFs.constants.COPYFILE_EXCL)
    } catch (copyError) {
      if (errorCode(copyError) === 'EEXIST') return false
      throw copyError
    }
  }
  removeQuietly(fs, from)
  return true
}

function restoreDamagedFile(
  fs: DataBackupFs, userData: string, backupRoot: string, file: string, tag: string, report: DataBackupReport
): void {
  const path = join(userData, file)
  const damaged = confirmedDamagedContent(fs, path, report, file)
  if (damaged === undefined) return
  const { source, complete } = findRestoreSource(fs, backupRoot, file)
  if (!complete) {
    // The file stays where it is: the next start looks again, with the copies readable.
    report.errors.push(`${file}: the backup copies could not be inspected, nothing was moved`)
    return
  }
  const aside = freePath(fs, `${path}.damaged-${tag}`)
  if (!source) {
    if (setAsideDamaged(fs, path, aside, damaged, file, report)) report.setAside.push(file)
    return
  }
  // The copy is prepared and checked next to the original before the original moves.
  const staged = freePath(fs, `${path}.restore-${tag}`)
  try {
    fs.copyFileSync(join(backupRoot, source, file), staged)
    if (readStoreFile(fs, staged).state !== 'usable') throw new Error('the restored copy could not be verified')
    // Something replaced the file while the copy was prepared: it is no longer ours to move.
    if (!setAsideDamaged(fs, path, aside, damaged, file, report)) return
    let placed: boolean
    try {
      placed = placeWithoutReplacing(fs, staged, path)
    } catch (error) {
      // Put the original back so the next start can try again instead of finding no file,
      // unless another writer has published a file there by now.
      try {
        placeWithoutReplacing(fs, aside, path)
      } catch {
        // The damaged original stays under its set-aside name.
      }
      throw error
    }
    // Another writer published a file after the damaged one moved: theirs stays.
    if (placed) report.restored.push({ file, snapshot: source })
    else report.setAside.push(file)
  } finally {
    if (fs.existsSync(staged)) removeQuietly(fs, staged)
  }
}

/** Copies the good files into a staging folder, checks what landed there and publishes it as today's snapshot. */
function takeSnapshot(fs: DataBackupFs, userData: string, backupRoot: string, today: string, tag: string): boolean {
  const usable = DATA_BACKUP_FILES.filter((file) => readStoreFile(fs, join(userData, file)).state === 'usable')
  if (usable.length === 0) return false
  if (fs.existsSync(backupRoot) && !isPlainDirectory(fs, backupRoot)) throw new Error('the backups path is not a plain folder')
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
  // The usual start has nothing to prune: no snapshot is read for it.
  if (snapshots.length <= DATA_BACKUP_KEEP) return
  // The newest good copy of every file survives, however old its snapshot is.
  const protectedNames = DATA_BACKUP_FILES.flatMap((file) => snapshotsToKeepFor(fs, backupRoot, snapshots, file))
  for (const name of dataBackupSnapshotsToPrune(snapshots, DATA_BACKUP_KEEP, protectedNames)) {
    fs.rmSync(join(backupRoot, name), { recursive: true, force: true })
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

  const today = dataBackupDayKey(now)
  // Old copies are deleted only in a run that leaves a copy for today behind:
  // if today's could not be written, or there was nothing good to copy, they may be all there is.
  let todayIsCovered = false
  try {
    if (isPlainDirectory(fs, join(backupRoot, today))) {
      todayIsCovered = true
    } else if (takeSnapshot(fs, userData, backupRoot, today, tag)) {
      report.snapshot = today
      todayIsCovered = true
    }
  } catch (error) {
    report.errors.push(`snapshot: ${errorText(error)}`)
  }

  if (!todayIsCovered) return report
  try {
    pruneSnapshots(fs, backupRoot, report)
  } catch (error) {
    report.errors.push(`prune: ${errorText(error)}`)
  }

  return report
}
