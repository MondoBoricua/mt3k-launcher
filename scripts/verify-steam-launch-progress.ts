import assert from 'node:assert/strict'
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  LaunchStartupTracker,
  PROVIDER_PROGRESS_FRESH_MS,
  PROVIDER_PROGRESS_MAX_WAIT_MS
} from '../src/main/gameLaunchDetectionPolicy.ts'
import {
  INITIAL_STEAM_LAUNCH_PROGRESS,
  parseSteamLaunchLogLine,
  reduceSteamLaunchProgress,
  steamLaunchProgressAt,
  steamLaunchStage,
  steamLaunchStageForTask,
  STEAM_FOREIGN_ACTIVITY_WINDOW_MS
} from '../src/main/steam/steamLaunchProgressPolicy.ts'
import {
  IncrementalLogTail,
  MAX_PARTIAL_LINE_CHARS,
  SteamLaunchProgressMonitor,
  shouldTrackSteamLaunchProgress
} from '../src/main/steam/steamLaunchProgress.ts'

// Real lines captured on the Ally X (2026-12-06, build 0.1.4-mt3k.18). Steam
// writes local wall-clock time without a zone; the reader never parses it.
const APP_ID = 204450
const OTHER_APP_ID = 2951690
const FIXTURE = {
  exec: '[2026-12-06 09:30:31] ExecCommandLine: ""C:\\Program Files (x86)\\Steam\\steam.exe" -silent -applaunch 204450"',
  shaderManifest: '[2026-12-06 09:30:31] GameAction [AppID 204450, ActionID 1] : LaunchApp changed task to CheckShaderDepotManifest with ""',
  installScript: '[2026-12-06 09:30:31] GameAction [AppID 204450, ActionID 1] : LaunchApp changed task to RunningInstallScript with ""',
  cloud: '[2026-12-06 09:31:22] GameAction [AppID 204450, ActionID 1] : LaunchApp changed task to SynchronizingCloud with ""',
  interstitials: '[2026-12-06 09:31:22] GameAction [AppID 204450, ActionID 1] : LaunchApp changed task to ShowInterstitials with ""',
  waitingUser: '[2026-12-06 09:31:22] GameAction [AppID 204450, ActionID 1] : LaunchApp waiting for user response to ShowInterstitials ""',
  userResponded: '[2026-12-06 09:31:22] GameAction [AppID 204450, ActionID 1] : LaunchApp continues with user response ""',
  creatingProcess: '[2026-12-06 09:31:23] GameAction [AppID 204450, ActionID 1] : LaunchApp changed task to CreatingProcess with ""',
  processAdded: '[2026-12-06 09:31:23] Game process added : AppID 204450 "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Call of Juarez Gunslinger\\CoJGunslinger.exe", ProcID 3148, IsGameProcess 1',
  completed: '[2026-12-06 09:31:24] GameAction [AppID 204450, ActionID 1] : LaunchApp changed task to Completed with ""',
  startupMode: '[2026-12-06 09:29:58] CStartupModeManager::ComputeStartupMode: found registry default startup mode: 4',
  bigPicture: '[2026-12-06 09:29:58] Loaded Config for Last Resort Path for App ID 769',
  otherUpdate: '[2026-12-06 09:30:40] AppID 2951690 App update changed : Running Update,Committing,',
  otherState: '[2026-12-06 09:31:20] AppID 2951690 state changed : Fully Installed,App Running,',
  ownUpdate: '[2026-12-06 09:30:40] AppID 204450 App update changed : Running Update,Downloading,',
  ownUpdateDone: '[2026-12-06 09:31:00] AppID 204450 App update changed : None,',
  otherAppTask: '[2026-12-06 09:30:45] GameAction [AppID 2951690, ActionID 7] : LaunchApp changed task to RunningInstallScript with ""'
}

