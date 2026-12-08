import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DATA_BACKUP_FILES,
  DATA_BACKUP_KEEP,
  dataBackupDayKey,
  dataBackupSnapshotsToPrune,
  isDataBackupSnapshotName,
  isUsableStoreContent,
  sortDataBackupSnapshots
} from '../src/shared/dataBackupPolicy.ts'
import { runStartupDataBackup } from '../src/main/dataBackup.ts'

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

// 9. The backup runs before any store module is loaded.
const index = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
const importLines = index.split(/\r?\n/).filter((line) => line.startsWith('import '))
assert.equal(importLines[2], "import './dataBackupStartup'")
assert.match(importLines[0], /legacyUserDataPath/)

console.log('verify-data-backup: ok')
