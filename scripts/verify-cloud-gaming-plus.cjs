// Execute the actual main services with in-memory storage and inert OS/network
// boundaries. No user account, browser, native app or network request is used.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { EventEmitter } = require('node:events')
const ts = require('typescript')
const root = path.resolve(__dirname, '..')
const productionOrbitPlusConfig = JSON.parse(
  fs.readFileSync(path.join(root, 'resources', 'orbit-plus.mt3k.json'), 'utf8')
)
const pendingOrbitPlusConfig = JSON.stringify({
  communityEdition: false,
  patreonMembershipUrl: 'https://www.patreon.com/MT3K',
  serviceUrl: 'https://membership.invalid',
  gumroad: {
    enabled: false,
    testMode: true,
    offers: {
      annual: { checkoutUrl: 'https://checkout.invalid/l/year', productId: 'annual-test-product', priceCents: 1999, currency: 'EUR', billing: 'yearly' },
      lifetime: { checkoutUrl: 'https://checkout.invalid/l/life', productId: 'lifetime-test-product', priceCents: 4999, currency: 'EUR', billing: 'one-time' }
    }
  }
})
const cache = new Map()
const counters = { fetch: 0, spawn: 0, external: 0, scan: 0 }
const launches = []
const fixtureSettings = { language: 'de' }
let spawnFailure = false
const game = { id: 'steam:42', provider: 'steam', providerGameId: '42', appId: 42, metadata: {} }
const application = { id: 'launcher:geforce-now', name: 'GeForce NOW', target: 'native', available: true }
const fakeWindow = { isDestroyed: () => false, minimize() {}, hide() {} }
const gameId = '59013b48-11cb-4307-8ac1-a3480a89ecb7'
class MemoryStore {
  constructor(options) { this.store = { ...options.defaults } }
  get(key) { return this.store[key] }
  set(key, value) { this.store[key] = value }
  delete(key) { delete this.store[key] }
}
class Controller { async start() { return true } dispose() {} }
const stubs = {
  'node:path': path.win32,
  path, fs,
  electron: {
    app: { isPackaged: false, getAppPath: () => root, getPath: () => path.join(root, '.codex-qa'), getVersion: () => 'test' },
    safeStorage: { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString() },
    shell: { openExternal: async () => { counters.external++ } }, BrowserWindow: class {}, dialog: {}
  },
  'electron-store': MemoryStore,
  'node:fs': {
    ...fs,
    existsSync: () => true,
    readdirSync: () => [],
    readFileSync: (file, ...args) =>
      path.win32.basename(String(file)) === 'orbit-plus.mt3k.json'
        ? pendingOrbitPlusConfig
        : fs.readFileSync(file, ...args)
  },
  'node:child_process': {
    execFile: () => { throw new Error('Unexpected process inspection') },
    spawn: (executable, args, options) => {
      counters.spawn++
      launches.push({ executable, args, options })
      const child = new EventEmitter()
      Object.assign(child, { pid: 1, exitCode: null, unref() {}, kill() { child.exitCode = 0; child.emit('exit', 0); return true } })
      process.nextTick(() => child.emit(spawnFailure ? 'error' : 'spawn', ...(spawnFailure ? [new Error('Spawn fixture failed')] : [])))
      return child
    }
  }
}
const localStubs = {
  'src/main/networkFetch.ts': { fetchWithElectronNet: async () => {
    counters.fetch++
    return new Response(JSON.stringify({ data: { apps: { numberReturned: 1, pageInfo: { hasNextPage: false }, items: [{ id: gameId, cmsId: 42, title: 'Cloud Test', variants: [{ id: '42', appStore: 'STEAM', storeId: '42' }] }] } } }), { status: 200 })
  } },
  'src/main/settingsStore.ts': { settingsStore: { get: key => fixtureSettings[key], store: fixtureSettings } },
  'src/main/mediaControllerBridge.ts': { MediaControllerBridge: Controller },
  'src/main/externalWindowActivation.ts': { activateExternalProcessWindow: async () => true },
  'src/main/orbitWindow.ts': { revealOrbitWindow() {} },
  'src/main/i18n.ts': { t: key => key },
  'src/main/playstation/remotePlay.ts': { playStationRemotePlayService: {} },
  'src/main/netflixMediaService.ts': { netflixMediaService: {} }
}
function load(relative) {
  const filename = path.resolve(root, relative)
  const key = path.relative(root, filename).replaceAll('\\', '/')
  if (key in localStubs) return localStubs[key]
  if (cache.has(filename)) return cache.get(filename).exports
  const module = { exports: {} }
  cache.set(filename, module)
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText
  const requireFixture = name => {
    if (name === 'node:path' && key.startsWith('src/main/orbitPlus/')) return path
    if (name in stubs) return stubs[name]
    if (name.startsWith('node:')) return require(name)
    if (name.startsWith('@shared/')) return load('src/shared/' + name.slice(8) + '.ts')
    if (name.startsWith('.')) return load(path.resolve(path.dirname(filename), name + '.ts'))
    throw new Error('Unexpected dependency: ' + name)
  }
  vm.runInThisContext(`(function(require, module, exports, process) { ${output}\n})`, { filename })(requireFixture, module, module.exports, {
    platform: 'win32', env: { PROGRAMFILES: 'C:\\Program Files' }
  })
  return module.exports
}