// ---- Parsing --------------------------------------------------------------
assert.deepEqual(parseSteamLaunchLogLine(FIXTURE.installScript), {
  kind: 'task', appId: APP_ID, actionId: 1, task: 'RunningInstallScript'
})
assert.deepEqual(parseSteamLaunchLogLine(FIXTURE.waitingUser), {
  kind: 'waiting-user', appId: APP_ID, actionId: 1, task: 'ShowInterstitials'
})
assert.deepEqual(parseSteamLaunchLogLine(FIXTURE.userResponded), {
  kind: 'user-responded', appId: APP_ID, actionId: 1
})
assert.deepEqual(parseSteamLaunchLogLine(FIXTURE.processAdded), { kind: 'process-added', appId: APP_ID })
assert.deepEqual(parseSteamLaunchLogLine(FIXTURE.exec), { kind: 'exec', appId: APP_ID })
assert.deepEqual(parseSteamLaunchLogLine(FIXTURE.otherUpdate), {
  kind: 'app-update', appId: OTHER_APP_ID, detail: 'Running Update,Committing,'
})
assert.deepEqual(parseSteamLaunchLogLine(FIXTURE.otherState), {
  kind: 'app-state', appId: OTHER_APP_ID, detail: 'Fully Installed,App Running,'
})
assert.equal(parseSteamLaunchLogLine(FIXTURE.bigPicture), undefined)
assert.equal(parseSteamLaunchLogLine(''), undefined)

// ---- Task -> visible stage --------------------------------------------------
const stageTable: [string, string][] = [
  ['RunningInstallScript', 'installing-components'],
  ['SynchronizingCloud', 'cloud-sync'],
  ['ProcessingShaderCache', 'updating'],
  ['DownloadingWorkshop', 'updating'],
  ['WaitingForUpdate', 'updating'],
  ['CheckShaderDepotManifest', 'launching'],
  ['ShowInterstitials', 'launching'],
  ['CreatingProcess', 'launching'],
  ['WaitingGameWindow', 'launching'],
  ['Completed', 'launching']
]
for (const [task, stage] of stageTable) assert.equal(steamLaunchStageForTask(task), stage, task)
const feed = (state: typeof INITIAL_STEAM_LAUNCH_PROGRESS, source: 'console' | 'content', lines: string[], at: number) =>
  reduceSteamLaunchProgress(state, { source, lines, appId: APP_ID, readAt: at })
assert.equal(steamLaunchStage(INITIAL_STEAM_LAUNCH_PROGRESS), 'starting')
assert.equal(steamLaunchStage(feed(INITIAL_STEAM_LAUNCH_PROGRESS, 'console', [FIXTURE.startupMode], 1)), 'starting')
assert.equal(steamLaunchStage(feed(INITIAL_STEAM_LAUNCH_PROGRESS, 'content', [FIXTURE.ownUpdate], 1)), 'updating')
assert.equal(steamLaunchStage(feed(feed(INITIAL_STEAM_LAUNCH_PROGRESS, 'content', [FIXTURE.ownUpdate], 1), 'content', [FIXTURE.ownUpdateDone], 2)), 'starting')
assert.equal(steamLaunchStage(feed(INITIAL_STEAM_LAUNCH_PROGRESS, 'console', [FIXTURE.installScript], 1)), 'installing-components')
assert.equal(steamLaunchStage(feed(INITIAL_STEAM_LAUNCH_PROGRESS, 'console', [FIXTURE.cloud], 1)), 'cloud-sync')
const waiting = feed(INITIAL_STEAM_LAUNCH_PROGRESS, 'console', [FIXTURE.interstitials, FIXTURE.waitingUser], 1)
assert.equal(steamLaunchStage(waiting), 'waiting-user')
assert.equal(steamLaunchStage(feed(waiting, 'console', [FIXTURE.userResponded], 2)), 'launching')
// Another app's GameAction never becomes ours.
const foreign = feed(INITIAL_STEAM_LAUNCH_PROGRESS, 'console', [FIXTURE.otherAppTask], 1)
assert.equal(foreign.task, undefined)
assert.equal(foreign.lastAppActivityAt, undefined)
// The reducer never mutates its input.
const frozen = Object.freeze({ ...INITIAL_STEAM_LAUNCH_PROGRESS })
feed(frozen, 'console', [FIXTURE.installScript, FIXTURE.waitingUser], 1)

