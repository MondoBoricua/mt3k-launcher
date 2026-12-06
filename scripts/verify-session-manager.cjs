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
  function load(file, context = {}) {
    const exports = {}
    const source = readFileSync(require.resolve(file), 'utf8')
    const compiled = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022
    } })
    runInNewContext(compiled.outputText, {
      exports, Buffer, Date: class extends Date { static now() { return now } }, process: { platform: 'win32', env: {} },
      console: { warn: line => logs.push(line) },
      setTimeout: fn => setImmediate(fn), clearTimeout: clearImmediate,
      require: id => mocks[id] ?? (id.startsWith('node:') ? require(id) : {}),
      ...context
    })
    return exports
  }
  mocks['./gamePresence'] = await import('../src/main/gamePresence.ts')
  mocks['./gameLaunchDetectionPolicy'] = await import('../src/main/gameLaunchDetectionPolicy.ts')
  mocks['./processLiveness'] = { livingProcessRecords: rows => rows.slice() }
  mocks['./geforceNow/geforceNowGameActivity'].isGeForceNowGameWindow = () => false
  const { GameSessionManager } = load('../src/main/gameSessionManager.ts')
  const win = { isDestroyed: () => false, isFocused: () => true, isVisible: () => true,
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

  assert.equal(manager.openRecovery(false), true)
  assert.ok(logs.some(line => line.includes('recovery-pending-focus')))
  let stopped = false
  const late = { id: 'steam:700', appId: 700, name: 'Late', provider: 'steam', installed: true, metadata: {} }
  const second = { id: 'second', name: 'Second', provider: 'local' }
  Object.assign(manager, { sampler: { stop() { stopped = true } }, activeGame: late,
    status: { phase: 'launching', providerWait: true, startedAt: now } })
  assert.equal(manager.cancelPendingLaunch(), true)
  assert.equal(manager.getStatus().phase, 'idle', 'dismissed provider must release the session immediately')
  assert.equal(stopped, true)
  assert.notEqual(manager.activeToken, 7)
  // Exercise the real start gate and stop the second dispatch at the cancel window.
  mocks['./saveRestoreService'].isRestoreInProgress = () => false
  manager.maintainLaunchShield = () => {}
  manager.takeProviderPresenceSampler = () => ({ start() {}, stop() {},
    waitForNext: async () => ({ sequence: 1, processes: [] }) })
  manager.waitForLaunchWindow = async () => false
  await manager.start(second)
  assert.equal(manager.getStatus().gameId, second.id)
  assert.equal(manager.getStatus().phase, 'launching')
  let steamActivity = [{ appId: late.appId, processIds: [55], startedAt: now }]
  const history = []
  manager.callbacks = {
    getLibraryGames: () => [late, second],
    onGameConfirmed: game => history.push(['start', game.id]),
    onSessionCompleted: game => history.push(['end', game.id])
  }
  manager.sampler.getLatest = () => ({ sequence: 2, capturedAt: now, processes: [] })
  manager.steamActivityReader.getActiveGames = async () => steamActivity
  await manager.pollProviderPresence()
  await manager.pollProviderPresence()
  assert.deepEqual(history, [['start', late.id]], 'late external game detected once while second is launching')
  assert.equal(manager.getStatus().gameId, second.id)
  // Even if ORBIT reaches idle while the external game is alive it must not reacquire the slot.
  manager.update({ phase: 'idle' })
  await manager.pollProviderPresence()
  assert.equal(manager.getStatus().phase, 'idle')
  steamActivity = []
  await manager.pollProviderPresence()
  now += 2000
  await manager.pollProviderPresence()
  assert.deepEqual(history, [['start', late.id], ['end', late.id]])
  console.log('Provider dismissal: immediate second launch, late external start and end, foreground slot stays free.')
  mocks['./saveRestoreService'].isRestoreInProgress = () => true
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

  await verifyExitFocusGuard({ load, mocks, logs })
}

const settle = async () => {
  for (let round = 0; round < 25; round++) await new Promise(resolve => setImmediate(resolve))
}

// Deterministic timers: the guard is time based and must never depend on the host clock.
function createVirtualClock(start) {
  const timers = []
  let sequence = 0
  const clock = {
    now: start,
    setTimeout: (fn, ms = 0) => {
      const id = ++sequence
      timers.push({ id, at: clock.now + Math.max(0, Number(ms) || 0), fn })
      return id
    },
    clearTimeout: id => {
      const index = timers.findIndex(timer => timer.id === id)
      if (index >= 0) timers.splice(index, 1)
    },
    async advance(ms) {
      const end = clock.now + ms
      for (;;) {
        await settle()
        timers.sort((a, b) => a.at - b.at || a.id - b.id)
        if (!timers.length || timers[0].at > end) break
        const next = timers.shift()
        clock.now = next.at
        next.fn()
      }
      clock.now = end
      await settle()
    }
  }
  return clock
}

// A main window whose foreground can be taken by another process at a scripted time.
function createForegroundWindow(clock) {
  const state = { focused: true, visible: true, minimized: false, alwaysOnTop: false,
    foreground: 'orbit', thief: null, steals: 0, focusCalls: 0 }
  const takeForegroundIfDue = () => {
    const thief = state.thief
    if (!thief || !thief.active || thief.done || !state.focused) return
    state.focused = false
    state.foreground = thief.name
    state.steals++
    if (!thief.persistent) thief.done = true
  }
  const win = {
    isDestroyed: () => false,
    isVisible: () => state.visible,
    isMinimized: () => state.minimized,
    isFocused: () => { takeForegroundIfDue(); return state.focused },
    restore() { state.minimized = false },
    minimize() { state.minimized = true },
    show() {}, moveTop() {}, setFullScreen() {},
    setAlwaysOnTop: value => { state.alwaysOnTop = value },
    focus() { state.focusCalls++; state.focused = true; state.foreground = 'orbit' },
    getNativeWindowHandle: () => Buffer.alloc(0)
  }
  const arm = (thief, after) => {
    state.thief = thief
    clock.setTimeout(() => { thief.active = true; takeForegroundIfDue() }, after)
  }
  return { win, state, arm }
}

