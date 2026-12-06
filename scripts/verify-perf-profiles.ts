import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  FPS_LIMIT_MAX,
  FPS_LIMIT_MIN,
  FPS_LIMIT_PRESETS,
  POWER_OVERLAY_GUIDS,
  WINDOWS_BALANCED_SCHEME_GUID,
  detectExternalGpu,
  detectExternalPowerManager,
  detectPerformanceContext,
  guidToWindowsBytes,
  hasAnyPerformanceProfile,
  isNoopPerformanceProfile,
  isPerformanceProfile,
  isPerformanceRestoreJournal,
  isRestoreJournal,
  isValidFpsLimit,
  normalizeRtssDirectoryCandidate,
  parsePowerCfgActiveScheme,
  parseRtssProfileLimit,
  patchRtssProfileLimit,
  powerPresetFromOverlayGuid,
  sanitizeRtssExeName,
  selectPerformanceProfile,
  windowsBytesToGuid,
  type DisplaySnapshot,
  type LaunchProfileEvent,
  type RestoreJournal,
  type RtssRestoreEntry,
  type VideoAdapterInfo
} from '../src/shared/launchProfilePolicy.ts'
import {
  clearRestoreJournal,
  readRestoreJournal,
  writeRestoreJournal
} from '../src/main/launchProfileJournal.ts'
import { RtssReloadJournal } from '../src/main/rtssReloadJournal.ts'
import { LaunchProfileTransaction } from '../src/main/launchProfileTransaction.ts'
import {
  prepareRtssBackupAndPatch,
  restoreRtssProfileFile,
  removeRtssBackup,
  standardRtssDirectories
} from '../src/main/rtssProfileService.ts'

// 1. eGPU & context detection with real ROG Ally fixtures.
const mondoAllyEgpuAdapters: VideoAdapterInfo[] = [
  {
    name: 'AMD Radeon 890M Graphics',
    pnpDeviceId: 'PCI\\VEN_1002&DEV_150E&SUBSYS_1E831043&REV_C1\\4&1A2B3C&0&0041',
    adapterCompatibility: 'Advanced Micro Devices, Inc.',
    status: 'OK',
    configManagerErrorCode: 0
  },
  {
    name: 'NVIDIA GeForce RTX 4060',
    pnpDeviceId: 'PCI\\VEN_10DE&DEV_2882&SUBSYS_40D11458&REV_A1\\4&9F8E7D&0&0008',
    adapterCompatibility: 'NVIDIA',
    status: 'OK',
    configManagerErrorCode: 0
  }
]

const sonAllyXAdapters: VideoAdapterInfo[] = [
  {
    name: 'AMD Radeon 890M Graphics',
    pnpDeviceId: 'PCI\\VEN_1002&DEV_150E&SUBSYS_1E831043&REV_C1\\4&1A2B3C&0&0041',
    adapterCompatibility: 'Advanced Micro Devices, Inc.',
    status: 'OK',
    configManagerErrorCode: 0
  }
]

// Mondo's Ally + RTX 4060 eGPU on internal panel -> egpu
const mondoInternal = detectPerformanceContext({
  displays: [{ internal: true }],
  adapters: mondoAllyEgpuAdapters
})
assert.equal(mondoInternal.context, 'egpu')
assert.equal(mondoInternal.egpuDetected, true)
assert.equal(mondoInternal.egpuReason, 'discrete-plus-integrated')
assert.equal(mondoInternal.externalGpuName, 'NVIDIA GeForce RTX 4060')

// Mondo's Ally + RTX 4060 eGPU with external monitor -> egpu beats dock
const mondoDockedWithEgpu = detectPerformanceContext({
  displays: [{ internal: true }, { internal: false }],
  adapters: mondoAllyEgpuAdapters
})
assert.equal(mondoDockedWithEgpu.context, 'egpu')
assert.equal(mondoDockedWithEgpu.displayMode, 'docked')
assert.equal(mondoDockedWithEgpu.egpuDetected, true)

// Explicit USB4 / Thunderbolt parent bus hint -> external-bus
const usb4Egpu = detectExternalGpu([
  { ...mondoAllyEgpuAdapters[0] },
  { ...mondoAllyEgpuAdapters[1], busHint: 'USB4(TM) Host Router (Microsoft)' }
])
assert.equal(usb4Egpu.detected, true)
assert.equal(usb4Egpu.reason, 'external-bus')
assert.equal(usb4Egpu.externalGpuName, 'NVIDIA GeForce RTX 4060')

// AMD discrete eGPU (e.g. OneXGPU / GPD G1) alongside Radeon 890M iGPU -> egpu
const amdEgpu = detectPerformanceContext({
  displays: [{ internal: true }, { internal: false }],
  adapters: [
    sonAllyXAdapters[0],
    { name: 'AMD Radeon RX 7600M XT', status: 'OK', configManagerErrorCode: 0 }
  ]
})
assert.equal(amdEgpu.context, 'egpu')
assert.equal(amdEgpu.externalGpuName, 'AMD Radeon RX 7600M XT')