// ---- Progress freshness -----------------------------------------------------
const T0 = 1_000_000
{
  // Unrelated client chatter counts only during the bounded client-startup window.
  const chatter = feed(INITIAL_STEAM_LAUNCH_PROGRESS, 'console', [FIXTURE.bigPicture], T0 + 10_000)
  assert.equal(steamLaunchProgressAt(chatter, { startedAt: T0, now: T0 + 10_000 }), T0 + 10_000)
  const lateChatter = feed(INITIAL_STEAM_LAUNCH_PROGRESS, 'console', [FIXTURE.bigPicture], T0 + 200_000)
  // Late chatter is capped at the end of the client-startup window.
  assert.equal(steamLaunchProgressAt(lateChatter, { startedAt: T0, now: T0 + 200_000 }), T0 + 120_000)
  // Another app updating blocks our launch only once our launch action exists.
  const otherOnly = feed(INITIAL_STEAM_LAUNCH_PROGRESS, 'content', [FIXTURE.otherUpdate], T0 + 200_000)
  assert.equal(steamLaunchProgressAt(otherOnly, { startedAt: T0, now: T0 + 200_000 }), T0 + 120_000)
  const blocked = feed(feed(INITIAL_STEAM_LAUNCH_PROGRESS, 'console', [FIXTURE.installScript], T0 + 150_000), 'content', [FIXTURE.otherUpdate], T0 + 200_000)
  assert.equal(steamLaunchProgressAt(blocked, { startedAt: T0, now: T0 + 200_000 }), T0 + 200_000)
  // A user prompt keeps the launch alive without new lines (bounded by the tracker cap).
  const prompt = feed(INITIAL_STEAM_LAUNCH_PROGRESS, 'console', [FIXTURE.waitingUser], T0 + 5_000)
  assert.equal(steamLaunchProgressAt(prompt, { startedAt: T0, now: T0 + 400_000 }), T0 + 400_000)
  // A failed action stops every extension.
  const failed = feed(prompt, 'console', ['[2026-12-06 09:31:22] GameAction [AppID 204450, ActionID 1] : LaunchApp changed task to Failed with "k_EAppLaunchFailed"'], T0 + 6_000)
  assert.equal(steamLaunchStage(failed), 'launching')
  assert.equal(steamLaunchProgressAt(failed, { startedAt: T0, now: T0 + 6_000 }), undefined)
}

// ---- Round 2: foreign activity is short-lived; actions are correlated ---------
assert.equal(STEAM_FOREIGN_ACTIVITY_WINDOW_MS, 60_000)
{
  // Reviewer case: AppID 123 enters RunningInstallScript once, then only
  // AppID 456 downloads every second. Before round 2 this waited until 600 s.
  const OWN = 123
  const ownTask = '[2026-12-06 10:00:01] GameAction [AppID 123, ActionID 1] : LaunchApp changed task to RunningInstallScript with ""'
  const foreignDownload = '[2026-12-06 10:00:02] AppID 456 App update changed : Running Update,Downloading,'
  let state = reduceSteamLaunchProgress(INITIAL_STEAM_LAUNCH_PROGRESS, {
    source: 'console', lines: [ownTask], appId: OWN, readAt: T0 + 1_000
  })
  const tracker = new LaunchStartupTracker(T0, 'steam')
  let failedAt: number | undefined
  for (let second = 1; second <= 700 && failedAt === undefined; second += 1) {
    const now = T0 + second * 1_000
    if (second > 1) {
      state = reduceSteamLaunchProgress(state, { source: 'content', lines: [foreignDownload], appId: OWN, readAt: now })
    }
    const progressAt = steamLaunchProgressAt(state, { startedAt: T0, now })
    if (progressAt !== undefined) tracker.noteProviderProgress(progressAt)
    if (tracker.failureReason(now)) failedAt = second
  }
  assert.equal(steamLaunchStage(state), 'installing-components')
  // Foreign activity never carries the wait past 60 s after our own last
  // progress, so the deadline is 1 s + 60 s + 60 s.
  assert.equal(failedAt, 1 + (STEAM_FOREIGN_ACTIVITY_WINDOW_MS + PROVIDER_PROGRESS_FRESH_MS) / 1_000)
}
{
  const action = (id: number, rest: string) =>
    `[2026-12-06 10:00:00] GameAction [AppID 204450, ActionID ${id}] : LaunchApp ${rest}`
  // A new ActionID resets the previous action's prompt and outcome.
  const oldPrompt = feed(INITIAL_STEAM_LAUNCH_PROGRESS, 'console', [action(1, 'changed task to ShowEula with ""'), action(1, 'waiting for user response to ShowEula ""')], T0 + 1_000)
  assert.equal(steamLaunchStage(oldPrompt), 'waiting-user')
  assert.equal(oldPrompt.actionId, 1)
  const nextAction = feed(oldPrompt, 'console', [action(2, 'changed task to SynchronizingCloud with ""')], T0 + 2_000)
  assert.equal(nextAction.actionId, 2)
  assert.equal(nextAction.waitingForUser, false)
  assert.equal(steamLaunchStage(nextAction), 'cloud-sync')
  // A terminal task of the same action clears a pending prompt.
  const failedPrompt = feed(oldPrompt, 'console', [action(1, 'changed task to Failed with ""')], T0 + 3_000)
  assert.equal(failedPrompt.waitingForUser, false)
  assert.equal(steamLaunchProgressAt(failedPrompt, { startedAt: T0, now: T0 + 500_000 }), undefined)
  const completedPrompt = feed(oldPrompt, 'console', [action(1, 'changed task to Completed with ""')], T0 + 3_000)
  assert.equal(completedPrompt.waitingForUser, false)
  assert.equal(steamLaunchProgressAt(completedPrompt, { startedAt: T0, now: T0 + 500_000 }), T0 + 3_000)
  // After a terminal action, other apps' activity no longer extends anything.
  const afterTerminal = feed(completedPrompt, 'content', [FIXTURE.otherUpdate], T0 + 10_000)
  assert.equal(steamLaunchProgressAt(afterTerminal, { startedAt: T0, now: T0 + 10_000 }), T0 + 3_000)
  // A fresh launch command opens a new action scope, but retired IDs stay retired.
  const relaunched = feed(failedPrompt, 'console', [FIXTURE.exec], T0 + 4_000)
  assert.equal(relaunched.outcome, undefined)
  assert.equal(relaunched.actionId, undefined)
  assert.equal(feed(relaunched, 'console', [action(1, 'changed task to CreatingProcess with ""')], T0 + 5_000).actionId, undefined)
  assert.equal(feed(relaunched, 'console', [action(2, 'changed task to CreatingProcess with ""')], T0 + 5_000).actionId, 2)
}

