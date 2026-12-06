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
  function load(file, context = {}, modules = {}) {
    const exports = {}
    const source = readFileSync(require.resolve(file), 'utf8')
    const compiled = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022
    } })
    runInNewContext(compiled.outputText, {
      exports, Buffer, Date: class extends Date { static now() { return now } }, process: { platform: 'win32', env: {} },
      console: { warn: line => logs.push(line) },
      setTimeout: fn => setImmediate(fn), clearTimeout: clearImmediate,
      require: id => modules[id] ?? mocks[id] ?? (id.startsWith('node:') ? require(id) : {}),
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
    foreground: 'orbit', thief: null, steals: 0, focusCalls: 0, nativeHandle: Buffer.alloc(0) }
  const takeForegroundIfDue = () => {
    const thief = state.thief
    if (!thief || !thief.active || thief.done || !state.focused) return
    state.focused = false
    state.foreground = { pid: thief.pid ?? 77, name: thief.name, className: thief.className ?? 'SDL_app' }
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
    getNativeWindowHandle: () => state.nativeHandle
  }
  const arm = (thief, after) => {
    state.thief = thief
    clock.setTimeout(() => { thief.active = true; takeForegroundIfDue() }, after)
  }
  return { win, state, arm }
}

async function verifyExitFocusGuard({ load, mocks, logs }) {
  const probe = { state: null, clock: null, delay: 0 }
  mocks['./foregroundWindowProbe'] = {
    // Samples the owner when called and answers after probe.delay, like the real PowerShell helper.
    readForegroundProcess: () => {
      const foreground = probe.state?.foreground
      const owner = foreground && foreground !== 'orbit' ? { ...foreground } : null
      if (!probe.delay) return Promise.resolve(owner)
      return new Promise(resolve => probe.clock.setTimeout(() => resolve(owner), probe.delay))
    }
  }
  const baseGame = { id: 'steam:204450', provider: 'steam', providerGameId: '204450', appId: 204450,
    name: 'Gunslinger', metadata: {} }

  async function scenario({ thief, path = 'process-exited', at = [], provider = 'steam', probeDelay = 0, helperDelay }) {
    const clock = createVirtualClock(1_700_000_000_000)
    const { win, state, arm } = createForegroundWindow(clock)
    Object.assign(probe, { state, clock, delay: probeDelay })
    const helperScripts = []
    const modules = {}
    if (helperDelay !== undefined) {
      // A real window handle routes activation through the native helper, answered later.
      state.nativeHandle = Buffer.from([1, 0, 0, 0, 0, 0, 0, 0])
      modules['node:child_process'] = { execFile: (_exe, args, _options, done) => {
        helperScripts.push(Buffer.from(args[args.length - 1], 'base64').toString('utf16le'))
        clock.setTimeout(() => done(null, '', ''), helperDelay)
      } }
    }
    const { GameSessionManager } = load('../src/main/gameSessionManager.ts', {
      Date: class extends Date { static now() { return clock.now } },
      setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout
    }, modules)
    const manager = new GameSessionManager(win)
    const game = { ...baseGame, provider, id: `${provider}:204450` }
    const startedAt = clock.now - 60_000
    Object.assign(manager, { activeToken: 4, activeGame: game, status: {
      phase: path === 'not-started' ? 'launching' : 'running', gameId: game.id, gameName: game.name,
      provider, startedAt, detectedAt: clock.now - 20_000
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
    return { state, lines, helperScripts, reclaims: lines.filter(line => line.includes('launcher-reclaimed')) }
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

  for (const className of ['Progman', 'WorkerW']) {
    const desktop = await scenario({ thief: { name: 'explorer.exe', className, after: 3_000 } })
    assert.equal(desktop.state.focused, true, `the bare desktop (${className}) after the exit is reclaimed`)
  }
  const folder = await scenario({ thief: { name: 'explorer.exe', className: 'CabinetWClass', after: 3_000 } })
  assert.equal(folder.reclaims.length, 0, 'an Explorer folder window belongs to the user')
  assert.ok(folder.lines.some(line => line.includes('reason=yielded')))

  const foreignLauncher = await scenario({ thief: { name: 'epicgameslauncher.exe', after: 3_000 } })
  assert.equal(foreignLauncher.reclaims.length, 0, 'a launcher unrelated to the ended session is left alone')
  const ownLauncher = await scenario({ provider: 'epic', thief: { name: 'epicgameslauncher.exe', after: 3_000 } })
  assert.equal(ownLauncher.reclaims.length, 1, 'the ended session own launcher is reclaimed')
  const bigPicture = await scenario({ provider: 'xbox', thief: { name: 'steam.exe', after: 3_000 } })
  assert.equal(bigPicture.reclaims.length, 1, 'Steam Big Picture is reclaimed after any provider')

  for (const name of ['textinputhost.exe', 'tabtip.exe']) {
    const keyboard = await scenario({ thief: { name, after: 3_000 } })
    assert.equal(keyboard.reclaims.length, 0, `the virtual keyboard (${name}) is never covered`)
    assert.ok(keyboard.lines.some(line => line.includes('return-guard-ended') && line.includes('reason=expired')))
  }

  // Deferred probe/activation: every decision is re-checked after each await.
  const lateProbe = await scenario({ probeDelay: 1_500, thief: { ...steam, after: 8_000 } })
  assert.equal(lateProbe.reclaims.length, 0, 'a probe that answers after the guard window never reclaims')
  assert.equal(lateProbe.state.focusCalls, 0)
  const probeThenLaunch = await scenario({ probeDelay: 1_000, thief: { ...steam, after: 3_000 },
    at: [[3_500, manager => { manager.activeToken++; manager.status = { phase: 'launching', gameId: 'next', provider: 'steam' } }]] })
  assert.equal(probeThenLaunch.state.focusCalls, 0, 'a launch during the probe cancels the reclaim')
  const probeThenYield = await scenario({ probeDelay: 1_000, thief: { ...steam, after: 3_000 },
    at: [[3_500, manager => manager.yieldReturnFocus('open-store')]] })
  assert.equal(probeThenYield.state.focusCalls, 0, 'a yield during the probe cancels the reclaim')
  assert.ok(probeThenYield.lines.some(line => line.includes('reason=yielded') && line.includes('requested:open-store')))

  const helperOwner = await scenario({ helperDelay: 100, thief: { ...steam, pid: 4242, after: 3_000 } })
  assert.equal(helperOwner.reclaims.length, 1)
  assert.ok(helperOwner.helperScripts.some(script => /expectedOwner\s*=\s*4242\b/.test(script)),
    'the native helper only activates while the sampled launcher still owns the foreground')
  const helperThenYield = await scenario({ helperDelay: 1_000, thief: { ...steam, after: 3_000 },
    at: [[3_600, manager => manager.yieldReturnFocus('open-folder')]] })
  assert.equal(helperThenYield.state.focusCalls, 1, 'no second focus after a yield during native activation')
  assert.ok(!helperThenYield.lines.some(line => line.includes('launcher-reclaimed') && line.includes('focused=true')))
  assert.equal(helperThenYield.state.alwaysOnTop, false, 'the shield is dropped after yielding')
  const helperThenLaunch = await scenario({ helperDelay: 1_000, thief: { ...steam, after: 3_000 },
    at: [[3_600, manager => { manager.activeToken++; manager.status = { phase: 'launching', gameId: 'next', provider: 'steam' } }]] })
  assert.equal(helperThenLaunch.state.focusCalls, 1, 'no second focus after a launch during native activation')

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
  console.log('Exit focus guard: bare desktop vs Explorer folder, session launcher vs foreign launcher, Big Picture, virtual keyboard, deferred probe and activation re-checked.')
}