// Son's Ally X (iGPU only) on internal panel -> handheld
const sonHandheld = detectPerformanceContext({
  displays: [{ internal: true }],
  adapters: sonAllyXAdapters
})
assert.equal(sonHandheld.context, 'handheld')
assert.equal(sonHandheld.egpuDetected, false)
assert.equal(sonHandheld.egpuReason, 'none')

// Son's Ally X (iGPU only) connected to TV/monitor -> dock
const sonDocked = detectPerformanceContext({
  displays: [{ internal: true }, { internal: false }],
  adapters: sonAllyXAdapters
})
assert.equal(sonDocked.context, 'dock')
assert.equal(sonDocked.egpuDetected, false)

// Disconnected / errored eGPU (Code 43) must NOT classify as active eGPU
const erroredEgpu = detectPerformanceContext({
  displays: [{ internal: true }],
  adapters: [
    sonAllyXAdapters[0],
    { name: 'NVIDIA GeForce RTX 4060', status: 'Error', configManagerErrorCode: 43 }
  ]
})
assert.equal(erroredEgpu.context, 'handheld')
assert.equal(erroredEgpu.egpuDetected, false)

// Virtual display adapters alongside iGPU must be ignored
const virtualAlongside = detectPerformanceContext({
  displays: [{ internal: true }],
  adapters: [
    sonAllyXAdapters[0],
    { name: 'Parsec Virtual Display Adapter', status: 'OK', configManagerErrorCode: 0 },
    { name: 'Microsoft Basic Display Adapter', status: 'OK', configManagerErrorCode: 0 }
  ]
})
assert.equal(virtualAlongside.context, 'handheld')
assert.deepEqual(virtualAlongside.adapters, ['AMD Radeon 890M Graphics'])

// Desktop PC with only discrete GPU (no iGPU, no external bus) -> not egpu
const desktopOnlyDiscrete = detectPerformanceContext({
  displays: [{ internal: false }],
  adapters: [{ name: 'NVIDIA GeForce RTX 4060', status: 'OK', configManagerErrorCode: 0 }]
})
assert.equal(desktopOnlyDiscrete.context, 'dock')
assert.equal(desktopOnlyDiscrete.egpuDetected, false)

// 2. Windows power overlay GUID encoding/decoding (Microsoft documented GUIDs).
assert.equal(POWER_OVERLAY_GUIDS.efficiency, '961cc777-2547-4f9d-8174-7d86181b8a7a')
assert.equal(POWER_OVERLAY_GUIDS.balanced, '00000000-0000-0000-0000-000000000000')
assert.equal(POWER_OVERLAY_GUIDS.performance, 'ded574b5-45a0-4f42-8737-46345c09c238')

for (const [preset, guid] of Object.entries(POWER_OVERLAY_GUIDS)) {
  const bytes = guidToWindowsBytes(guid)
  assert.equal(bytes.length, 16)
  assert.equal(windowsBytesToGuid(bytes), guid)
  assert.equal(powerPresetFromOverlayGuid(guid), preset)
}
// Verify exact little-endian layout for Data1/Data2/Data3 on Best Performance GUID
const perfBytes = guidToWindowsBytes(POWER_OVERLAY_GUIDS.performance)
assert.deepEqual([...perfBytes.slice(0, 8)], [0xb5, 0x74, 0xd5, 0xde, 0xa0, 0x45, 0x42, 0x4f])
assert.deepEqual([...perfBytes.slice(8, 16)], [0x87, 0x37, 0x46, 0x34, 0x5c, 0x09, 0xc2, 0x38])
assert.equal(powerPresetFromOverlayGuid('11111111-2222-3333-4444-555555555555'), 'custom')
assert.throws(() => guidToWindowsBytes('not-a-guid'))

// 3. Performance profile validation & context selection.
assert.deepEqual([...FPS_LIMIT_PRESETS], [30, 40, 45, 60, 90, 120])
for (const valid of [null, FPS_LIMIT_MIN, 30, 40, 45, 60, 90, 120, 144, FPS_LIMIT_MAX]) {
  assert.equal(isValidFpsLimit(valid), true, `fps ${valid} should be valid`)
}
for (const invalid of [0, -1, 19, 241, 59.94, NaN, Infinity, '60', undefined, {}]) {
  assert.equal(isValidFpsLimit(invalid), false, `fps ${String(invalid)} should be invalid`)
}
assert.equal(isPerformanceProfile({ powerMode: 'performance', fpsLimit: 60 }), true)
assert.equal(isPerformanceProfile({ powerMode: 'unchanged', fpsLimit: null }), true)
assert.equal(isNoopPerformanceProfile({ powerMode: 'unchanged', fpsLimit: null }), true)
assert.equal(isNoopPerformanceProfile({ powerMode: 'balanced', fpsLimit: null }), false)
assert.equal(hasAnyPerformanceProfile(undefined), false)
assert.equal(hasAnyPerformanceProfile({}), false)
assert.equal(hasAnyPerformanceProfile({ handheld: { powerMode: 'unchanged', fpsLimit: null } }), false)
assert.equal(hasAnyPerformanceProfile({ egpu: { powerMode: 'performance', fpsLimit: null } }), true)
assert.equal(hasAnyPerformanceProfile({ dock: { powerMode: 'unchanged', fpsLimit: 60 } }), true)
assert.equal(isPerformanceProfile({ powerMode: 'turbo', fpsLimit: 60 }), false)
assert.equal(isPerformanceProfile({ powerMode: 'balanced', fpsLimit: 10 }), false)
assert.equal(isPerformanceProfile({ powerMode: 'balanced', fpsLimit: 60, extra: 1 }), false)