// ---- Round 3: late notifications of superseded or finished actions ----------
{
  const action = (id: number, rest: string) =>
    `[2026-12-06 10:00:00] GameAction [AppID 204450, ActionID ${id}] : LaunchApp ${rest}`
  const consoleLogStart = '[2026-12-06 10:05:00] ======== Console Log Start ========'
  const replayLines = (lines: string[]) => lines.reduce(
    (state, line, index) => feed(state, 'console', [line], T0 + (index + 1) * 1_000),
    INITIAL_STEAM_LAUNCH_PROGRESS
  )

  // Reviewer probe: action 1 shows interstitials, action 2 completes, then a
  // late prompt of action 1 arrives. Before round 3 it extended to 599 s.
  const probe = replayLines([
    action(1, 'changed task to ShowInterstitials with ""'),
    action(2, 'changed task to Completed with ""'),
    action(1, 'waiting for user response to ShowInterstitials ""')
  ])
  assert.equal(probe.actionId, 2)
  assert.equal(probe.outcome, 'completed')
  assert.equal(probe.waitingForUser, false)
  assert.equal(probe.lastAppActivityAt, T0 + 2_000, 'the ignored line is not activity')
  assert.equal(steamLaunchProgressAt(probe, { startedAt: T0, now: T0 + 599_000 }), T0 + 2_000)

  // A superseded open action cannot steal the stage or answer for the current one.
  const superseded = replayLines([
    action(1, 'waiting for user response to ShowEula ""'),
    action(2, 'changed task to SynchronizingCloud with ""'),
    action(1, 'continues with user response ""'),
    action(1, 'changed task to CreatingProcess with ""'),
    action(1, 'waiting for user response to ShowEula ""')
  ])
  assert.equal(superseded.actionId, 2)
  assert.equal(superseded.waitingForUser, false)
  assert.equal(steamLaunchStage(superseded), 'cloud-sync')
  assert.equal(superseded.lastAppActivityAt, T0 + 2_000)

  // A finished action stays finished: its own late prompt is ignored too.
  const finished = replayLines([
    action(3, 'changed task to Completed with ""'),
    action(3, 'waiting for user response to ShowInterstitials ""')
  ])
  assert.equal(finished.waitingForUser, false)
  assert.equal(steamLaunchProgressAt(finished, { startedAt: T0, now: T0 + 599_000 }), T0 + 1_000)

  // The current action keeps working normally while older ones interleave.
  const interleaved = replayLines([
    action(4, 'changed task to RunningInstallScript with ""'),
    action(5, 'changed task to SynchronizingCloud with ""'),
    action(4, 'changed task to Failed with ""'),
    action(5, 'waiting for user response to ShowInterstitials ""'),
    action(4, 'continues with user response ""'),
    action(5, 'continues with user response ""'),
    action(5, 'changed task to CreatingProcess with ""')
  ])
  assert.equal(interleaved.actionId, 5)
  assert.equal(interleaved.outcome, undefined, 'a late Failed of action 4 does not fail action 5')
  assert.equal(steamLaunchStage(interleaved), 'launching')
  assert.equal(interleaved.lastAppActivityAt, T0 + 7_000)

  // A new ExecCommandLine opens a scope for a newer action; older IDs stay retired.
  const execScope = replayLines([
    action(6, 'changed task to Completed with ""'),
    FIXTURE.exec,
    action(6, 'waiting for user response to ShowInterstitials ""'),
    action(7, 'changed task to RunningInstallScript with ""')
  ])
  assert.equal(execScope.actionId, 7)
  assert.equal(execScope.waitingForUser, false)
  assert.equal(steamLaunchStage(execScope), 'installing-components')

  // A client restart renumbers actions: after "Console Log Start" ID 1 is new again.
  const restarted = replayLines([
    action(8, 'changed task to Completed with ""'),
    consoleLogStart,
    action(1, 'changed task to SynchronizingCloud with ""')
  ])
  assert.equal(restarted.actionId, 1)
  assert.equal(restarted.outcome, undefined)
  assert.equal(steamLaunchStage(restarted), 'cloud-sync')
  assert.equal(parseSteamLaunchLogLine(consoleLogStart)?.kind, 'client-restart')

  // Round 4 (reviewer probe): a new ExecCommandLine retires the current action
  // even when it never finished, so its late prompt cannot revive the wait.
  const execDuringOpenAction = replayLines([
    action(4, 'changed task to ShowInterstitials with ""'),
    FIXTURE.exec,
    action(4, 'waiting for user response to ShowInterstitials ""')
  ])
  assert.equal(execDuringOpenAction.actionId, undefined)
  assert.equal(execDuringOpenAction.retiredThrough, 4)
  assert.equal(execDuringOpenAction.waitingForUser, false)
  assert.equal(execDuringOpenAction.lastAppActivityAt, T0 + 2_000, 'the late line of action 4 is not activity')
  assert.equal(steamLaunchProgressAt(execDuringOpenAction, { startedAt: T0, now: T0 + 599_000 }), T0 + 2_000)
  // A newer action after that Exec does count.
  const newerAfterExec = feed(execDuringOpenAction, 'console', [action(5, 'changed task to RunningInstallScript with ""')], T0 + 4_000)
  assert.equal(newerAfterExec.actionId, 5)
  assert.equal(steamLaunchStage(newerAfterExec), 'installing-components')
  assert.equal(steamLaunchProgressAt(newerAfterExec, { startedAt: T0, now: T0 + 4_000 }), T0 + 4_000)
  // ...and a late line of action 4 keeps being ignored while action 5 runs.
  const lateAgain = feed(newerAfterExec, 'console', [action(4, 'waiting for user response to ShowInterstitials ""')], T0 + 5_000)
  assert.equal(lateAgain.waitingForUser, false)
  assert.equal(lateAgain.lastAppActivityAt, T0 + 4_000)
  // Only a client restart clears retired IDs.
  const afterRestart = feed(execDuringOpenAction, 'console', [consoleLogStart, action(4, 'changed task to SynchronizingCloud with ""')], T0 + 6_000)
  assert.equal(afterRestart.actionId, 4)
  assert.equal(steamLaunchStage(afterRestart), 'cloud-sync')
}

