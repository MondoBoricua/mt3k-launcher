import assert from 'node:assert/strict'
import * as nodeFs from 'node:fs'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DATA_BACKUP_FILES,
  DATA_BACKUP_KEEP,
  dataBackupDayKey,
  dataBackupSnapshotsToPrune,
  isDataBackupSnapshotName,
  isUsableStoreContent,
  sortDataBackupSnapshots
} from '../src/shared/dataBackupPolicy.ts'
import { runStartupDataBackup, type DataBackupFs } from '../src/main/dataBackup.ts'

// 1. Policy
assert.equal(dataBackupDayKey(new Date(2026, 11, 8, 23, 59)), '2026-12-08')
assert.equal(dataBackupDayKey(new Date(2027, 0, 1, 0, 0)), '2027-01-01')
assert.equal(isDataBackupSnapshotName('2026-12-08'), true)
for (const name of ['.staging-1', '2026-12-8', '..', '2026-12-08.bak']) {
  assert.equal(isDataBackupSnapshotName(name), false, name)
}
assert.deepEqual(sortDataBackupSnapshots(['2026-12-01', 'x', '2026-12-08', '2026-11-30']), [
  '2026-12-08',
  '2026-12-01',
  '2026-11-30'
])
assert.deepEqual(dataBackupSnapshotsToPrune(['2026-12-01', '2026-12-03', '2026-12-02'], 2), ['2026-12-01'])
assert.deepEqual(dataBackupSnapshotsToPrune(['2026-12-01'], DATA_BACKUP_KEEP), [])
assert.deepEqual(
  dataBackupSnapshotsToPrune(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'], 2, ['2026-12-01']),
  ['2026-12-02'],
  'a protected snapshot is never pruned'
)
for (const bad of ['', '   ', '{"a":', 'null', '[]', '3', '"text"']) {
  assert.equal(isUsableStoreContent(bad), false, JSON.stringify(bad))
}
assert.equal(isUsableStoreContent('{}'), true)
assert.equal(isUsableStoreContent('{"theme":"mt3k"}'), true)
assert.ok(DATA_BACKUP_FILES.includes('orbit-settings.json'))
assert.ok(DATA_BACKUP_FILES.includes('orbit-library-v2.json'))
// Credentials and caches never go into a snapshot.
for (const file of DATA_BACKUP_FILES) assert.doesNotMatch(file, /auth|token|session|license|cache|catalog|metadata/u)

const root = mkdtempSync(join(tmpdir(), 'mt3k-data-backup-'))
const settings = join(root, 'orbit-settings.json')
const library = join(root, 'orbit-library-v2.json')
const read = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'))
const day = (n: number): Date => new Date(2026, 11, n, 12, 0, 0)
try {
  // 2. Empty profile: nothing to copy, nothing created, no error.
  const empty = runStartupDataBackup(root, day(1))
  assert.deepEqual(empty, { restored: [], setAside: [], pruned: [], errors: [] })
  assert.equal(existsSync(join(root, 'backups')), false)

  // 3. First run with data takes a snapshot; a second run the same day does not.
  writeFileSync(settings, '{"theme":"mt3k","audioPreset":"off"}')
  writeFileSync(library, '{"games":[1,2,3]}')
  writeFileSync(join(root, 'orbit-xbox-auth.json'), '{"secret":"x"}')
  const first = runStartupDataBackup(root, day(1))
  assert.equal(first.snapshot, '2026-12-01')
  assert.deepEqual(readdirSync(join(root, 'backups', '2026-12-01')).sort(), [
    'orbit-library-v2.json',
    'orbit-settings.json'
  ])
  writeFileSync(settings, '{"theme":"midnight"}')
  const sameDay = runStartupDataBackup(root, day(1))
  assert.equal(sameDay.snapshot, undefined)
  assert.deepEqual(read(join(root, 'backups', '2026-12-01', 'orbit-settings.json')), {
    theme: 'mt3k',
    audioPreset: 'off'
  })

  // 4. A damaged file is set aside and replaced with the newest good copy,
  //    and is not copied into the new snapshot as if it were good.
  writeFileSync(settings, '{"theme":"mt3k","audioPreset":"off"')
  const repaired = runStartupDataBackup(root, day(2))
  assert.deepEqual(repaired.restored, [{ file: 'orbit-settings.json', snapshot: '2026-12-01' }])
  assert.deepEqual(read(settings), { theme: 'mt3k', audioPreset: 'off' })
  assert.equal(readdirSync(root).filter((name) => name.startsWith('orbit-settings.json.damaged-')).length, 1)
  assert.equal(repaired.snapshot, '2026-12-02')
  assert.deepEqual(read(library), { games: [1, 2, 3] })

  // 5. An empty (zero byte) file counts as damaged; the newest snapshot holding a
  //    good copy wins even when a newer snapshot lacks the file.
  mkdirSync(join(root, 'backups', '2026-12-03'))
  writeFileSync(join(root, 'backups', '2026-12-03', 'orbit-settings.json'), '{"theme":"mt3k"}')
  writeFileSync(library, '')
  const emptyFile = runStartupDataBackup(root, day(3))
  assert.deepEqual(emptyFile.restored, [{ file: 'orbit-library-v2.json', snapshot: '2026-12-02' }])
  assert.deepEqual(read(library), { games: [1, 2, 3] })

  // 6. Damaged with no copy anywhere: set aside so the launcher starts with defaults.
  writeFileSync(join(root, 'launch-profiles.json'), 'not json')
  const noCopy = runStartupDataBackup(root, day(3))
  assert.deepEqual(noCopy.setAside, ['launch-profiles.json'])
  assert.equal(existsSync(join(root, 'launch-profiles.json')), false)

  // 7. Rotation keeps the newest snapshots only and never touches other folders.
  mkdirSync(join(root, 'backups', 'keep-me'))
  for (let n = 4; n <= 12; n += 1) runStartupDataBackup(root, day(n))
  const names = readdirSync(join(root, 'backups')).sort()
  assert.deepEqual(
    names.filter(isDataBackupSnapshotName),
    ['06', '07', '08', '09', '10', '11', '12'].map((d) => `2026-12-${d}`)
  )
  assert.ok(names.includes('keep-me'))
  assert.equal(names.some((name) => name.startsWith('.staging-')), false)

  // 8. The backup never throws: a backups path that is a file is reported.
  const blocked = mkdtempSync(join(tmpdir(), 'mt3k-data-backup-blocked-'))
  try {
    writeFileSync(join(blocked, 'orbit-settings.json'), '{}')
    writeFileSync(join(blocked, 'backups'), 'in the way')
    const report = runStartupDataBackup(blocked, day(1))
    assert.equal(report.snapshot, undefined)
    assert.equal(report.errors.length, 1)
    assert.deepEqual(read(join(blocked, 'orbit-settings.json')), {})
  } finally {
    rmSync(blocked, { recursive: true, force: true })
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}

// Cross-review round: failures injected into the real function through its file system seam.
const withFs = (overrides: Partial<DataBackupFs>): DataBackupFs => ({ ...nodeFs, ...overrides })
const failure = (code: string): Error => Object.assign(new Error(code), { code })
const scratch = (name: string): string => mkdtempSync(join(tmpdir(), `mt3k-data-backup-${name}-`))
const seed = (dir: string, snapshotDay: string, content: string): void => {
  mkdirSync(join(dir, 'backups', snapshotDay), { recursive: true })
  writeFileSync(join(dir, 'backups', snapshotDay, 'orbit-settings.json'), content)
}
/** The prepared copy cannot be put in place; `before` runs at the moment it is attempted. */
const failingPublish = (before: () => void): Partial<DataBackupFs> => ({
  linkSync: ((from: nodeFs.PathLike, to: nodeFs.PathLike) => {
    if (!String(from).includes('.restore-')) return nodeFs.linkSync(from, to)
    before()
    throw failure('EBUSY')
  }) as typeof nodeFs.linkSync,
  copyFileSync: ((from: nodeFs.PathLike, to: nodeFs.PathLike, mode?: number) => {
    if (String(from).includes('.restore-')) throw failure('EBUSY')
    nodeFs.copyFileSync(from, to, mode)
  }) as typeof nodeFs.copyFileSync
})
const cases: (() => void)[] = [
  // 9. A file that cannot be read is not a damaged file: it stays where it is.
  () => {
    const dir = scratch('unreadable')
    const live = join(dir, 'orbit-settings.json')
    writeFileSync(live, '{"v":2}')
    seed(dir, '2026-12-01', '{"v":1}')
    const report = runStartupDataBackup(dir, day(2), withFs({
      readFileSync: ((path: nodeFs.PathOrFileDescriptor, options?: unknown) => {
        if (path === live) throw failure('EACCES')
        return nodeFs.readFileSync(path, options as 'utf8')
      }) as typeof nodeFs.readFileSync
    }))
    assert.deepEqual(report.restored, [])
    assert.deepEqual(report.setAside, [])
    assert.deepEqual(read(live), { v: 2 }, 'a locked or denied file is left untouched')
    assert.equal(readdirSync(dir).some((name) => name.includes('.damaged-')), false)
    assert.ok(report.errors.some((line) => line.startsWith('orbit-settings.json:')))
    rmSync(dir, { recursive: true, force: true })
  },
  // 10. A file caught half written (invalid, then different on the second read) is not moved.
  () => {
    const dir = scratch('half-written')
    const live = join(dir, 'orbit-settings.json')
    writeFileSync(live, '{"v":2}')
    seed(dir, '2026-12-01', '{"v":1}')
    let reads = 0
    const report = runStartupDataBackup(dir, day(2), withFs({
      readFileSync: ((path: nodeFs.PathOrFileDescriptor, options?: unknown) => {
        if (path === live && (reads += 1) === 1) return '{"v":'
        return nodeFs.readFileSync(path, options as 'utf8')
      }) as typeof nodeFs.readFileSync
    }))
    assert.deepEqual(report.restored, [])
    assert.deepEqual(read(live), { v: 2 })
    rmSync(dir, { recursive: true, force: true })
  },
  // 11. If the restored copy cannot be put in place, the original goes back and the next start retries.
  () => {
    const dir = scratch('rename-fails')
    const live = join(dir, 'orbit-settings.json')
    writeFileSync(live, 'broken')
    seed(dir, '2026-12-01', '{"v":1}')
    const failed = runStartupDataBackup(dir, day(2), withFs(failingPublish(() => undefined)))
    assert.deepEqual(failed.restored, [])
    assert.equal(failed.errors.length, 1)
    assert.equal(readFileSync(live, 'utf8'), 'broken', 'the original is back in place, not missing')
    assert.equal(readdirSync(dir).some((name) => name.includes('.restore-')), false, 'no staged copy is left behind')
    const retried = runStartupDataBackup(dir, day(2))
    assert.deepEqual(retried.restored, [{ file: 'orbit-settings.json', snapshot: '2026-12-01' }])
    assert.deepEqual(read(live), { v: 1 })
    rmSync(dir, { recursive: true, force: true })
  },
  // 12. Two repairs in the same millisecond and process never replace an earlier set-aside file.
  () => {
    const dir = scratch('collision')
    const live = join(dir, 'orbit-settings.json')
    seed(dir, '2026-12-01', '{"v":1}')
    writeFileSync(live, 'broken-one')
    runStartupDataBackup(dir, day(2), nodeFs, 77)
    writeFileSync(live, 'broken-two')
    runStartupDataBackup(dir, day(2), nodeFs, 77)
    const aside = readdirSync(dir).filter((name) => name.includes('.damaged-')).map((name) => readFileSync(join(dir, name), 'utf8'))
    assert.deepEqual(aside.sort(), ['broken-one', 'broken-two'])
    rmSync(dir, { recursive: true, force: true })
  },
  // 13. Pruning keeps the newest good copy of every file, however old its snapshot is.
  () => {
    const dir = scratch('prune-protect')
    writeFileSync(join(dir, 'orbit-settings.json'), '{"v":9}')
    mkdirSync(join(dir, 'backups', '2026-11-20'), { recursive: true })
    writeFileSync(join(dir, 'backups', '2026-11-20', 'orbit-library-v2.json'), '{"games":[1]}')
    for (let n = 1; n <= 9; n += 1) runStartupDataBackup(dir, day(n))
    const kept = readdirSync(join(dir, 'backups')).sort()
    assert.ok(kept.includes('2026-11-20'), 'the only snapshot holding the library survives')
    assert.equal(kept.length, DATA_BACKUP_KEEP + 1)
    rmSync(dir, { recursive: true, force: true })
  },
  // 14. A run that could not write today's snapshot deletes nothing.
  () => {
    const dir = scratch('no-prune')
    writeFileSync(join(dir, 'orbit-settings.json'), '{"v":9}')
    for (let n = 1; n <= 8; n += 1) seed(dir, `2026-11-${String(n).padStart(2, '0')}`, '{"v":1}')
    const report = runStartupDataBackup(dir, day(2), withFs({
      mkdirSync: (() => { throw failure('ENOSPC') }) as unknown as typeof nodeFs.mkdirSync
    }))
    assert.equal(report.snapshot, undefined)
    assert.deepEqual(report.pruned, [])
    assert.equal(readdirSync(join(dir, 'backups')).length, 8)
    rmSync(dir, { recursive: true, force: true })
  },
  // 15. Nothing is written or deleted through a backups folder that is a link.
  () => {
    const dir = scratch('linked')
    const outside = scratch('outside')
    for (let n = 1; n <= 9; n += 1) mkdirSync(join(outside, `2026-11-0${n}`))
    writeFileSync(join(dir, 'orbit-settings.json'), '{"v":9}')
    symlinkSync(outside, join(dir, 'backups'), 'junction')
    const report = runStartupDataBackup(dir, day(2))
    assert.equal(report.snapshot, undefined)
    assert.deepEqual(report.pruned, [])
    assert.equal(readdirSync(outside).length, 9, 'the folder behind the link is untouched')
    assert.equal(report.errors.length, 1)
    rmSync(dir, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  },
  // 16. A copy that does not read back good is not published as part of a snapshot.
  () => {
    const dir = scratch('bad-copy')
    writeFileSync(join(dir, 'orbit-settings.json'), '{"v":9}')
    writeFileSync(join(dir, 'orbit-library-v2.json'), '{"games":[1]}')
    const report = runStartupDataBackup(dir, day(2), withFs({
      copyFileSync: ((from: nodeFs.PathLike, to: nodeFs.PathLike) => {
        if (String(to).endsWith('orbit-library-v2.json')) nodeFs.writeFileSync(to, '{"games":')
        else nodeFs.copyFileSync(from, to)
      }) as typeof nodeFs.copyFileSync
    }))
    assert.equal(report.snapshot, '2026-12-02')
    assert.deepEqual(readdirSync(join(dir, 'backups', '2026-12-02')), ['orbit-settings.json'])
    rmSync(dir, { recursive: true, force: true })
  },
  // 17. With no copy to restore, a file that became good while copies were searched is not set aside.
  () => {
    const dir = scratch('healed')
    const live = join(dir, 'orbit-settings.json')
    writeFileSync(live, 'broken')
    mkdirSync(join(dir, 'backups', '2026-12-01'), { recursive: true })
    const report = runStartupDataBackup(dir, day(2), withFs({
      readdirSync: ((path: nodeFs.PathLike, options?: unknown) => {
        if (String(path).endsWith('backups')) nodeFs.writeFileSync(live, '{"new":2}')
        return nodeFs.readdirSync(path, options as undefined)
      }) as typeof nodeFs.readdirSync
    }))
    assert.deepEqual(report.setAside, [])
    assert.deepEqual(read(live), { new: 2 }, 'the file a writer just published stays in place')
    rmSync(dir, { recursive: true, force: true })
  },
  // 18. A snapshot whose copy cannot be read right now may be the only good one: it is not pruned.
  () => {
    const dir = scratch('prune-unreadable')
    writeFileSync(join(dir, 'orbit-settings.json'), '{"v":9}')
    const only = join(dir, 'backups', '2026-11-20', 'orbit-library-v2.json')
    mkdirSync(join(dir, 'backups', '2026-11-20'), { recursive: true })
    writeFileSync(only, '{"games":[1]}')
    for (let n = 1; n <= 7; n += 1) runStartupDataBackup(dir, day(n))
    const report = runStartupDataBackup(dir, day(8), withFs({
      readFileSync: ((path: nodeFs.PathOrFileDescriptor, options?: unknown) => {
        if (path === only) throw failure('EBUSY')
        return nodeFs.readFileSync(path, options as 'utf8')
      }) as typeof nodeFs.readFileSync
    }))
    assert.equal(existsSync(only), true, 'the copy that could not be read is still there')
    assert.equal(report.pruned.includes('2026-11-20'), false)
    rmSync(dir, { recursive: true, force: true })
  },
  // 19. A start with nothing good to copy deletes nothing.
  () => {
    const dir = scratch('nothing-to-copy')
    for (let n = 1; n <= 9; n += 1) seed(dir, `2026-11-0${n}`, '{"v":1}')
    const report = runStartupDataBackup(dir, day(2))
    assert.equal(report.snapshot, undefined)
    assert.deepEqual(report.pruned, [])
    assert.equal(readdirSync(join(dir, 'backups')).length, 9)
    rmSync(dir, { recursive: true, force: true })
  },
  // 20. The usual start, with nothing to prune, reads no snapshot at all.
  () => {
    const dir = scratch('no-reads')
    writeFileSync(join(dir, 'orbit-settings.json'), '{"v":9}')
    for (let n = 1; n <= 7; n += 1) runStartupDataBackup(dir, day(n))
    let snapshotReads = 0
    runStartupDataBackup(dir, day(7), withFs({
      readFileSync: ((path: nodeFs.PathOrFileDescriptor, options?: unknown) => {
        if (String(path).includes('backups')) snapshotReads += 1
        return nodeFs.readFileSync(path, options as 'utf8')
      }) as typeof nodeFs.readFileSync
    }))
    assert.equal(snapshotReads, 0)
    rmSync(dir, { recursive: true, force: true })
  },
  // 21. A dated folder that is a link is neither a restore source nor pruned.
  () => {
    const dir = scratch('linked-day')
    const outside = scratch('outside-day')
    const live = join(dir, 'orbit-settings.json')
    writeFileSync(join(outside, 'orbit-settings.json'), '{"foreign":true}')
    mkdirSync(join(dir, 'backups'))
    symlinkSync(outside, join(dir, 'backups', '2026-12-01'), 'junction')
    writeFileSync(live, 'broken')
    const report = runStartupDataBackup(dir, day(2))
    assert.deepEqual(report.restored, [])
    assert.deepEqual(report.setAside, ['orbit-settings.json'])
    assert.equal(existsSync(join(outside, 'orbit-settings.json')), true)
    rmSync(dir, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  },
  // 22. A dated folder that cannot be inspected right now is not "no copy": the file is not moved,
  //     and the next start restores it.
  () => {
    const dir = scratch('lstat-busy')
    const live = join(dir, 'orbit-settings.json')
    writeFileSync(live, 'broken')
    seed(dir, '2026-12-01', '{"v":1}')
    const busy = join(dir, 'backups', '2026-12-01')
    const report = runStartupDataBackup(dir, day(2), withFs({
      lstatSync: ((path: nodeFs.PathLike, options?: unknown) => {
        if (path === busy) throw failure('EBUSY')
        return nodeFs.lstatSync(path, options as undefined)
      }) as typeof nodeFs.lstatSync
    }))
    assert.deepEqual(report.restored, [])
    assert.deepEqual(report.setAside, [])
    assert.equal(readFileSync(live, 'utf8'), 'broken', 'the file is still in place')
    assert.equal(report.errors.length, 1)
    assert.deepEqual(runStartupDataBackup(dir, day(2)).restored, [{ file: 'orbit-settings.json', snapshot: '2026-12-01' }])
    rmSync(dir, { recursive: true, force: true })
  },
  // 23. A newer copy that cannot be read is not skipped in favour of an older one.
  () => {
    const dir = scratch('newer-unreadable')
    const live = join(dir, 'orbit-settings.json')
    writeFileSync(live, 'broken')
    seed(dir, '2026-11-30', '{"v":1}')
    seed(dir, '2026-12-01', '{"v":2}')
    const newer = join(dir, 'backups', '2026-12-01', 'orbit-settings.json')
    const report = runStartupDataBackup(dir, day(2), withFs({
      readFileSync: ((path: nodeFs.PathOrFileDescriptor, options?: unknown) => {
        if (path === newer) throw failure('EBUSY')
        return nodeFs.readFileSync(path, options as 'utf8')
      }) as typeof nodeFs.readFileSync
    }))
    assert.deepEqual(report.restored, [])
    assert.equal(readFileSync(live, 'utf8'), 'broken')
    rmSync(dir, { recursive: true, force: true })
  },
  // 24. A writer that publishes a good file at the very moment of the move gets its file back.
  () => {
    for (const withCopy of [false, true]) {
      const dir = scratch('race-at-rename')
      const live = join(dir, 'orbit-settings.json')
      writeFileSync(live, 'broken')
      if (withCopy) seed(dir, '2026-12-01', '{"v":1}')
      else mkdirSync(join(dir, 'backups'))
      let raced = false
      const report = runStartupDataBackup(dir, day(2), withFs({
        renameSync: ((from: nodeFs.PathLike, to: nodeFs.PathLike) => {
          if (from === live && !raced) {
            raced = true
            nodeFs.writeFileSync(live, '{"new":2}')
          }
          nodeFs.renameSync(from, to)
        }) as typeof nodeFs.renameSync
      }))
      assert.deepEqual(report.setAside, [])
      assert.deepEqual(report.restored, [])
      assert.deepEqual(read(live), { new: 2 }, 'the file the writer published is live again')
      rmSync(dir, { recursive: true, force: true })
    }
  },
  // 25. A file another writer publishes after the damaged one moved is never replaced:
  //     not by the restored copy, and not by putting the damaged original back.
  () => {
    const dir = scratch('published-after')
    const live = join(dir, 'orbit-settings.json')
    writeFileSync(live, 'broken')
    seed(dir, '2026-12-01', '{"v":1}')
    const report = runStartupDataBackup(dir, day(2), withFs({
      linkSync: ((from: nodeFs.PathLike, to: nodeFs.PathLike) => {
        if (String(from).includes('.restore-')) nodeFs.writeFileSync(live, '{"v":3}')
        nodeFs.linkSync(from, to)
      }) as typeof nodeFs.linkSync
    }))
    assert.deepEqual(read(live), { v: 3 }, 'the restored copy does not replace it')
    assert.deepEqual(report.restored, [])
    assert.deepEqual(report.setAside, ['orbit-settings.json'])
    rmSync(dir, { recursive: true, force: true })

    const second = scratch('published-after-failure')
    const liveSecond = join(second, 'orbit-settings.json')
    writeFileSync(liveSecond, 'broken')
    seed(second, '2026-12-01', '{"v":1}')
    const failed = runStartupDataBackup(second, day(2), withFs(failingPublish(() => writeFileSync(liveSecond, '{"v":3}'))))
    assert.deepEqual(read(liveSecond), { v: 3 }, 'the damaged original does not replace it')
    assert.equal(failed.errors.length, 1)
    assert.equal(readdirSync(second).some((name) => name.includes('.damaged-')), true, 'the damaged file is kept aside')
    rmSync(second, { recursive: true, force: true })
  },
  // 26. Where hard links are not supported the copy is still published, and still never over a file.
  () => {
    const dir = scratch('no-links')
    const live = join(dir, 'orbit-settings.json')
    writeFileSync(live, 'broken')
    seed(dir, '2026-12-01', '{"v":1}')
    const report = runStartupDataBackup(dir, day(2), withFs({
      linkSync: (() => { throw failure('EPERM') }) as unknown as typeof nodeFs.linkSync
    }))
    assert.deepEqual(report.restored, [{ file: 'orbit-settings.json', snapshot: '2026-12-01' }])
    assert.deepEqual(read(live), { v: 1 })
    assert.equal(readdirSync(dir).some((name) => name.includes('.restore-')), false)
    rmSync(dir, { recursive: true, force: true })
  },
  // 27. A set-aside file that cannot be checked goes back, and the report says why nothing was repaired.
  () => {
    const dir = scratch('aside-unreadable')
    const live = join(dir, 'orbit-settings.json')
    writeFileSync(live, 'broken')
    seed(dir, '2026-12-01', '{"v":1}')
    const report = runStartupDataBackup(dir, day(2), withFs({
      readFileSync: ((path: nodeFs.PathOrFileDescriptor, options?: unknown) => {
        if (String(path).includes('.damaged-')) throw failure('EBUSY')
        return nodeFs.readFileSync(path, options as 'utf8')
      }) as typeof nodeFs.readFileSync
    }))
    assert.equal(readFileSync(live, 'utf8'), 'broken')
    assert.equal(report.errors.length, 1)
    rmSync(dir, { recursive: true, force: true })
  }
]
for (const run of cases) run()

// 28. The backup runs in the process that owns the single-instance lock, before the launcher opens,
//     for every way that process can be started (the background agent included).
const mainDir = join(dirname(fileURLToPath(import.meta.url)), '../src/main')
const index = readFileSync(join(mainDir, 'index.ts'), 'utf8')
const lockAt = index.indexOf('app.requestSingleInstanceLock()')
const backupAt = index.indexOf('runStartupDataBackupAfterLock()', lockAt)
const uiAt = index.indexOf('.then(startOrbitUi)', lockAt)
assert.ok(lockAt > 0 && backupAt > lockAt && uiAt > backupAt, 'lock, then backup, then the launcher')
assert.doesNotMatch(readFileSync(join(mainDir, 'dataBackupStartup.ts'), 'utf8'), /ORBIT_AGENT/u)

// 29. No module that index.ts loads at import time opens a store: stores open after the backup.
const visited = new Set<string>()
const storeModules: string[] = []
const resolveImport = (from: string, spec: string): string | undefined => {
  const base = spec.startsWith('@shared/') ? join(mainDir, '../shared', spec.slice(8)) : spec.startsWith('.') ? join(dirname(from), spec) : undefined
  return base === undefined ? undefined : ['.ts', '.tsx', '/index.ts'].map((ext) => base + ext).find((path) => existsSync(path))
}
const visit = (path: string): void => {
  if (visited.has(path)) return
  visited.add(path)
  const source = readFileSync(path, 'utf8')
  if (/electron-store|new (?:Store|Conf)\b/u.test(source)) storeModules.push(path)
  // Import lists may span several lines; type-only imports load nothing.
  for (const match of source.matchAll(/^(?:import|export)\s(?!type\b)[^'";]*?from\s+['"]([^'"]+)['"]|^import\s+['"]([^'"]+)['"]/gmu)) {
    const next = resolveImport(path, match[1] ?? match[2])
    if (next) visit(next)
  }
}
visit(join(mainDir, 'index.ts'))
assert.ok(visited.size > 5, 'the import walk found the startup modules')
assert.ok([...visited].some((path) => path.endsWith('orbitServiceProtocol.ts')), 'multi-line imports are followed')
assert.deepEqual(storeModules, [], 'a store module is loaded before the backup runs')

console.log('verify-data-backup: ok')