const entry = {
  handheld: { powerMode: 'efficiency' as const, fpsLimit: 40 },
  egpu: { powerMode: 'performance' as const, fpsLimit: 120 }
}
assert.deepEqual(selectPerformanceProfile(entry, 'handheld'), { powerMode: 'efficiency', fpsLimit: 40 })
assert.deepEqual(selectPerformanceProfile(entry, 'egpu'), { powerMode: 'performance', fpsLimit: 120 })
assert.equal(selectPerformanceProfile(entry, 'dock'), undefined, 'never borrow another context')
assert.equal(
  selectPerformanceProfile({ dock: { powerMode: 'unchanged', fpsLimit: null } }, 'dock'),
  undefined,
  'noop profiles are skipped'
)

// 4. RTSS pure helpers & INI patching.
assert.equal(sanitizeRtssExeName('C:\\Games\\Cyberpunk\\bin\\x64\\Cyberpunk2077.exe'), 'Cyberpunk2077.exe')
assert.equal(sanitizeRtssExeName('"game-Win64-Shipping.exe"'), 'game-Win64-Shipping.exe')
assert.equal(sanitizeRtssExeName('../evil.exe'), 'evil.exe')
assert.equal(sanitizeRtssExeName('not-an-exe.dll'), null)
assert.equal(sanitizeRtssExeName(''), null)
assert.equal(sanitizeRtssExeName('bad|name.exe'), null)