// ---- Tracker extension --------------------------------------------------------
assert.equal(PROVIDER_PROGRESS_FRESH_MS, 60_000)
assert.equal(PROVIDER_PROGRESS_MAX_WAIT_MS, 600_000)
{
  // Control: the unchanged tracker declares not-started 60 s after the hand-off.
  const control = new LaunchStartupTracker(T0, 'steam')
  assert.equal(control.failureReason(T0 + 59_999), undefined)
  assert.equal(control.failureReason(T0 + 60_000), 'not-started')

  const progressing = new LaunchStartupTracker(T0, 'steam')
  progressing.noteProviderProgress(T0 + 50_000)
  assert.equal(progressing.failureReason(T0 + 60_000), undefined)
  assert.equal(progressing.failureReason(T0 + 109_999), undefined)
  assert.equal(progressing.failureReason(T0 + 110_000), 'not-started')
  assert.equal(progressing.absoluteFailureReason(T0 + 110_000), undefined)
  // Progress never shortens the original window nor moves backwards.
  progressing.noteProviderProgress(T0 + 1_000)
  assert.equal(progressing.failureReason(T0 + 109_999), undefined)

  const capped = new LaunchStartupTracker(T0, 'steam')
  for (let at = T0; at < T0 + 20 * 60_000; at += 5_000) capped.noteProviderProgress(at)
  assert.equal(capped.failureReason(T0 + PROVIDER_PROGRESS_MAX_WAIT_MS - 1), undefined)
  assert.equal(capped.failureReason(T0 + PROVIDER_PROGRESS_MAX_WAIT_MS), 'not-started')
  assert.ok(capped.absoluteFailureReason(T0 + PROVIDER_PROGRESS_MAX_WAIT_MS + 60_000))

  // A Steam helper that vanished is still governed by the extended window.
  const helper = new LaunchStartupTracker(T0, 'steam')
  helper.noteCandidateSeen()
  helper.noteCandidateMissing(T0 + 2_000)
  helper.noteProviderProgress(T0 + 80_000)
  assert.equal(helper.failureReason(T0 + 139_999), undefined)
  assert.equal(helper.failureReason(T0 + 140_000), 'startup-ended')
}

