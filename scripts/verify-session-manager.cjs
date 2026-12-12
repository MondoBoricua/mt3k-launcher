// Run the real main-process state machine with a Windows process facade. Never run native commands.
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { runInNewContext } = require('node:vm')
const { existsSync } = require('node:fs')
const orphanWatchPath = require('node:path').join(__dirname, '../src/main/orphanForegroundWatch.ts')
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
    'node:child_process': { execFile: (_exe, _args, _options, done) => { finishCommand = done } },
    // Inert by default; the exit focus scenarios load the real watch with the virtual clock.
    './orphanForegroundWatch': { OrphanForegroundWatch: class { start() {} cancel() {} dispose() {} } }
  }
  function load(file, context = {}, modules = {}) {
    const exports = {}
    const source = readFileSync(require.resolve(file), 'utf8')
    const compiled = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022
    } })
    runInNewContext(compiled.outputText, {
      exports, Buffer, AbortController, Date: class extends Date { static now() { return now } }, process: { platform: 'win32', env: {} },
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
    isMinimized: () => false, setAlwaysOnTop() {}, on() {}, off() {} }
  {
    const { NativeHardwareControl } = load('../src/main/nativeHardwareControl.ts', {}, {
      './controllerShortcut': await import('../src/main/controllerShortcut.ts')
    })
    const hooks = new Map()
    const controller = new NativeHardwareControl({
      getNativeWindowHandle: () => Buffer.alloc(8),
      hookWindowMessage: (id, handler) => hooks.set(id, handler),
      unhookWindowMessage: id => hooks.delete(id),
      isDestroyed: () => false
    }, { hardwareControlButton: 'menu', hardwareControlHoldSeconds: 2 })
    Object.assign(controller, { getState: () => 1, rawData: () => 0, rawList: () => 0, registerRaw: () => 1 })
    controller.initialize()
    const press = key => {
      controller.sample(key, { buttons: 0 }, 0)
      controller.sample(key, { buttons: 16 }, 100)
    }
    for (const disconnect of [() => controller.enumerate(), hooks.get(0xfe)]) {
      controller.devices.set('hid:1', undefined)
      press('hid:1')
      disconnect()
      for (const map of [controller.holds, controller.masks, controller.pressedAt]) {
        assert.equal(map.has('hid:1'), false, 'disconnect must release all HID state')
      }
    }
    controller.dispose()
    assert.equal(hooks.size, 0)
    console.log('Controller disconnect: enumeration and device-change hooks release HID state.')
  }

  function samplerFixture() {
    const { EventEmitter } = require('node:events')
    const { PassThrough } = require('node:stream')
    const children = []
    const { GameSessionManager } = load('../src/main/gameSessionManager.ts', {}, {
      'node:child_process': { spawn() {
        const child = Object.assign(new EventEmitter(), {
          stdout: new PassThrough(), killed: false, kill() { this.killed = true }
        })
        children.push(child)
        return child
      } }
    })
    const session = new GameSessionManager(win)
    session.ensureProviderPresenceSampler()
    return { session, children }
  }

  {
    const { session, children } = samplerFixture()
    const pending = session.getProviderPresenceSnapshot()
    children[0].stdout.emit('error', new Error('broken sampler pipe'))
    assert.equal(await pending, undefined)
    assert.equal(children[0].killed, true, 'stop the sampler after losing its output')
    assert.equal(session.providerPresenceSampler, null)
    session.ensureProviderPresenceSampler()
    children[1].stdout.write('{"Kind":"snapshot","Processes":[]}\n')
    assert.equal((await session.getProviderPresenceSnapshot()).sequence, 1)
    session.finalizeForShutdown()
    console.log('Sampler pipe failure: child stopped and fresh sample accepted.')
  }

  {
    const { session, children } = samplerFixture()
    assert.equal(await session.getProviderPresenceSnapshot(), undefined)
    assert.equal(children[0].killed, false, 'allow a slow first sample')
    now += 10_000
    const retry = session.getProviderPresenceSnapshot()
    assert.equal(children[0].killed, true, 'replace a silent sampler even before sequence one')
    children[1].stdout.write('{"Kind":"snapshot","Processes":[]}\n')
    assert.equal((await retry).sequence, 1)
    session.finalizeForShutdown()
    now -= 10_000
    console.log('Silent sampler: startup grace respected and stalled child replaced.')
  }

  {
    const { session, children } = samplerFixture()
    children[0].stdout.write('{"Kind":"snapshot","Processes":[{"ProcessId":42}]}\n')
    children[0].emit('exit', 1)
    const sampler = session.takeProviderPresenceSampler()
    assert.equal(sampler.getLatest().sequence, 1)
    sampler.start()
    const baseline = sampler.waitForNext(0, 3000)
    children[1].stdout.write('{"Kind":"snapshot","Processes":[{"ProcessId":84}]}\n')
    assert.equal((await baseline).processes[0].ProcessId, 84, 'launch must await the new monitor baseline')
    sampler.stop()
    session.finalizeForShutdown()
    console.log('Launch after monitor exit: baseline belongs to the replacement child.')
  }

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
    foreground: 'orbit', thief: null, steals: 0, focusCalls: 0, topmostCalls: 0, nativeActivations: 0, nativeTopmost: false,
    nativeHandle: Buffer.from([1, 0, 0, 0, 0, 0, 0, 0]) }
  const listeners = new Map()
  const emit = event => { for (const listener of listeners.get(event) ?? []) listener() }
  state.emit = emit
  const takeForegroundIfDue = () => {
    const thief = state.thief
    if (!thief || !thief.active || thief.done || !state.focused) return
    state.focused = false
    state.foreground = { pid: thief.pid ?? 77, name: thief.name, className: thief.className ?? 'SDL_app',
      windowHandle: String(thief.hwnd ?? 9001), visible: thief.visible ?? true,
      width: thief.width ?? 1920, height: thief.height ?? 1080 }
    state.steals++
    if (!thief.persistent) thief.done = true
    emit('blur')
  }
  const win = {
    isDestroyed: () => false,
    isVisible: () => state.visible,
    isMinimized: () => state.minimized,
    isFocused: () => { takeForegroundIfDue(); return state.focused },
    restore() { state.minimized = false },
    minimize() { state.minimized = true },
    show() {}, moveTop() {}, setFullScreen() {},
    setAlwaysOnTop: value => { state.alwaysOnTop = value; if (value) state.topmostCalls++ },
    focus() { state.focusCalls++; state.focused = true; state.foreground = 'orbit'; emit('focus') },
    on: (event, listener) => { listeners.set(event, [...(listeners.get(event) ?? []), listener]) },
    off: (event, listener) => { listeners.set(event, (listeners.get(event) ?? []).filter(entry => entry !== listener)) },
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
      if (probe.state) probe.state.probes = (probe.state.probes ?? 0) + 1
      if (probe.state?.probeUnavailable) return Promise.resolve(null)
      const foreground = probe.state?.foreground
      const owner = foreground && foreground !== 'orbit' ? { ...foreground } : null
      if (!probe.delay) return Promise.resolve(owner)
      return new Promise(resolve => probe.clock.setTimeout(() => resolve(owner), probe.delay))
    }
  }
  const baseGame = { id: 'steam:204450', provider: 'steam', providerGameId: '204450', appId: 204450,
    name: 'Gunslinger', metadata: {} }

  async function scenario({ thief, path = 'process-exited', at = [], provider = 'steam', probeDelay = 0,
    helperDelay = 0, helperResult, loseFocusAfterActivation = false, orphan }) {
    const clock = createVirtualClock(1_700_000_000_000)
    const { win, state, arm } = createForegroundWindow(clock)
    Object.assign(probe, { state, clock, delay: probeDelay })
    const helperScripts = []
    const helper = { aborted: 0 }
    // Native helpers answered later on the virtual clock. The guarded helper validates the sampled
    // foreground window (HWND + PID + class) at activation time, like the C# code on Windows.
    const modules = { 'node:child_process': { execFile: (_exe, args, options, done) => {
      const script = Buffer.from(args[args.length - 1], 'base64').toString('utf16le')
      helperScripts.push(script)
      if (!script.includes('OrbitGuardedActivation')) {
        clock.setTimeout(() => done(null, '', ''), 0)
        return { kill() {} }
      }
      const expectedPid = Number(/\$expectedPid = (\d+)/.exec(script)?.[1])
      const expectedWindow = /\$expectedWindow = \[IntPtr\]::new\(\[Int64\](\d+)\)/.exec(script)?.[1]
      const expectedClass = Buffer.from(/FromBase64String\('([^']*)'\)/.exec(script)?.[1] ?? '', 'base64').toString('utf8')
      // Model a native TOPMOST bracket: set when the helper starts, cleared only if it runs to completion.
      const bracketsTopmost = /SetWindowPos\(target, HWND_TOPMOST/.test(script)
      if (bracketsTopmost) state.nativeTopmost = true
      let settled = false
      options?.signal?.addEventListener('abort', () => {
        if (settled) return
        settled = true
        helper.aborted++
        done(Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' }), '', '')
      })
      clock.setTimeout(() => {
        if (settled) return
        settled = true
        if (helperResult === 'error') return done(new Error('helper crashed'), '', '')
        const foreground = state.foreground
        let output = 'ORBIT_REJECTED'
        if (helperResult !== 'rejected') {
          if (state.focused) output = 'ORBIT_ACTIVATED_ALREADY'
          else if (foreground !== 'orbit' && foreground.pid === expectedPid &&
            foreground.windowHandle === expectedWindow && foreground.className === expectedClass &&
            // The orphan watch asks the helper to re-check that the window is still hidden or zero-sized.
            !(/\$onlyIfUnseen = \$true/.test(script) && foreground.visible !== false &&
              (foreground.width ?? 1) > 0 && (foreground.height ?? 1) > 0)) {
            state.focused = true
            state.foreground = 'orbit'
            state.nativeActivations++
            state.emit('focus')
            output = 'ORBIT_ACTIVATED'
            if (loseFocusAfterActivation) {
              state.focused = false
              state.foreground = { pid: 501, name: 'chrome.exe', className: 'Chrome_WidgetWin_1', windowHandle: '7001' }
            }
          }
        }
        if (bracketsTopmost) state.nativeTopmost = false
        done(null, output, '')
      }, helperDelay)
      return { kill() {} }
    } } }
    const context = {
      Date: class extends Date { static now() { return clock.now } },
      setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout
    }
    if (existsSync(orphanWatchPath)) modules['./orphanForegroundWatch'] = load(orphanWatchPath, context, modules)
    const { GameSessionManager } = load('../src/main/gameSessionManager.ts', context, modules)
    if (orphan) {
      if (thief) arm({ ...thief }, thief.after)
      const created = {}
      for (const [after, action] of at) clock.setTimeout(() => action(created.manager ?? null, state), after)
      const manager = new GameSessionManager(win)
      created.manager = manager
      Object.assign(manager, orphan.manager ?? {})
      const first = logs.length
      await clock.advance(orphan.runMs ?? 40_000)
      const lines = logs.slice(first).filter(line => typeof line === 'string')
      return { state, lines, helper, manager, reclaims: lines.filter(line => line.includes('orphan-foreground-reclaimed')) }
    }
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
    return { state, lines, helperScripts, helper, manager, reclaims: lines.filter(line => line.includes('launcher-reclaimed')) }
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

  const helperOwner = await scenario({ helperDelay: 100, thief: { ...steam, pid: 4242, hwnd: 5150, after: 3_000 } })
  assert.equal(helperOwner.reclaims.length, 1)
  assert.equal(helperOwner.state.nativeActivations, 1)
  const guardedScript = helperOwner.helperScripts.find(script => script.includes('OrbitGuardedActivation'))
  assert.ok(guardedScript && /\$expectedPid = 4242\b/.test(guardedScript) &&
    /\$expectedWindow = \[IntPtr\]::new\(\[Int64\]5150\)/.test(guardedScript),
  'the native helper validates the sampled foreground window (PID + HWND + class)')
  const helperThenYield = await scenario({ helperDelay: 1_000, thief: { ...steam, after: 3_000 },
    at: [[3_600, manager => manager.yieldReturnFocus('open-folder')]] })
  assert.equal(helperThenYield.state.focusCalls, 0, 'no focus at all after a yield during native activation')
  assert.equal(helperThenYield.helper.aborted, 1, 'the pending native activation is cancelled on yield')
  assert.equal(helperThenYield.state.topmostCalls, 0, 'the conditional path never raises the z-order before validation')
  assert.ok(helperThenYield.lines.some(line => line.includes('launcher-reclaim-aborted')))
  const helperThenLaunch = await scenario({ helperDelay: 1_000, thief: { ...steam, after: 3_000 },
    at: [[3_600, manager => { manager.activeToken++; manager.status = { phase: 'launching', gameId: 'next', provider: 'steam' } }]] })
  assert.equal(helperThenLaunch.state.focusCalls, 0, 'a launch during native activation leaves the result ignored')

  // Round 3: native validation is authoritative and nothing touches ORBIT's window before it.
  const ownerSwitch = await scenario({ helperDelay: 1_000, thief: { ...steam, after: 3_000 },
    at: [[3_500, (_manager, state) => {
      state.foreground = { pid: 501, name: 'chrome.exe', className: 'Chrome_WidgetWin_1', windowHandle: '7001' }
    }]] })
  assert.equal(ownerSwitch.state.focusCalls, 0, 'a foreground change during the helper is never covered')
  assert.equal(ownerSwitch.state.topmostCalls, 0)
  assert.equal(ownerSwitch.state.nativeActivations, 0)
  assert.ok(ownerSwitch.lines.some(line => line.includes('launcher-reclaim-rejected')))
  const folderOpened = await scenario({ helperDelay: 1_000, thief: { name: 'explorer.exe', className: 'Progman', pid: 600, hwnd: 100, after: 3_000 },
    at: [[3_500, (_manager, state) => {
      state.foreground = { pid: 600, name: 'explorer.exe', className: 'CabinetWClass', windowHandle: '101' }
    }]] })
  assert.equal(folderOpened.state.focusCalls, 0, 'same process, different window: rejected')
  const rejected = await scenario({ helperResult: 'rejected', thief: { ...steam, after: 3_000 } })
  assert.equal(rejected.state.focusCalls, 0, 'a native rejection means zero extra focus')
  assert.equal(rejected.state.topmostCalls, 0)
  const crashed = await scenario({ helperResult: 'error', thief: { ...steam, after: 3_000 } })
  assert.equal(crashed.state.focusCalls, 0, 'a failed native helper means zero extra focus')
  assert.ok(crashed.lines.some(line => line.includes('launcher-reclaim-failed')))

  const shieldOnYield = []
  const yieldNow = await scenario({ thief: { ...steam, after: 3_000 }, at: [[5_000, (manager, state) => {
    shieldOnYield.push(state.alwaysOnTop)
    manager.yieldReturnFocus('open-store')
    shieldOnYield.push(state.alwaysOnTop)
  }]] })
  assert.equal(yieldNow.reclaims.length, 1)
  assert.deepEqual(shieldOnYield, [true, false], 'yielding drops the guard shield immediately')

  const failedOpen = await scenario({ thief: { ...steam, after: 4_000 }, at: [[2_500, manager => {
    void manager.runExternalOpen('game:install', async () => { throw new Error('Game is not available') }).catch(() => {})
  }]] })
  assert.equal(failedOpen.reclaims.length, 1, 'a failed external action does not release the guard')
  const refusedOpen = await scenario({ thief: { ...steam, after: 4_000 }, at: [[2_500, manager => {
    void manager.runExternalOpen('app:open-log-folder', async () => false)
  }]] })
  assert.equal(refusedOpen.reclaims.length, 1, 'an action that reports false does not release the guard')
  const slowOpen = await scenario({ thief: { ...steam, after: 3_000 }, at: [[2_500, (manager, state) => {
    void manager.runExternalOpen('game:install', () => new Promise(resolve => probe.clock.setTimeout(() => {
      state.foreground = { pid: 77, name: 'steamwebhelper.exe', className: 'SDL_app', windowHandle: '9001' }
      resolve(undefined)
    }, 2_000)))
  }]] })
  assert.equal(slowOpen.reclaims.length, 0, 'reclaims pause while an explicit open runs, then the guard yields')
  assert.ok(slowOpen.lines.some(line => line.includes('reason=yielded') && line.includes('requested:game:install')))
  console.log('Exit focus guard: native owner validation (HWND+PID+class), rejection/error without focus, cancellation on yield, immediate shield release and success-only external yields passed.')

  // Round 4: an open that starts while the native activation is pending stops it at once.
  const openStarts = (outcome, finishAfter = 1_000) => (manager, state) => {
    void manager.runExternalOpen('game:install', () => new Promise((resolve, reject) => probe.clock.setTimeout(() => {
      if (outcome === 'fail') return reject(new Error('Game is not available'))
      resolve(undefined)
    }, finishAfter))).catch(() => {})
    openSnapshot.push({ focusCalls: state.focusCalls, topmostCalls: state.topmostCalls })
  }
  let openSnapshot = []
  const midOpen = []
  const openDuringHelper = await scenario({ helperDelay: 1_000, thief: { ...steam, after: 3_000 },
    at: [[3_400, openStarts('success')], [4_300, (_manager, state) => midOpen.push({ ...state, foreground: state.foreground })]] })
  assert.equal(openDuringHelper.helper.aborted, 1, 'an open started during the helper aborts it at once')
  assert.equal(openDuringHelper.state.nativeActivations, 0)
  assert.equal(openDuringHelper.state.focusCalls, 0, 'zero focus effects while and after a successful open')
  assert.equal(openDuringHelper.state.topmostCalls, 0)
  assert.ok(openDuringHelper.lines.some(line => line.includes('reason=yielded') && line.includes('requested:game:install')))

  openSnapshot = []
  const failedDuringHelper = await scenario({ helperDelay: 1_000, thief: { ...steam, after: 3_000 },
    at: [[3_400, openStarts('fail')], [4_300, (_manager, state) => midOpen.push({ nativeActivations: state.nativeActivations, focused: state.focused })]] })
  assert.deepEqual(midOpen.at(-1), { nativeActivations: 0, focused: false }, 'no activation while the open is pending')
  assert.equal(failedDuringHelper.state.focused, true, 'a failed open resumes the guard')
  assert.ok(failedDuringHelper.reclaims.some(line => line.includes('attempt=1/')), 'the aborted attempt is not consumed')
  assert.ok(!failedDuringHelper.lines.some(line => line.includes('attempt=2/')))

  const staleOpen = await scenario({ thief: { ...steam, after: 3_000 }, at: [
    [1_000, openStarts('success')],
    [1_500, manager => {
      manager.activeToken++
      manager.status = { phase: 'idle' }
      manager.armReturnFocusGuard(manager.activeToken)
    }]
  ] })
  assert.equal(staleOpen.reclaims.length, 1, 'an open that began under an older guard never yields a newer one')

  const lostAfterActivation = await scenario({ loseFocusAfterActivation: true, thief: { ...steam, after: 3_000 } })
  assert.equal(lostAfterActivation.state.nativeActivations, 1)
  assert.equal(lostAfterActivation.state.focusCalls, 0, 'no second focus from Electron after a native activation')
  assert.equal(lostAfterActivation.state.topmostCalls, 0, 'no shield when ORBIT already lost the foreground')
  const kept = await scenario({ thief: { ...steam, after: 3_000 } })
  assert.equal(kept.state.focusCalls, 0, 'activated means ORBIT is in front: Electron does not focus again')
  assert.equal(kept.state.topmostCalls, 1, 'the shield goes up only while ORBIT holds the foreground')

  const abortedBracket = await scenario({ helperDelay: 1_000, thief: { ...steam, after: 3_000 },
    at: [[3_500, manager => manager.yieldReturnFocus('open-folder')]] })
  assert.equal(abortedBracket.helper.aborted, 1)
  assert.equal(abortedBracket.state.nativeTopmost, false, 'a killed helper never leaves a native TOPMOST behind')
  assert.equal(abortedBracket.state.alwaysOnTop, false)
  assert.ok(!abortedBracket.helperScripts.some(script => script.includes('OrbitGuardedActivation') && /HWND_TOPMOST|SetWindowPos/.test(script)),
    'the guarded helper does not change the native z-order style')
  console.log('Exit focus guard: open during a pending activation, failed open resumes without a consumed attempt, stale open scoping, single native focus and no residual TOPMOST passed.')

  // Round 5 (measured on the Ally): an invisible ASUS "Error" dialog (#32770) keeps the foreground after startup.
  const asusDialog = { name: 'asus_framework.exe', className: '#32770', pid: 16736, hwnd: 3311, visible: false, width: 300, height: 120 }
  const orphanDialog = await scenario({ orphan: {}, thief: { ...asusDialog, after: 2_000 } })
  assert.equal(orphanDialog.state.nativeActivations, 1, 'an invisible foreground window is reclaimed natively')
  assert.equal(orphanDialog.state.focused, true)
  assert.equal(orphanDialog.reclaims.length, 1)
  assert.match(orphanDialog.reclaims[0], /foreground=asus_framework\.exe\(#32770\)/)
  assert.equal(orphanDialog.state.focusCalls, 0, 'only the native activation focuses ORBIT')
  const zeroSized = await scenario({ orphan: {}, thief: { name: 'helper.exe', className: 'Ghost', visible: true, width: 0, height: 0, after: 2_000 } })
  assert.equal(zeroSized.reclaims.length, 1, 'a zero-sized foreground window is reclaimed')

  const visibleApp = await scenario({ orphan: {}, thief: { name: 'chrome.exe', className: 'Chrome_WidgetWin_1', after: 2_000 } })
  assert.equal(visibleApp.state.nativeActivations, 0, 'a visible window the user sees is never taken over')
  assert.equal(visibleApp.reclaims.length, 0)
  assert.ok(visibleApp.state.probes <= 4, `a visible window costs a bounded number of checks (${visibleApp.state.probes})`)
  assert.ok(!visibleApp.lines.some(line => line.includes('orphan-foreground-exhausted')), 'a visible window that stays is not reported as exhausted')
  // Measured on the Ally X: a visible window takes the foreground first and then hands it to an invisible one, with no new blur.
  const handover = await scenario({ orphan: {}, thief: { name: 'chrome.exe', className: 'Chrome_WidgetWin_1', after: 2_000 },
    at: [[4_000, (_manager, state) => {
      state.foreground = { pid: 16736, name: 'asus_framework.exe', className: '#32770', windowHandle: '3311', visible: false, width: 300, height: 120 }
    }]] })
  assert.equal(handover.reclaims.length, 1, 'an invisible window that inherits the foreground from a visible one is reclaimed')
  assert.equal(handover.state.focused, true)
  // Round 6 (cross-review): Windows passes the foreground through hidden helper windows for an instant.
  const transient = await scenario({ orphan: {}, thief: { ...asusDialog, after: 2_000 },
    at: [[3_900, (_manager, state) => {
      state.foreground = { pid: 501, name: 'chrome.exe', className: 'Chrome_WidgetWin_1', windowHandle: '7001', visible: true, width: 800, height: 600 }
    }]] })
  assert.equal(transient.state.nativeActivations, 0, 'an invisible owner that is gone before the confirmation is not reclaimed')
  const shownMeanwhile = await scenario({ orphan: {}, helperDelay: 500, thief: { ...asusDialog, after: 2_000 },
    at: [[4_700, (_manager, state) => { state.foreground = { ...state.foreground, visible: true } }]] })
  assert.equal(shownMeanwhile.state.nativeActivations, 0, 'the helper re-checks that the window is still hidden right before activating')
  assert.equal(shownMeanwhile.reclaims.length, 0)
  const cancelledAfterFocus = await scenario({ orphan: {}, helperDelay: 1_500, thief: { ...asusDialog, after: 2_000 },
    at: [[4_800, (manager, state) => {
      // ORBIT gets the focus by another path while the helper is still running, then a launch starts.
      state.focused = true
      state.emit('focus')
      manager.orphanForegroundWatch.cancel()
    }]] })
  assert.equal(cancelledAfterFocus.helper.aborted, 1, 'cancel() aborts a native activation whose episode already ended on focus')
  assert.equal(cancelledAfterFocus.state.nativeActivations, 0)
  const focusedMeanwhile = await scenario({ orphan: {}, helperDelay: 500, thief: { ...asusDialog, after: 2_000 },
    at: [[4_700, (_manager, state) => { state.focused = true; state.foreground = 'orbit' }]] })
  assert.equal(focusedMeanwhile.reclaims.length, 0, 'a helper that found ORBIT already in front is not counted as a reclaim')
  const keyboard = await scenario({ orphan: {}, thief: { name: 'textinputhost.exe', className: 'Windows.UI.Core.CoreWindow', visible: false, after: 2_000 } })
  assert.equal(keyboard.state.nativeActivations, 0, 'the touch keyboard is never taken over')
  const inSession = await scenario({ orphan: { manager: { status: { phase: 'running', gameId: 'g', provider: 'steam' } } },
    thief: { ...asusDialog, after: 2_000 } })
  assert.equal(inSession.state.nativeActivations, 0, 'no orphan reclaim while a session is active')
  const hiddenToTray = await scenario({ orphan: {}, thief: { ...asusDialog, after: 2_000 },
    at: [[2_500, (_manager, state) => { state.visible = false }]] })
  assert.equal(hiddenToTray.state.nativeActivations, 0, 'not while ORBIT is hidden to the tray')
  const sticky = await scenario({ orphan: {}, thief: { ...asusDialog, after: 2_000, persistent: true } })
  assert.ok(sticky.state.nativeActivations >= 1)
  assert.ok(sticky.state.nativeActivations <= 3, `orphan reclaims are bounded (${sticky.state.nativeActivations})`)
  assert.ok(sticky.lines.some(line => line.includes('orphan-foreground-exhausted')))
  const unreadable = await scenario({ orphan: {}, thief: { ...asusDialog, after: 2_000 },
    at: [[1_000, (_manager, state) => { state.probeUnavailable = true }]] })
  assert.equal(unreadable.state.nativeActivations, 0)
  assert.ok(unreadable.state.probes <= 4, `checks are bounded with backoff (${unreadable.state.probes})`)
  const shownLate = await scenario({ orphan: {}, at: [
    [0, (_manager, state) => { state.visible = false }],
    [1_000, (_manager, state) => {
      state.focused = false
      state.foreground = { pid: 16736, name: 'asus_framework.exe', className: '#32770', windowHandle: '3311', visible: false, width: 0, height: 0 }
    }],
    [2_000, (_manager, state) => { state.visible = true; state.emit('show') }]
  ] })
  assert.equal(shownLate.reclaims.length, 1, 'a window first shown without the foreground is checked too')
  console.log('Orphan foreground: invisible/zero-sized owner reclaimed natively; visible app, touch keyboard, active session and tray left alone; retries bounded.')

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