async function verifyExitFocusGuard({ load, mocks, logs }) {
  const probe = { state: null }
  mocks['./foregroundWindowProbe'] = {
    readForegroundProcess: async () => {
      const foreground = probe.state?.foreground
      return foreground && foreground !== 'orbit' ? { pid: 77, name: foreground } : null
    }
  }
  const game = { id: 'steam:204450', provider: 'steam', providerGameId: '204450', appId: 204450,
    name: 'Gunslinger', metadata: {} }

  async function scenario({ thief, path = 'process-exited', at = [] }) {
    const clock = createVirtualClock(1_700_000_000_000)
    const { win, state, arm } = createForegroundWindow(clock)
    probe.state = state
    const { GameSessionManager } = load('../src/main/gameSessionManager.ts', {
      Date: class extends Date { static now() { return clock.now } },
      setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout
    })
    const manager = new GameSessionManager(win)
    const startedAt = clock.now - 60_000
    Object.assign(manager, { activeToken: 4, activeGame: game, status: {
      phase: path === 'not-started' ? 'launching' : 'running', gameId: game.id, gameName: game.name,
      provider: 'steam', startedAt, detectedAt: clock.now - 20_000
    } })
    if (thief) arm({ ...thief }, thief.after)
    for (const [after, action] of at) clock.setTimeout(() => action(manager, state), after)
    const first = logs.length
    const ending = path === 'not-started'
      ? manager.fail(4, 'not started', 'not-started')
      : manager.returnToOrbit(4, game, startedAt, clock.now - 20_000, clock.now, [], new Set())
    await clock.advance(14_000)
    await ending
    const lines = logs.slice(first).filter(line => typeof line === 'string')
    return { state, lines, reclaims: lines.filter(line => line.includes('launcher-reclaimed')) }
  }
  const steam = { name: 'steamwebhelper.exe' }

  // Measured on the Ally: already-foreground on exit, then Big Picture takes the foreground seconds later.
  const late = await scenario({ thief: { ...steam, after: 3_000 } })
  assert.ok(late.lines.some(line => line.includes('launcher-restored') && line.includes('already-foreground')))
  assert.equal(late.state.steals, 1)
  assert.equal(late.state.focused, true, 'a launcher taking the foreground after the exit restore must be reclaimed')
  assert.equal(late.reclaims.length, 1)
  assert.match(late.reclaims[0], /method=native-activation attempt=1\/\d+ foreground=steamwebhelper\.exe/)
  assert.equal(late.state.alwaysOnTop, false, 'the temporary z-order shield is released when the guard ends')

  const immediate = await scenario({ thief: { ...steam, after: 50 } })
  assert.equal(immediate.state.focused, true)
  assert.equal(immediate.reclaims.length, 1)

  const notStarted = await scenario({ path: 'not-started', thief: { ...steam, after: 6_000 } })
  assert.equal(notStarted.state.focused, true, 'not-started restores and guards the launcher too')
  assert.equal(notStarted.reclaims.length, 1)

  const relaunch = await scenario({ thief: { ...steam, after: 3_000 }, at: [[2_500, manager => {
    manager.activeToken++
    manager.status = { phase: 'launching', gameId: 'next', provider: 'steam' }
  }]] })
  assert.equal(relaunch.reclaims.length, 0, 'a new launch cancels the guard')
  assert.equal(relaunch.state.focusCalls, 0)

  const expired = await scenario({ thief: { ...steam, after: 10_000 } })
  assert.equal(expired.state.steals, 1)
  assert.equal(expired.reclaims.length, 0, 'no reclaim after the guard window')
  assert.equal(expired.state.focused, false)

  const stubborn = await scenario({ thief: { ...steam, after: 3_000, persistent: true } })
  assert.equal(stubborn.reclaims.length, 3, 'reclaims are bounded')
  assert.ok(stubborn.lines.some(line => line.includes('return-guard-ended') && line.includes('reason=exhausted')))
  assert.equal(stubborn.state.alwaysOnTop, false)

  const desktop = await scenario({ thief: { name: 'explorer.exe', after: 3_000 } })
  assert.equal(desktop.state.focused, true, 'a bare desktop/taskbar foreground after the exit is reclaimed')

  const userWindow = await scenario({ thief: { name: 'chrome.exe', after: 3_000 } })
  assert.equal(userWindow.reclaims.length, 0, 'a non-launcher foreground window belongs to the user')
  assert.equal(userWindow.state.focused, false)
  assert.ok(userWindow.lines.some(line => line.includes('return-guard-ended') && line.includes('reason=yielded')))

  const tray = await scenario({ thief: { ...steam, after: 3_000 }, at: [[2_500, (_manager, state) => {
    state.visible = false
  }]] })
  assert.equal(tray.reclaims.length, 0, 'a window hidden to the tray is never brought back')
  assert.equal(tray.state.focusCalls, 0)
  console.log('Exit focus guard: late launcher reclaimed, not-started guarded, relaunch, expiry, retry limit, user window and tray respected.')
}