// ---- Platform / provider gate --------------------------------------------------
assert.equal(shouldTrackSteamLaunchProgress('win32', 'steam', APP_ID), true)
assert.equal(shouldTrackSteamLaunchProgress('darwin', 'steam', APP_ID), false)
assert.equal(shouldTrackSteamLaunchProgress('win32', 'epic', APP_ID), false)
assert.equal(shouldTrackSteamLaunchProgress('win32', 'steam', undefined), false)

// ---- Incremental tail ------------------------------------------------------------
const root = mkdtempSync(join(tmpdir(), 'mt3k-steam-progress-'))
try {
  const logPath = join(root, 'tail.txt')
  const missing = new IncrementalLogTail(logPath)
  await missing.prime()
  assert.deepEqual(await missing.readNewLines(), [])
  writeFileSync(logPath, 'one\r\ntwo\r\npart')
  assert.deepEqual(await missing.readNewLines(), ['one', 'two'])
  appendFileSync(logPath, 'ial\r\n')
  assert.deepEqual(await missing.readNewLines(), ['partial'])
  assert.deepEqual(await missing.readNewLines(), [])

  // Priming skips history written before the launch.
  const primed = new IncrementalLogTail(logPath)
  await primed.prime()
  assert.deepEqual(await primed.readNewLines(), [])
  appendFileSync(logPath, 'fresh\n')
  assert.deepEqual(await primed.readNewLines(), ['fresh'])

  // Truncation restarts at the beginning of the new content.
  writeFileSync(logPath, 'new\n')
  assert.deepEqual(await primed.readNewLines(), ['new'])

  // Rotation: the file is replaced by a different, larger one.
  renameSync(logPath, join(root, 'tail.previous.txt'))
  writeFileSync(logPath, 'rotated-1\nrotated-2\nrotated-3\n')
  assert.deepEqual(await primed.readNewLines(), ['rotated-1', 'rotated-2', 'rotated-3'])

  // Multi-byte UTF-8 split across reads is decoded intact.
  const bytes = Buffer.from('Größe ✓\n', 'utf8')
  appendFileSync(logPath, bytes.subarray(0, 3))
  assert.deepEqual(await primed.readNewLines(), [])
  appendFileSync(logPath, bytes.subarray(3))
  assert.deepEqual(await primed.readNewLines(), ['Größe ✓'])

  // Deleting the file is not an error; a recreated file is read from the start.
  rmSync(logPath)
  assert.deepEqual(await primed.readNewLines(), [])
  writeFileSync(logPath, 'back\n')
  assert.deepEqual(await primed.readNewLines(), ['back'])

  // Round 2: a prime that failed (locked/unreadable log) primes on the next
  // successful access instead of replaying history as fresh lines.
  const lockedPath = join(root, 'locked.txt')
  writeFileSync(lockedPath, FIXTURE.waitingUser + '\n')
  chmodSync(lockedPath, 0o000)
  const locked = new IncrementalLogTail(lockedPath)
  await assert.rejects(locked.prime())
  await assert.rejects(locked.readNewLines())
  chmodSync(lockedPath, 0o644)
  assert.deepEqual(await locked.readNewLines(), [], 'history must not be emitted after a failed prime')
  appendFileSync(lockedPath, 'after-unlock\n')
  assert.deepEqual(await locked.readNewLines(), ['after-unlock'])

  // The carried partial line is bounded; an oversized fragment is dropped whole.
  const partialPath = join(root, 'partial.txt')
  const partialTail = new IncrementalLogTail(partialPath)
  await partialTail.prime()
  for (let chunk = 0; chunk < 5; chunk += 1) {
    appendFileSync(partialPath, 'x'.repeat(40 * 1024))
    assert.deepEqual(await partialTail.readNewLines(), [])
  }
  assert.ok(partialTail.pendingLength() <= MAX_PARTIAL_LINE_CHARS)
  appendFileSync(partialPath, 'end-of-huge-line\nnext\n')
  assert.deepEqual(await partialTail.readNewLines(), ['next'])

  // Monitor level: an unreadable log at prime cannot turn an old prompt into a 10 min wait.
  {
    const steamPath = join(root, 'locked-steam')
    mkdirSync(join(steamPath, 'logs'), { recursive: true })
    const consolePath = join(steamPath, 'logs', 'console_log.txt')
    writeFileSync(consolePath, FIXTURE.waitingUser + '\r\n')
    chmodSync(consolePath, 0o000)
    const logged: string[] = []
    const monitor = new SteamLaunchProgressMonitor(steamPath, APP_ID, T0, (line) => logged.push(line))
    await monitor.prime()
    assert.equal(logged.length, 1, 'the failed prime is reported once')
    chmodSync(consolePath, 0o644)
    const first = await monitor.poll(T0 + 1_000)
    assert.equal(first.stage, undefined)
    assert.equal(first.progressAt, undefined)
    appendFileSync(consolePath, FIXTURE.installScript + '\r\n')
    const second = await monitor.poll(T0 + 2_000)
    assert.equal(second.stage, 'installing-components')
    assert.equal(second.progressAt, T0 + 2_000)
  }

  // ---- End-to-end replay of the measured Ally X launch -----------------------
  interface Step { at: number; file: 'console' | 'content'; line: string }
  // Seconds after MT3K's hand-off (09:29:50 Ally local time).
  const measured: Step[] = [
    { at: 8, file: 'console', line: FIXTURE.startupMode },
    { at: 8, file: 'console', line: FIXTURE.bigPicture },
    { at: 20, file: 'console', line: '[2026-12-06 09:30:10] System startup time: 34.17 seconds' },
    { at: 41, file: 'console', line: FIXTURE.exec },
    { at: 41, file: 'console', line: FIXTURE.shaderManifest },
    { at: 41, file: 'console', line: FIXTURE.installScript },
    ...[50, 60, 70, 80, 90].map((at) => ({ at, file: 'content' as const, line: FIXTURE.otherUpdate })),
    { at: 92, file: 'console', line: FIXTURE.cloud },
    { at: 92, file: 'console', line: FIXTURE.interstitials },
    { at: 92, file: 'console', line: FIXTURE.waitingUser },
    { at: 92, file: 'console', line: FIXTURE.userResponded },
    { at: 93, file: 'console', line: FIXTURE.creatingProcess },
    { at: 93, file: 'console', line: FIXTURE.processAdded },
    { at: 94, file: 'console', line: FIXTURE.completed }
  ]

  async function replay(name: string, steps: Step[], gameAppearsAt: number | undefined, horizon: number) {
    const steamPath = join(root, name)
    mkdirSync(join(steamPath, 'logs'), { recursive: true })
    const consolePath = join(steamPath, 'logs', 'console_log.txt')
    const contentPath = join(steamPath, 'logs', 'content_log.txt')
    // History from an earlier Steam session must not count as progress.
    writeFileSync(consolePath, FIXTURE.installScript + '\r\n' + FIXTURE.waitingUser + '\r\n')
    writeFileSync(contentPath, FIXTURE.ownUpdate + '\r\n')
    const monitor = new SteamLaunchProgressMonitor(steamPath, APP_ID, T0)
    await monitor.prime()
    const tracker = new LaunchStartupTracker(T0, 'steam')
    const stages: string[] = []
    for (let second = 0; second <= horizon; second += 1) {
      for (const step of steps.filter(({ at }) => at === second)) {
        appendFileSync(step.file === 'console' ? consolePath : contentPath, step.line + '\r\n')
      }
      const now = T0 + second * 1_000
      if (gameAppearsAt !== undefined && second >= gameAppearsAt) return { stages, failedAt: undefined }
      const reading = await monitor.poll(now)
      if (reading.progressAt !== undefined) tracker.noteProviderProgress(reading.progressAt)
      if (reading.stage && stages.at(-1) !== reading.stage) stages.push(reading.stage)
      const failure = tracker.failureReason(now)
      if (failure) return { stages, failedAt: second, failure }
    }
    return { stages, failedAt: undefined }
  }

  // Control (old behaviour): no progress notes -> not-started at 60 s, before the game at 93 s.
  {
    const tracker = new LaunchStartupTracker(T0, 'steam')
    let failedAt: number | undefined
    for (let second = 0; second < 93 && failedAt === undefined; second += 1) {
      if (tracker.failureReason(T0 + second * 1_000)) failedAt = second
    }
    assert.equal(failedAt, 60, 'control: the 60 s Steam window expires before the game appears at 93 s')
  }

  const measuredRun = await replay('measured', measured, 93, 200)
  assert.equal(measuredRun.failedAt, undefined, 'measured launch must survive until the game process at 93 s')
  assert.deepEqual(measuredRun.stages, ['starting', 'installing-components', 'launching'])

  // Same launch without any content_log chatter: the 51 s install-script gap still fits.
  const quietRun = await replay('quiet', measured.filter(({ file }) => file === 'console'), 93, 200)
  assert.equal(quietRun.failedAt, undefined)

  // Steam goes silent after RunningInstallScript (41 s): wait expires 60 s after the last progress.
  const stalled = await replay('stalled', measured.filter(({ at }) => at <= 41), undefined, 400)
  assert.equal(stalled.failure, 'not-started')
  assert.equal(stalled.failedAt, 41 + PROVIDER_PROGRESS_FRESH_MS / 1_000)

  // Reviewer case through real files: our action stalls, another app downloads every second.
  const foreignOnly: Step[] = [{ at: 1, file: 'console', line: FIXTURE.installScript }]
  for (let at = 2; at <= 700; at += 1) foreignOnly.push({ at, file: 'content', line: FIXTURE.otherUpdate })
  const foreignRun = await replay('foreign', foreignOnly, undefined, 700)
  assert.equal(foreignRun.failure, 'not-started')
  assert.equal(foreignRun.failedAt, 1 + (STEAM_FOREIGN_ACTIVITY_WINDOW_MS + PROVIDER_PROGRESS_FRESH_MS) / 1_000)

  // Endless progress (e.g. a huge update) is bounded by the absolute cap.
  const endless: Step[] = [{ at: 1, file: 'console', line: FIXTURE.exec }]
  for (let at = 2; at <= 900; at += 10) endless.push({ at, file: 'content', line: FIXTURE.ownUpdate.replace('09:30:40', '09:40:00') })
  const endlessRun = await replay('endless', endless, undefined, 900)
  assert.equal(endlessRun.failure, 'not-started')
  assert.equal(endlessRun.failedAt, PROVIDER_PROGRESS_MAX_WAIT_MS / 1_000)
  assert.deepEqual(endlessRun.stages, ['starting', 'updating'])
  // Before Steam writes anything the splash keeps MT3K's generic text.

  // Steam waits for the user: shown as needing attention and kept alive until the cap.
  const prompt = await replay('prompt', [{ at: 30, file: 'console', line: FIXTURE.waitingUser }], undefined, 900)
  assert.deepEqual(prompt.stages, ['waiting-user'])
  assert.equal(prompt.failedAt, PROVIDER_PROGRESS_MAX_WAIT_MS / 1_000)

  // Steam not installed / no logs: identical to the old 60 s behaviour.
  const absent = new SteamLaunchProgressMonitor(join(root, 'absent'), APP_ID, T0)
  await absent.prime()
  const absentReading = await absent.poll(T0 + 1_000)
  assert.equal(absentReading.progressAt, undefined)
  assert.equal(absentReading.stage, undefined)
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log('Steam launch progress wait verified.')