assert.equal(
  normalizeRtssDirectoryCandidate('"C:\\Program Files (x86)\\RivaTuner Statistics Server\\RTSS.exe",0'),
  'C:\\Program Files (x86)\\RivaTuner Statistics Server'
)
assert.equal(
  normalizeRtssDirectoryCandidate('C:/Program Files/RivaTuner Statistics Server/'),
  'C:\\Program Files\\RivaTuner Statistics Server'
)
assert.equal(standardRtssDirectories({ 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files' }).length, 2)

// Patch empty / new file
const freshCfg = patchRtssProfileLimit(null, 60)
assert.equal(freshCfg, '[Framerate]\r\nLimit=60\r\n')
assert.equal(parseRtssProfileLimit(freshCfg), 60)

// Patch existing [Framerate] with Limit=0 preserving other sections and keys
const existingCfg = [
  '[OSD]',
  'EnableOSD=1',
  'Limit=999',
  '[Framerate]',
  'Limit=0',
  'LimitDenominator=1',
  '[Hooking]',
  'EnableHooking=1',
  ''
].join('\r\n')
const patchedExisting = patchRtssProfileLimit(existingCfg, 45)
assert.equal(parseRtssProfileLimit(patchedExisting), 45)
assert.ok(patchedExisting.includes('[OSD]\r\nEnableOSD=1\r\nLimit=999\r\n'), 'non-Framerate sections untouched')
assert.ok(patchedExisting.includes('[Framerate]\r\nLimit=45\r\nLimitDenominator=1\r\n'))
assert.ok(patchedExisting.includes('[Hooking]\r\nEnableHooking=1\r\n'))

// Patch existing [Framerate] without Limit key
const noLimitKeyCfg = '[Framerate]\nSyncScanline0=0\n'
const insertedLimit = patchRtssProfileLimit(noLimitKeyCfg, 90)
assert.equal(parseRtssProfileLimit(insertedLimit), 90)
assert.ok(insertedLimit.includes('SyncScanline0=0'))

// Patch file with only [OSD] section (adds [Framerate])
const osdOnlyCfg = '[OSD]\r\nEnableOSD=1\r\n'
const addedSection = patchRtssProfileLimit(osdOnlyCfg, 120)
assert.equal(parseRtssProfileLimit(addedSection), 120)
assert.ok(addedSection.startsWith('[OSD]\r\nEnableOSD=1\r\n'))

// BAJO-1: input WITHOUT trailing newline keeps exact no-trailing-newline shape
assert.equal(patchRtssProfileLimit('[Framerate]\nLimit=0', 45), '[Framerate]\nLimit=45')

// 5. Real disk RTSS backup -> journal -> patch -> restore + journal validation.
const tempDir = mkdtempSync(join(tmpdir(), 'perf-profiles-'))
try {
  const rtssDir = join(tempDir, 'RTSS')
  const profilesDir = join(rtssDir, 'Profiles')
  const backupDir = join(tempDir, 'backups')
  const journalPath = join(tempDir, 'launch-profile-restore.json')
  mkdirSync(profilesDir, { recursive: true })

  // Case A: Existing RTSS profile backed up, patched, journaled, restored bit-for-bit.
  const existingProfilePath = join(profilesDir, 'Cyberpunk2077.exe.cfg')
  writeFileSync(existingProfilePath, existingCfg, 'utf8')

  const preparedA = prepareRtssBackupAndPatch({
    rtssDir,
    exeName: 'Cyberpunk2077.exe',
    limit: 60,
    backupDir
  })
  assert.equal(preparedA.entry.existed, true)
  assert.ok(preparedA.entry.backupPath && existsSync(preparedA.entry.backupPath))

  const perfJournalA: RestoreJournal = {
    version: 1,
    performance: {
      powerOverlay: {
        previousGuid: POWER_OVERLAY_GUIDS.balanced,
        appliedGuid: POWER_OVERLAY_GUIDS.performance
      },
      rtss: preparedA.entry
    }
  }
  assert.equal(isPerformanceRestoreJournal(perfJournalA.performance), true)
  assert.equal(isRestoreJournal(perfJournalA), true)
  writeRestoreJournal(journalPath, perfJournalA)
  assert.deepEqual(readRestoreJournal(journalPath), perfJournalA)

  preparedA.apply()
  assert.equal(parseRtssProfileLimit(readFileSync(existingProfilePath, 'utf8')), 60)

  restoreRtssProfileFile(preparedA.entry)
  assert.equal(readFileSync(existingProfilePath, 'utf8'), existingCfg, 'restored bit-for-bit identical')
  assert.equal(existsSync(preparedA.entry.backupPath!), false, 'backup cleaned up after restore')
  clearRestoreJournal(journalPath)
  assert.equal(readRestoreJournal(journalPath), null)

  // Case B: New RTSS profile created and deleted cleanly on restore.
  const newProfilePath = join(profilesDir, 'Hades2.exe.cfg')
  assert.equal(existsSync(newProfilePath), false)
  const preparedB = prepareRtssBackupAndPatch({
    rtssDir,
    exeName: 'Hades2.exe',
    limit: 90,
    backupDir
  })
  assert.equal(preparedB.entry.existed, false)
  assert.equal(preparedB.entry.backupPath, undefined)
  preparedB.apply()
  assert.equal(existsSync(newProfilePath), true)
  assert.equal(parseRtssProfileLimit(readFileSync(newProfilePath, 'utf8')), 90)
  restoreRtssProfileFile(preparedB.entry)
  assert.equal(existsSync(newProfilePath), false, 'newly created RTSS profile removed on restore')

  // Case C (BAJO-6): Latin-1 / Windows-1252 bytes in existing .cfg are preserved losslessly during patch & restore
  const ansiPath = join(profilesDir, 'AnsiGame.exe.cfg')
  const ansiOriginal = Buffer.from('[OSD]\r\n; caf\xe9 espa\xf1ol\r\n[Framerate]\r\nLimit=0\r\n', 'latin1')
  writeFileSync(ansiPath, ansiOriginal)
  const preparedC = prepareRtssBackupAndPatch({
    rtssDir,
    exeName: 'AnsiGame.exe',
    limit: 60,
    backupDir
  })
  preparedC.apply()
  const ansiPatched = readFileSync(ansiPath)
  assert.equal(ansiPatched.includes(Buffer.from([0x63, 0x61, 0x66, 0xe9])), true, 'non-UTF-8 byte 0xE9 preserved')
  assert.equal(ansiPatched.includes(Buffer.from([0x65, 0x73, 0x70, 0x61, 0xf1, 0x6f, 0x6c])), true, 'non-UTF-8 byte 0xF1 preserved')
  assert.equal(parseRtssProfileLimit(ansiPatched.toString('latin1')), 60)
  restoreRtssProfileFile(preparedC.entry)
  assert.deepEqual(readFileSync(ansiPath), ansiOriginal, 'ANSI file restored byte-for-byte')

  // Reject malformed performance journals.
  assert.equal(isRestoreJournal({ version: 1, performance: {} }), false)
  assert.equal(
    isRestoreJournal({
      version: 1,
      performance: { powerOverlay: { previousGuid: 'bad', appliedGuid: POWER_OVERLAY_GUIDS.performance } }
    }),
    false
  )
  assert.equal(
    isRestoreJournal({
      version: 1,
      performance: {
        rtss: {
          profilePath: existingProfilePath,
          rtssDir,
          exeName: 'bad.dll',
          existed: false,
          appliedLimit: 60
        }
      }
    }),
    false
  )
} finally {
  rmSync(tempDir, { recursive: true, force: true })
}

// 6. LaunchProfileTransaction unified display + performance + crash recovery + partial failure tests.
const panel = { width: 1920, height: 1080, refreshHz: 120 }
const tv = { width: 3840, height: 2160, refreshHz: 60 }
const prevDisplay: DisplaySnapshot = { deviceName: '\\\\.\\DISPLAY1', identity: 'MONITOR\\PANEL', profile: panel }
const nextDisplay: DisplaySnapshot = { ...prevDisplay, profile: tv }

function perfHarness() {
  let disk: RestoreJournal | null = null
  let failDisplay = false
  let failPowerRestore = false
  const appliedDisplays: DisplaySnapshot[] = []
  const powerHistory: string[] = []
  const rtssRestores: RtssRestoreEntry[] = []
  const events: LaunchProfileEvent[] = []
  const tx = new LaunchProfileTransaction({
    now: () => 0,
    read: () => disk,
    write: (j) => { disk = JSON.parse(JSON.stringify(j)) as RestoreJournal },
    clear: () => { disk = null },
    apply: (s) => {
      if (failDisplay) throw new Error('Display disconnected')
      appliedDisplays.push(s)
    },
    applyPowerOverlay: (guid) => {
      if (failPowerRestore) throw new Error('PowerSetActiveOverlayScheme failed (code 5)')
      powerHistory.push(guid)
    },
    restoreRtss: (entry) => {
      rtssRestores.push(entry)
    },
    emit: (event) => events.push(event),
    schedule: () => () => undefined
  })
  return {
    tx,
    disk: () => disk,
    setDisk: (j: RestoreJournal | null) => { disk = j },
    setFailDisplay: (v: boolean) => { failDisplay = v },
    setFailPowerRestore: (v: boolean) => { failPowerRestore = v },
    appliedDisplays,
    powerHistory,
    rtssRestores,
    events
  }
}

const sampleRtssEntry: RtssRestoreEntry = {
  profilePath: 'C:\\Program Files (x86)\\RivaTuner Statistics Server\\Profiles\\Game.exe.cfg',
  rtssDir: 'C:\\Program Files (x86)\\RivaTuner Statistics Server',
  exeName: 'Game.exe',
  existed: false,
  appliedLimit: 60
}

// 6a. Combined display + performance session -> single restore reverts all and clears disk journal.
const combined = perfHarness()
const beginPromise = combined.tx.begin(prevDisplay, nextDisplay)
const confirmEvent = combined.events.find((e) => e.kind === 'confirm')
assert.ok(confirmEvent?.kind === 'confirm')
assert.equal(combined.tx.confirm(confirmEvent.token), true)
assert.equal(await beginPromise, true)

let rtssApplied = false
const appliedRes = combined.tx.applyPerformance({
  powerOverlay: {
    previousGuid: POWER_OVERLAY_GUIDS.balanced,
    appliedGuid: POWER_OVERLAY_GUIDS.performance,
    apply: () => combined.powerHistory.push(POWER_OVERLAY_GUIDS.performance)
  },
  rtss: {
    entry: sampleRtssEntry,
    apply: () => { rtssApplied = true }
  }
})
assert.deepEqual(appliedRes, { appliedPower: true, appliedRtss: true })
assert.equal(rtssApplied, true)
assert.ok(combined.disk()?.previous && combined.disk()?.performance?.powerOverlay && combined.disk()?.performance?.rtss)
assert.equal(combined.tx.restore('all'), true)
assert.equal(combined.disk(), null)
assert.deepEqual(combined.appliedDisplays, [nextDisplay, prevDisplay])
assert.deepEqual(combined.powerHistory, [POWER_OVERLAY_GUIDS.performance, POWER_OVERLAY_GUIDS.balanced])
assert.equal(combined.rtssRestores.length, 1)

// 6b. Power API fails during apply -> warning emitted, RTSS still applied, game launches, restore cleans RTSS.
const powerFails = perfHarness()
const partialRes = powerFails.tx.applyPerformance({
  powerOverlay: {
    previousGuid: POWER_OVERLAY_GUIDS.balanced,
    appliedGuid: POWER_OVERLAY_GUIDS.performance,
    apply: () => { throw new Error('PowerSetActiveOverlayScheme failed (code 1168)') }
  },
  rtss: {
    entry: sampleRtssEntry,
    apply: () => undefined
  }
})
assert.deepEqual(partialRes, { appliedPower: false, appliedRtss: true })
assert.ok(powerFails.events.some((e) => e.kind === 'perf-warning' && e.reason === 'power-apply-failed'))
assert.equal(powerFails.disk()?.performance?.powerOverlay, undefined, 'failed power step removed from journal')
assert.ok(powerFails.disk()?.performance?.rtss, 'successful RTSS step retained in journal')
assert.equal(powerFails.tx.restore('all'), true)
assert.equal(powerFails.disk(), null)

// 6c. Crash recovery on startup restores performance-only journal even if toggle is off.
const crashRecovery = perfHarness()
crashRecovery.setDisk({
  version: 1,
  performance: {
    powerOverlay: {
      previousGuid: POWER_OVERLAY_GUIDS.efficiency,
      appliedGuid: POWER_OVERLAY_GUIDS.performance
    },
    rtss: sampleRtssEntry
  }
})
assert.equal(crashRecovery.tx.recover(), true)
assert.deepEqual(crashRecovery.powerHistory, [POWER_OVERLAY_GUIDS.efficiency])
assert.equal(crashRecovery.rtssRestores.length, 1)
assert.equal(crashRecovery.disk(), null)

// 6d. Partial restore failure: display disconnected while performance succeeds -> journal retains only display.
const partialRestore = perfHarness()
partialRestore.setDisk({
  version: 1,
  previous: prevDisplay,
  applied: nextDisplay,
  performance: {
    powerOverlay: {
      previousGuid: POWER_OVERLAY_GUIDS.balanced,
      appliedGuid: POWER_OVERLAY_GUIDS.performance
    },
    rtss: sampleRtssEntry
  }
})
partialRestore.setFailDisplay(true)
assert.equal(partialRestore.tx.recover(), false)
assert.deepEqual(partialRestore.powerHistory, [POWER_OVERLAY_GUIDS.balanced])
assert.equal(partialRestore.rtssRestores.length, 1)
assert.ok(partialRestore.disk()?.previous, 'display remains pending in journal')
assert.equal(partialRestore.disk()?.performance, undefined, 'restored performance removed from journal')

// 6e. Scoped restore when turning off ONLY performance toggle preserves display journal.
const toggleOff = perfHarness()
const p2 = toggleOff.tx.begin(prevDisplay, nextDisplay)
const c2 = toggleOff.events.find((e) => e.kind === 'confirm')
assert.ok(c2?.kind === 'confirm')
toggleOff.tx.confirm(c2.token)
await p2
toggleOff.tx.applyPerformance({
  powerOverlay: {
    previousGuid: POWER_OVERLAY_GUIDS.balanced,
    appliedGuid: POWER_OVERLAY_GUIDS.performance,
    apply: () => toggleOff.powerHistory.push(POWER_OVERLAY_GUIDS.performance)
  }
})
assert.equal(toggleOff.tx.restore('performance'), true)
assert.deepEqual(toggleOff.powerHistory, [POWER_OVERLAY_GUIDS.performance, POWER_OVERLAY_GUIDS.balanced])
assert.equal(toggleOff.tx.hasPerformanceJournal(), false)
assert.equal(toggleOff.tx.hasDisplayJournal(), true)
assert.equal(toggleOff.tx.restore('all'), true)
assert.equal(toggleOff.disk(), null)

// 6f. ALTO-1 regression: stacked performance apply after a failed restore must preserve true original previousGuid
const stacked = perfHarness()
// Game A: Balanced -> Performance
stacked.tx.applyPerformance({
  powerOverlay: {
    previousGuid: POWER_OVERLAY_GUIDS.balanced,
    appliedGuid: POWER_OVERLAY_GUIDS.performance,
    apply: () => stacked.powerHistory.push(POWER_OVERLAY_GUIDS.performance)
  }
})
// Restore fails -> journal retained with previousGuid=balanced, appliedGuid=performance
stacked.setFailPowerRestore(true)
assert.equal(stacked.tx.restore('all'), false)
assert.equal(stacked.disk()?.performance?.powerOverlay?.previousGuid, POWER_OVERLAY_GUIDS.balanced)

// Game B launches while journal is still retained: current overlay read as Performance -> Efficiency
stacked.setFailPowerRestore(false)
stacked.tx.applyPerformance({
  powerOverlay: {
    previousGuid: POWER_OVERLAY_GUIDS.performance,
    appliedGuid: POWER_OVERLAY_GUIDS.efficiency,
    apply: () => stacked.powerHistory.push(POWER_OVERLAY_GUIDS.efficiency)
  }
})
assert.equal(
  stacked.disk()?.performance?.powerOverlay?.previousGuid,
  POWER_OVERLAY_GUIDS.balanced,
  'stacked apply must preserve original previousGuid (Balanced), never overwrite with intermediate Performance'
)
assert.equal(stacked.tx.restore('all'), true)
assert.equal(
  stacked.powerHistory[stacked.powerHistory.length - 1],
  POWER_OVERLAY_GUIDS.balanced,
  'final restore must return to true original Balanced GUID'
)
assert.equal(stacked.disk(), null)

// 6g. ALTO-1 (RTSS): retained RTSS journal entry must not be clobbered by another launch
const stackedRtss = perfHarness()
stackedRtss.setDisk({
  version: 1,
  performance: { rtss: sampleRtssEntry }
})
assert.equal(stackedRtss.tx.recover(), true) // clear first to test live retained failure
const otherRtssEntry: RtssRestoreEntry = {
  ...sampleRtssEntry,
  exeName: 'OtherGame.exe',
  profilePath: 'C:\\Program Files (x86)\\RivaTuner Statistics Server\\Profiles\\OtherGame.exe.cfg'
}
stackedRtss.tx.applyPerformance({
  rtss: { entry: sampleRtssEntry, apply: () => undefined }
})
let otherApplied = false
const clobberAttempt = stackedRtss.tx.applyPerformance({
  rtss: { entry: otherRtssEntry, apply: () => { otherApplied = true } }
})
assert.equal(clobberAttempt.appliedRtss, false)
assert.equal(otherApplied, false, 'pending RTSS entry must not be clobbered')
assert.equal(stackedRtss.disk()?.performance?.rtss?.exeName, 'Game.exe')
assert.ok(stackedRtss.events.some((e) => e.kind === 'perf-warning' && e.reason === 'rtss-apply-failed'))
assert.equal(stackedRtss.tx.restore('all'), true)
assert.equal(stackedRtss.disk(), null)

// 6g-R3. Real backup preparation for the same executable after failed restore.
const repeatDir = mkdtempSync(join(tmpdir(), 'orbit-rtss-repeat-'))
try {
  const rtssDir = join(repeatDir, 'rtss')
  mkdirSync(join(rtssDir, 'Profiles'), { recursive: true })
  const cfg = join(rtssDir, 'Profiles', 'game.exe.cfg')
  const original = '[Framerate]\nLimit=0\n'
  writeFileSync(cfg, original)
  const journal = join(repeatDir, 'journal.json')
  let locked = true
  const tx = new LaunchProfileTransaction({
    read: () => readRestoreJournal(journal),
    write: (value) => writeRestoreJournal(journal, value),
    clear: () => clearRestoreJournal(journal),
    apply: () => undefined,
    restoreRtss: (entry) => {
      if (locked) throw new Error('temporary lock')
      restoreRtssProfileFile(entry)
    },
    emit: () => undefined,
    now: Date.now,
    schedule: () => () => undefined
  })
  const prepare = (limit: number) => prepareRtssBackupAndPatch({
    rtssDir, exeName: 'game.exe', limit, backupDir: join(repeatDir, 'backups')
  })
  assert.equal(tx.applyPerformance({ rtss: prepare(45) }).appliedRtss, true)
  assert.equal(tx.restore('all'), false)
  const retained = readRestoreJournal(journal)?.performance?.rtss?.backupPath
  assert.ok(retained)
  assert.equal(readFileSync(retained, 'utf8'), original)
  assert.equal(tx.applyPerformance({ rtss: prepare(60) }).appliedRtss, false)
  assert.equal(readRestoreJournal(journal)?.performance?.rtss?.backupPath, retained)
  locked = false
  assert.equal(tx.restore('all'), true)
  assert.equal(readFileSync(cfg, 'utf8'), original, 'same-exe rejected launch must preserve original FPS')
} finally {
  rmSync(repeatDir, { recursive: true, force: true })
}

// R3. Durable reload debt survives a restart and only its generation can clear it.
const reloadDir = mkdtempSync(join(tmpdir(), 'orbit-rtss-reload-'))
try {
  const marker = join(reloadDir, 'reload.json')
  const rtssDir = join(reloadDir, 'rtss')
  const debts = new RtssReloadJournal(marker)
  const first = debts.record(rtssDir)
  assert.deepEqual(new RtssReloadJournal(marker).read(), [first])
  const second = debts.record(rtssDir)
  const other = debts.record('another-install')
  debts.complete(first) // delayed successful callback from startup
  assert.deepEqual(debts.read(), [second, other])
  debts.complete(second)
  assert.deepEqual(debts.read(), [other])
  debts.complete(other)
  assert.equal(existsSync(marker), false)
  writeFileSync(marker, JSON.stringify({ rtssDir }))
  assert.deepEqual(debts.read(), [{ rtssDir, generation: 'legacy' }])
  writeFileSync(marker, 'invalid')
  assert.throws(() => debts.read())
  assert.equal(readFileSync(marker, 'utf8'), 'invalid')
  rmSync(marker)

  // Simulate death after cfg restoration but before journal clear/async reload.
  mkdirSync(join(rtssDir, 'Profiles'), { recursive: true })
  const cfg = join(rtssDir, 'Profiles', 'game.exe.cfg')
  writeFileSync(cfg, '[Framerate]\nLimit=0\n')
  const prepared = prepareRtssBackupAndPatch({
    rtssDir, exeName: 'game.exe', limit: 45, backupDir: join(reloadDir, 'backups')
  })
  const journal = join(reloadDir, 'restore.json')
  let failClear = true
  const createTx = () => new LaunchProfileTransaction({
    read: () => readRestoreJournal(journal),
    write: (value) => writeRestoreJournal(journal, value),
    clear: () => {
      if (failClear) throw new Error('simulated interruption before journal clear')
      clearRestoreJournal(journal)
    },
    apply: () => undefined,
    restoreRtss: (entry) => {
      debts.record(entry.rtssDir)
      restoreRtssProfileFile(entry, true)
    },
    cleanupRtssBackup: removeRtssBackup,
    emit: () => undefined,
    now: Date.now,
    schedule: () => () => undefined
  })
  const tx = createTx()
  assert.equal(tx.applyPerformance({ rtss: prepared }).appliedRtss, true)
  assert.equal(tx.canPrepareRtss(), false)
  assert.equal(tx.restore('all'), false)
  assert.equal(readFileSync(cfg, 'utf8'), '[Framerate]\nLimit=0\n')
  assert.ok(existsSync(prepared.entry.backupPath!))
  const outstanding = new RtssReloadJournal(marker).read()[0]
  assert.equal(outstanding.rtssDir, rtssDir)
  failClear = false
  assert.equal(createTx().recover(), true)
  assert.equal(existsSync(journal), false)
  assert.equal(existsSync(prepared.entry.backupPath!), false)
  debts.complete(outstanding)
  assert.equal(debts.read().length, 1, 'old reload cannot clear recovery debt')
  debts.complete(debts.read()[0])
  assert.equal(existsSync(marker), false)
} finally {
  rmSync(reloadDir, { recursive: true, force: true })
}

// 6h. BAJO-7: applyPerformance during pending display confirmation emits warning instead of silent skip
const duringConfirm = perfHarness()
const confirmPendingLaunch = duringConfirm.tx.begin(prevDisplay, nextDisplay)
const skipped = duringConfirm.tx.applyPerformance({
  powerOverlay: {
    previousGuid: POWER_OVERLAY_GUIDS.balanced,
    appliedGuid: POWER_OVERLAY_GUIDS.performance,
    apply: () => duringConfirm.powerHistory.push(POWER_OVERLAY_GUIDS.performance)
  }
})
assert.deepEqual(skipped, { appliedPower: false, appliedRtss: false })
assert.ok(duringConfirm.events.some((e) => e.kind === 'perf-warning' && e.reason === 'power-apply-failed'))
duringConfirm.tx.restore('all')
await confirmPendingLaunch

// 7. External power manager conflict detection (Ally X real fixtures: Winhanced, ASUS Armoury Crate, Handheld Companion).
const allyWinhancedScheme = parsePowerCfgActiveScheme(
  'Power Scheme GUID: 8b6330f7-9a1b-4c2d-8e3f-123456789abc  (Winhanced)\r\n'
)
assert.equal(allyWinhancedScheme.guid, '8b6330f7-9a1b-4c2d-8e3f-123456789abc')
assert.equal(allyWinhancedScheme.name, 'Winhanced')

const winhancedConflict = detectExternalPowerManager({
  activeSchemeGuid: allyWinhancedScheme.guid,
  activeSchemeName: allyWinhancedScheme.name,
  runningProcesses: ['explorer.exe', 'WinhancedWatchdog.exe', 'RTSS.exe']
})
assert.equal(winhancedConflict.detected, true)
assert.equal(winhancedConflict.nonBalancedPlan, true)
assert.deepEqual(winhancedConflict.managers, ['Winhanced'])

// Winhanced detected from active plan alone even without process name
const winhancedPlanOnly = detectExternalPowerManager({
  activeSchemeGuid: '8b6330f7-0000-0000-0000-000000000000',
  activeSchemeName: 'Winhanced',
  runningProcesses: ['explorer.exe']
})
assert.equal(winhancedPlanOnly.detected, true)
assert.deepEqual(winhancedPlanOnly.managers, ['Winhanced'])

// ASUS Armoury Crate (Turbo plan or service process)
const armouryConflict = detectExternalPowerManager({
  activeSchemeGuid: '6fecc5ae-f350-48a5-b669-b472cb895ccf',
  activeSchemeName: 'Turbo',
  runningProcesses: ['ArmouryCrate.Service.exe', 'ASUSOptimization.exe']
})
assert.equal(armouryConflict.detected, true)
assert.deepEqual(armouryConflict.managers, ['Armoury Crate'])

// Handheld Companion
const hcConflict = detectExternalPowerManager({
  activeSchemeGuid: WINDOWS_BALANCED_SCHEME_GUID,
  activeSchemeName: 'Balanced',
  runningProcesses: ['HandheldCompanion.exe']
})
assert.equal(hcConflict.detected, true)
assert.equal(hcConflict.nonBalancedPlan, false)
assert.deepEqual(hcConflict.managers, ['Handheld Companion'])

// Clean Windows Balanced without external power managers -> no conflict
const cleanWindows = detectExternalPowerManager({
  activeSchemeGuid: WINDOWS_BALANCED_SCHEME_GUID,
  activeSchemeName: 'Balanced',
  runningProcesses: ['explorer.exe', 'RTSS.exe', 'steam.exe']
})
assert.equal(cleanWindows.detected, false)
assert.equal(cleanWindows.nonBalancedPlan, false)
assert.deepEqual(cleanWindows.managers, [])

// Spanish locale powercfg output
const esBalanced = parsePowerCfgActiveScheme(
  'GUID de plan de energía: 381b4222-f694-41f0-9685-ff5bb260df2e  (Equilibrado)'
)
assert.equal(esBalanced.guid, WINDOWS_BALANCED_SCHEME_GUID)
assert.equal(esBalanced.name, 'Equilibrado')

console.log('Performance profiles: eGPU/context detection, power overlay GUIDs, external power conflict detection, RTSS backup/patch/restore, and unified journal recovery passed')
