// Run the real main-process state machine with a Windows process facade. Never run native commands.
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { runInNewContext } = require('node:vm')
const ts = require('typescript')

module.exports = async function verifySessionManager(policy) {
  const logs = []
  let now = Date.now()
  let finishCommand
  const mocks = {
    '../shared/consoleSessionPolicy': policy,
    './settingsStore': { settingsStore: { store: { consoleRecoveryEnabled: true } } },
    './diagnosticLogStartup': { diagnosticLog: { write: (_level, line) => logs.push(line) } },
    './steam/steamGameActivity': { SteamGameActivityReader: class {} },
    './geforceNow/geforceNowGameActivity': { GeForceNowGameActivityReader: class {} },
    '@shared/retroArchCommands': { isRetroArchPauseSession: () => false },
    '@shared/launchProfilePolicy': { shouldRestoreLaunchProfile: () => false },
    './saveRestoreService': { isRestoreInProgress: () => true },
    './i18n': { t: key => key },
    'node:child_process': { execFile: (_exe, _args, _options, done) => { finishCommand = done } }
  }
  function load(file) {
    const exports = {}
    const source = readFileSync(require.resolve(file), 'utf8')
    const compiled = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022
    } })
    runInNewContext(compiled.outputText, {
      exports, Buffer, Date: class extends Date { static now() { return now } }, process: { platform: 'win32', env: {} },
      console: { warn: line => logs.push(line) },
      setTimeout: fn => setImmediate(fn), clearTimeout: clearImmediate,
      require: id => mocks[id] ?? (id.startsWith('node:') ? require(id) : {})
    })
    return exports
  }
  const { GameSessionManager } = load('../src/main/gameSessionManager.ts')
  const win = { isDestroyed: () => false, isFocused: () => true,
    isMinimized: () => false, setAlwaysOnTop() {} }
  const manager = new GameSessionManager(win)
  Object.assign(manager, { status: { phase: 'running' }, recoveryOpen: true,
    activeToken: 7, closeRoot: { pid: 32, created: 1700 } })
  const attempt = manager.closeOwnedGame(7)
  assert.equal(await manager.closeOwnedGame(7), false, 'block concurrent close')
  finishCommand(null)
  assert.equal(await attempt, true)
  const retry = manager.closeOwnedGame(7)
  finishCommand(null)
  assert.equal(await retry, true, 'allow retry when taskkill returned success but game is still running')
  manager.closeRoot = { pid: 40, created: 1800 }
  assert.equal(await manager.closeOwnedGame(6), false, 'stale recovery token')
  const failed = manager.closeOwnedGame(7)
  finishCommand(new Error('permission denied'))
  assert.equal(await failed, false)
  const recovered = manager.closeOwnedGame(7)
  finishCommand(null)
  assert.equal(await recovered, true, 'retry with a different owned root')

  const sampler = { stop: () => assert.fail('dispatched game lost its sampler') }
  Object.assign(manager, { sampler, status: { phase: 'launching', providerWait: true } })
  assert.equal(manager.cancelPendingLaunch(), true)
  assert.equal(manager.getStatus().phase, 'launching')
  assert.equal(manager.getStatus().waitDismissed, true)
  assert.equal(manager.sampler, sampler)
  await assert.rejects(manager.start({ id: 'second' }), /already active/)
  assert.equal(manager.openRecovery(false), true)
  assert.equal(manager.getStatus().recoveryId, 7)
  assert.ok(logs.some(line => line.includes('recovery-pending-focus')))
  const phases = []
  const rejected = new GameSessionManager(win)
  rejected.on('updated', state => phases.push([state.phase, state.failureReason]))
  await rejected.start({ id: 'fixture', name: 'Fixture', provider: 'local' })
  assert.deepEqual(phases, [['error', 'restore-in-progress'], ['idle', undefined]])
  assert.ok(logs.some(line => line.includes('launcher-restored') && line.includes('already-foreground')))

  mocks['./gameLaunchDetectionPolicy'] = await import('../src/main/gameLaunchDetectionPolicy.ts')
  const observed = new (load('../src/main/gameSessionManager.ts').GameSessionManager)(win)
  const game = { id: 'steam:5678', provider: 'steam', providerGameId: '5678', appId: 5678,
    name: 'Fixture', metadata: {} }
  Object.assign(observed, { status: { phase: 'launching', startedAt: now }, activeGame: game,
    recoveryOpen: true, steamActivityReader: { getActiveProcessIds: async () => [34, 32] } })
  const processes = [
    { ProcessId: 34, ParentProcessId: 32, StartedAt: now + 1, Name: 'fixture.exe', MainWindowHandle: 1 },
    { ProcessId: 32, ParentProcessId: 1, StartedAt: now, Name: 'parent.exe' }
  ]
  const samples = { stop() {}, waitForNext: async sequence => {
    now += 1000
    if (sequence === 4) observed.activeToken++
    return { sequence: sequence + 1, capturedAt: now, processes }
  } }
  await observed.monitor(0, game, now, samples, { sequence: 0, processes: [] }, new Set(), false)
  assert.equal(observed.runningGamePid, 34, 'visible child has the game window')
  assert.equal(observed.closeRoot?.pid, 32, 'own ancestor selected over higher-scoring child')
  assert.equal(observed.getStatus().phase, 'running')

  const events = []
  let outcomes = [false, true]
  mocks['./orbitWindow'] = { revealOrbitWindow: async () => {
    assert.ok(outcomes.length, 'unexpected foreground attempt')
    return outcomes.shift()
  } }
  mocks['../shared/ipc'] = { IPC: { retroArchPauseRequested: 'pause' } }
  const { OrbitBackgroundMode } = load('../src/main/orbitBackgroundMode.ts')
  const background = Object.create(OrbitBackgroundMode.prototype)
  Object.assign(background, {
    window: { ...win, flashFrame: () => events.push('flash'),
      webContents: { isDestroyed: () => false, send: id => events.push(id) } },
    options: { retroArchPauseEligible: () => true, onRecovery: focused => events.push(focused) },
    controller: { updateSettings: settings => events.push(settings.hardwareControlEnabled) },
    send() {}
  })
  await background.activate()
  assert.deepEqual(events.splice(0), ['pause'])
  assert.equal(outcomes.length, 0)
  outcomes = [false, false]
  background.options.retroArchPauseEligible = () => false
  await background.activate()
  assert.deepEqual(events.splice(0), ['flash', false])
  assert.ok(logs.some(line => line.includes('recovery-not-focused')))
  mocks['./settingsStore'].settingsStore.store.hardwareControlEnabled = false
  background.applyControllerSettings()
  assert.deepEqual(events, [false])
  console.log('Session manager: stale token, surviving root, new root, delayed launch, restore veto, RetroArch priority and denied foreground passed.')
}