async function main() {
  const manifest = load('src/main/releaseManifest.ts').getReleaseManifest()
  assert.equal(manifest.updates.community, true)
  assert.equal(manifest.updates.repository, 'mt3k-launcher')
  assert.deepEqual(productionOrbitPlusConfig, { communityEdition: true })
  const { orbitPlusService: plus, OrbitPlusService } = load('src/main/orbitPlus/orbitPlusService.ts')
  const readFixture = stubs['node:fs'].readFileSync
  stubs['node:fs'].readFileSync = fs.readFileSync
  const community = new OrbitPlusService().getSnapshot()
  stubs['node:fs'].readFileSync = readFixture
  assert.equal(community.communityEdition, true)
  assert.equal(community.purchaseUrl, 'https://www.patreon.com/MT3K')
  assert.deepEqual(community.offers, [])
  assert.equal(community.serviceAvailable, false)
  const { ORBIT_PLUS_OFFLINE_ACCESS_MINIMUM_MS } = load('src/shared/ipc.ts')
  const { geForceNowCatalogService: catalog } = load('src/main/geforceNow/geforceNowCatalogService.ts')
  const { geForceNowWebService: web } = load('src/main/geforceNow/geforceNowWebService.ts')
  const { applicationService: apps } = load('src/main/applicationService.ts')
  let now = Date.now()
  plus.dependencies.now = () => now
  plus.sessionLoaded = true
  const grant = () => {
    plus.session = { sessionToken: 'fixture', checkedAt: now, entitlement: { source: 'patreon', plan: 'monthly', features: ['manual-audio', 'cloud-gaming'], verifiedAt: now, expiresAt: now + 86400000, offlineUntil: now + 3600000 } }
  }
  const blocked = /ORBIT Plus required: cloud-gaming/
  const rolloutSnapshot = plus.getSnapshot()
  assert.deepEqual(
    rolloutSnapshot.offers.map(({ plan, priceCents, available, testMode }) => ({ plan, priceCents, available, testMode })),
    [
      { plan: 'annual', priceCents: 1999, available: false, testMode: true },
      { plan: 'lifetime', priceCents: 4999, available: false, testMode: true }
    ],
    'Pending test-mode offers are visible but unavailable'
  )
  await assert.rejects(plus.openCheckout('annual'), /checkout is not available/)
  const disabledActivation = await plus.activateLicense('ORBIT-ANNUAL-1234567890')
  assert.equal(disabledActivation.issue, 'service-not-configured')
  assert.deepEqual(counters, { fetch: 0, spawn: 0, external: 0, scan: 0 }, 'Disabled commerce has no side effects')
  assert.equal(catalog.getSnapshot([game]).state, 'locked')
  assert.equal(catalog.matchGame(game), null)
  catalog.refreshIfStale()
  await assert.rejects(catalog.refresh(true), blocked)
  await assert.rejects(web.launch(fakeWindow), blocked)
  await assert.rejects(web.launchInBrowser(), blocked)
  await assert.rejects(apps.launch(application.id, fakeWindow), blocked)
  assert.deepEqual(counters, { fetch: 0, spawn: 0, external: 0, scan: 0 }, 'Locked calls have no side effects')

  grant()
  await catalog.refresh(true)
  assert.equal(catalog.getSnapshot([game]).matches.length, 1)
  assert.equal(catalog.matchGame(game).geforceNowGameId, gameId)
  let accessChecks = 0
  const hasFeature = plus.hasFeature.bind(plus)
  plus.hasFeature = feature => { accessChecks++; return hasFeature(feature) }
  const matchStarted = performance.now()
  assert.equal(catalog.getSnapshot(Array.from({ length: 2000 }, () => game)).matches.length, 2000)
  const matchDuration = performance.now() - matchStarted
  assert.equal(accessChecks, 1, 'Library matching performs one entitlement lookup per snapshot')
  plus.hasFeature = hasFeature
  await web.launchInBrowser()
  assert.equal(counters.external, 1)
  await assert.rejects(web.launchInBrowser('https://example.com'), /Invalid GeForce NOW/)
  assert.equal(counters.external, 1, 'Plus does not relax allowed launch URLs')
  assert.equal(await web.launch(fakeWindow), 'active')
  web.dispose()
  apps.getSnapshot = async () => { counters.scan++; return { applications: [application] } }
  apps.nativeTargets.set(application.id, { executablePath: 'C:\\fixture\\GeForceNOW.exe', arguments: [] })
  await apps.launch(application.id, fakeWindow)
  assert.equal(counters.spawn, 2, 'Both cloud browser and native app launch with Plus')

  // Access may expire while the native application snapshot is being loaded.
  apps.getSnapshot = async () => { plus.session = undefined; return { applications: [application] } }
  await assert.rejects(apps.launch(application.id, fakeWindow), blocked)
  assert.equal(counters.spawn, 2, 'Native launch rechecks after asynchronous discovery')
  assert.equal(catalog.getSnapshot([game]).matches.length, 0, 'Revocation hides cached cloud matches')
  assert.equal(catalog.matchGame(game), null)
  await assert.rejects(web.launch(fakeWindow), blocked)

  grant()
  now += 25 * 60000
  assert.equal(plus.getSnapshot().access, 'grace')
  assert.doesNotThrow(() => plus.requireFeature('cloud-gaming'))
  now += ORBIT_PLUS_OFFLINE_ACCESS_MINIMUM_MS - 25 * 60000 + 1
  assert.equal(plus.getSnapshot().access, 'locked')
  assert.throws(() => plus.requireFeature('cloud-gaming'), blocked)
  await assert.rejects(catalog.refresh(true), blocked)
  assert.equal(counters.fetch, 1, 'Expired access cannot refresh the catalog')
  // The network fixture deliberately ignores abort to model responses already
  // queued when a user disconnects or starts another membership operation.
  grant()
  let completeRefresh
  const entitlement = plus.session.entitlement
  plus.dependencies.fetch = async (_url, init) => init.method === 'DELETE'
    ? new Response(null, { status: 204 })
    : new Promise(resolve => { completeRefresh = resolve })
  const pendingRefresh = plus.refresh(true)
  for (let attempt = 0; attempt < 10 && !completeRefresh; attempt++) {
    await new Promise(setImmediate)
  }
  assert.equal(typeof completeRefresh, 'function', 'Forced Patreon refresh reaches the network fixture')
  await plus.disconnect()
  completeRefresh(new Response(JSON.stringify({ entitlement }), { status: 200 }))
  await pendingRefresh
  assert.equal(plus.getSnapshot().connected, false, 'Late refresh cannot reconnect after disconnect')
  assert.equal(plus.hasFeature('cloud-gaming'), false, 'Late refresh cannot restore cloud access')
  const deferred = () => {
    let resolve
    const promise = new Promise(done => { resolve = done })
    return { promise, resolve }
  }
  const response = body => new Response(JSON.stringify(body), { status: 200 })
  const newMember = fetch => {
    const member = new OrbitPlusService({ fetch, now: () => now, delay: async () => {} })
    member.sessionLoaded = true
    member.session = { sessionToken: 'fixture', checkedAt: now, entitlement, ownerTestAccess: { available: true, enabled: true } }
    return member
  }
  const delayedDelete = deferred()
  const member = newMember(async () => delayedDelete.promise)
  const disconnecting = member.disconnect()
  assert.equal(member.hasFeature('cloud-gaming'), false, 'Disconnect locks before server response')
  delayedDelete.resolve(new Response(null, { status: 204 }))
  await disconnecting

  const olderRefresh = deferred(), ownerUpdate = deferred()
  const owner = newMember(async (_url, init) => init.method === 'PUT' ? ownerUpdate.promise : olderRefresh.promise)
  const oldRefresh = owner.refresh()
  await new Promise(setImmediate)
  const disabling = owner.setOwnerTestAccess(false)
  ownerUpdate.resolve(response({ entitlement, ownerTestAccess: { available: true, enabled: false } }))
  await disabling
  assert.equal(owner.hasFeature('cloud-gaming'), false, 'Owner disable wins even if a response contains an entitlement')
  olderRefresh.resolve(response({ entitlement, ownerTestAccess: { available: true, enabled: true } }))
  await oldRefresh
  assert.equal(owner.hasFeature('cloud-gaming'), false, 'Old refresh cannot override owner disable')

  let opened = 0
  const startReply = deferred()
  const signIn = new OrbitPlusService({ fetch: async () => startReply.promise, now: () => now, delay: async () => {}, openExternal: async () => { opened++ } })
  signIn.sessionLoaded = true
  const statuses = []
  const start = signIn.startPatreonConnection(status => statuses.push(status.state))
  signIn.cancelPatreonConnection()
  const startBody = { sessionId: 'fixture-session', authorizationUrl: 'https://www.patreon.com/authorize', expiresAt: now + 60_000, pollIntervalMs: 1000 }
  startReply.resolve(new Response(JSON.stringify(startBody), { status: 201 }))
  await start
  assert.equal(opened, 0, 'Cancelled start cannot open a late browser')
  assert.deepEqual(statuses, ['opening-browser'], 'Obsolete sign-in sends no later status')

  const pollReply = deferred()
  const signInPoll = new OrbitPlusService({ fetch: async (_url, init) => init.method === 'POST' ? new Response(JSON.stringify(startBody), { status: 201 }) : pollReply.promise, now: () => now, delay: async () => {}, openExternal: async () => {} })
  signInPoll.sessionLoaded = true
  const polling = signInPoll.startPatreonConnection(() => {})
  await new Promise(setImmediate)
  signInPoll.cancelPatreonConnection()
  const replacementStart = deferred()
  signInPoll.dependencies.fetch = async () => replacementStart.promise
  const replacement = signInPoll.startPatreonConnection(() => {})
  pollReply.resolve(response({ state: 'complete', sessionToken: 'stale-token', entitlement }))
  await polling
  assert.equal(signInPoll.getSnapshot().connected, false, 'Cancelled poll cannot save a session')
  assert.equal(signInPoll.connectionRunning, true, 'Old cleanup cannot end the replacement connection')
  signInPoll.cancelPatreonConnection()
  replacementStart.resolve(new Response(JSON.stringify(startBody), { status: 201 }))
  await replacement

  const completedStates = []
  const connected = new OrbitPlusService({
    fetch: async (_url, init) => init.method === 'POST'
      ? new Response(JSON.stringify(startBody), { status: 201 })
      : response({ state: 'complete', sessionToken: 'verified-fixture', entitlement: { ...entitlement, features: ['manual-audio'] } }),
    now: () => now, delay: async () => {}, openExternal: async () => {}
  })
  connected.sessionLoaded = true
  await connected.startPatreonConnection(status => completedStates.push(status.state))
  assert.deepEqual(completedStates, ['opening-browser', 'waiting-for-browser', 'success'])
  assert.equal(connected.hasFeature('cloud-gaming'), true, 'Successful legacy Plus sign-in still unlocks cloud gaming')
  const confirmedAccessUntil = connected.getSnapshot().accessUntil
  assert.equal(
    confirmedAccessUntil,
    now + ORBIT_PLUS_OFFLINE_ACCESS_MINIMUM_MS,
    'A positive membership check grants the local seven-day minimum'
  )
  connected.dependencies.fetch = async () => { throw new Error('Offline fixture') }
  assert.equal((await connected.refresh()).access, 'active', 'Transient failure retains a valid verified grant')
  assert.equal(connected.getSnapshot().accessUntil, confirmedAccessUntil, 'Network failure never shortens access')

  grant()
  const beforeDispose = catalog.getSnapshot([game]).updatedAt
  let updates = 0
  catalog.on('updated', () => updates++)
  const lateCatalog = deferred()
  localStubs['src/main/networkFetch.ts'].fetchWithElectronNet = async () => lateCatalog.promise
  const loadingCatalog = catalog.refresh(true)
  catalog.dispose()
  const updatesAtDispose = updates
  lateCatalog.resolve(response({ data: { apps: { numberReturned: 1, pageInfo: { hasNextPage: false }, items: [{ id: gameId, cmsId: 42, title: 'Late catalog', variants: [{ id: '42', appStore: 'STEAM', storeId: '42' }] }] } } }))
  await loadingCatalog
  assert.equal(updates, updatesAtDispose, 'Disposed catalog emits no late updates')
  assert.equal(catalog.getSnapshot([game]).updatedAt, beforeDispose, 'Disposed catalog keeps the last valid cache')
  assert.equal(catalog.matchGame(game).geforceNowTitle, 'Cloud Test')

  // Native routing uses the selected store variant, never a generic parent CMS ID.
  grant()
  const nativeMatch = { ...catalog.matchGame(game), cmsId: 9999, variantId: '123456', shortName: 'Game STEAM & "Edition"' }
  let minimized = 0
  const nativeWindow = { isDestroyed: () => false, minimize: () => minimized++, hide() {} }
  const installed = async () => { counters.scan++; return { applications: [application] } }
  apps.getSnapshot = installed
  fixtureSettings.geForceNowLaunchMode = 'native'
  assert.equal(await apps.isGeForceNowNativeAvailable(), true)
  let trackingArmed = 0
  await apps.launchGeForceNowGame(nativeMatch, nativeWindow, () => { trackingArmed++ })
  assert.equal(trackingArmed, 1, 'Native tracking is armed before the handoff')
  const nativeLaunch = launches.at(-1)
  assert.equal(nativeLaunch.executable, 'C:\\fixture\\GeForceNOWStreamer.exe')
  assert.equal(nativeLaunch.args.length, 1)
  assert.equal(nativeLaunch.options.shell, false)
  assert.equal(nativeLaunch.options.cwd, 'C:\\fixture')
  const route = new URLSearchParams(nativeLaunch.args[0].slice('--url-route=#?'.length))
  assert.equal(route.get('cmsId'), nativeMatch.variantId)
  assert.equal(route.get('parentGameId'), gameId)
  assert.equal(route.get('shortName'), nativeMatch.shortName)
  assert.equal(route.get('launchSource'), 'External')
  assert.equal(minimized, 1, 'Native handoff minimizes only after successful spawn')

  fixtureSettings.geForceNowLaunchMode = 'web'
  apps.getSnapshot = async () => { throw new Error('Web must not inspect native apps') }
  await apps.launchGeForceNowGame(nativeMatch, nativeWindow, () => { trackingArmed++ })
  assert.equal(trackingArmed, 1, 'Web launches do not arm native session tracking')
  assert.ok(launches.at(-1).args.some(arg => arg.startsWith('--app=https://play.geforcenow.com/games?')))
  web.dispose()

  apps.getSnapshot = installed
  fixtureSettings.geForceNowLaunchMode = 'native'
  stubs['node:fs'].existsSync = filename => !filename.endsWith('GeForceNOWStreamer.exe')
  assert.equal(await apps.isGeForceNowNativeAvailable(), false, 'Partial/uninstalled client cannot enable native mode')
  await apps.launchGeForceNowGame(nativeMatch, nativeWindow, () => { trackingArmed++ })
  assert.equal(trackingArmed, 1, 'Web fallback does not arm native session tracking')
  assert.ok(launches.at(-1).args.some(arg => arg.startsWith('--app=')), 'Removed app falls back to web')
  web.dispose()
  stubs['node:fs'].existsSync = () => true

  const beforeInvalid = counters.spawn
  for (const invalid of [
    { ...nativeMatch, variantId: '42&launchSource=Injected' },
    { ...nativeMatch, variantId: '9007199254740992' },
    { ...nativeMatch, geforceNowGameId: '--app=attacker' },
    { ...nativeMatch, shortName: 'Game\u0000Other' }
  ]) await assert.rejects(apps.launchGeForceNowGame(invalid, nativeWindow), /Invalid GeForce NOW native/)
  assert.equal(counters.spawn, beforeInvalid, 'Invalid native launch data causes no process start')
  spawnFailure = true
  await assert.rejects(apps.launchGeForceNowGame(nativeMatch, nativeWindow), /Spawn fixture failed/)
  assert.equal(counters.spawn, beforeInvalid + 1, 'Native failure never starts a second browser session')
  assert.equal(minimized, 1, 'Native spawn failure leaves ORBIT visible')
  spawnFailure = false

  const beforeRevoked = counters.spawn
  plus.session = undefined
  await assert.rejects(apps.launchGeForceNowGame(nativeMatch, nativeWindow), blocked)
  grant()
  apps.getSnapshot = async () => { plus.session = undefined; return { applications: [application] } }
  await assert.rejects(apps.launchGeForceNowGame(nativeMatch, nativeWindow), blocked)
  assert.equal(counters.spawn, beforeRevoked, 'Revocation during discovery prevents native handoff')

  // Execute the actual settings validator with only the dependencies used by these inputs.
  const handlersSource = fs.readFileSync(path.join(root, 'src/main/ipcHandlers.ts'), 'utf8')
  const handlersAst = ts.createSourceFile('ipcHandlers.ts', handlersSource, ts.ScriptTarget.Latest, true)
  const validator = handlersAst.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'validateSettingsPartial')
  const guestKeys = handlersAst.statements.find(node => ts.isVariableStatement(node) &&
    node.declarationList.declarations.some(declaration => declaration.name.getText(handlersAst) === 'GUEST_MODE_MANAGED_KEYS'))
  const validatorJs = ts.transpileModule(guestKeys.getText(handlersAst) + '\n' + validator.getText(handlersAst), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const validate = vm.runInNewContext(validatorJs + ';validateSettingsPartial', { ...load('src/shared/geforceNow.ts') })
  for (const value of ['web', 'native']) assert.doesNotThrow(() => validate({ geForceNowLaunchMode: value }))
  for (const value of ['desktop', '--url-route=bad', null, 1, {}, undefined]) assert.throws(() => validate({ geForceNowLaunchMode: value }), /Invalid GeForce NOW launch mode/)
  console.log('Native cloud handoff: exact store route, encoded args, saved web/native choice, missing app fallback, spawn failure, settings validation and entitlement races passed.')
  console.log(`Cloud Plus main: access/expiry, native/browser gates, immediate disconnect, stale refresh/owner/auth responses, cancellation, cleanup and URL checks passed. 2000 matches: ${matchDuration.toFixed(1)} ms, one entitlement lookup.`)
}
main().catch(error => { console.error(error); process.exitCode = 1 })
