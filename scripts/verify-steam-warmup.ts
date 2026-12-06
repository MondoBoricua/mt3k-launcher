import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  RECENT_GAME_LAUNCH_WINDOW_MS,
  STEAM_DESKTOP_MODE_ARGUMENT,
  STEAM_WARMUP_DELAY_MS,
  decideSteamWarmup,
  isGameActivityBlockingWarmup,
  isGameLaunchActive,
  isSteamDesktopModeEnabled,
  isSteamWarmupEnabled,
  steamClientLaunchArguments,
  steamClientRunningState,
  steamWarmupStaticSkipReason
} from '../src/main/steam/steamClientLaunchPolicy.ts'
import {
  runSteamWarmupWith,
  type SteamWarmupDependencies
} from '../src/main/steam/steamWarmupRunner.ts'

// Argumentos: -silent [-nobigpicture] [-applaunch N]
assert.equal(STEAM_DESKTOP_MODE_ARGUMENT, '-nobigpicture')
assert.deepEqual(
  steamClientLaunchArguments({ preferDesktopMode: true, steamRunning: false, appId: 204450 }),
  ['-silent', '-nobigpicture', '-applaunch', '204450']
)
assert.deepEqual(
  steamClientLaunchArguments({ preferDesktopMode: false, steamRunning: false, appId: 204450 }),
  ['-silent', '-applaunch', '204450']
)
// Steam ya corriendo: la línea de comandos queda igual que antes del cambio.
assert.deepEqual(
  steamClientLaunchArguments({ preferDesktopMode: true, steamRunning: true, appId: 570 }),
  ['-silent', '-applaunch', '570']
)
// Precalentar: sin -applaunch.
assert.deepEqual(
  steamClientLaunchArguments({ preferDesktopMode: true, steamRunning: false }),
  ['-silent', '-nobigpicture']
)
assert.deepEqual(steamClientLaunchArguments({ preferDesktopMode: false, steamRunning: false }), ['-silent'])
for (const appId of [0, -1, 1.5, Number.NaN, 0x1_0000_0000]) {
  assert.throws(
    () => steamClientLaunchArguments({ preferDesktopMode: true, steamRunning: false, appId }),
    /Invalid Steam app identifier/
  )
}

// Ajustes: los dos nacen encendidos en Windows y se leen apagados fuera de Windows.
assert.equal(isSteamWarmupEnabled('win32', undefined), true)
assert.equal(isSteamWarmupEnabled('win32', true), true)
assert.equal(isSteamWarmupEnabled('win32', false), false)
assert.equal(isSteamWarmupEnabled('darwin', undefined), false)
assert.equal(isSteamWarmupEnabled('darwin', true), false)
assert.equal(isSteamDesktopModeEnabled('win32', undefined), true)
assert.equal(isSteamDesktopModeEnabled('win32', false), false)
assert.equal(isSteamDesktopModeEnabled('linux', true), false)

// Estado de Steam según tasklist: una lista vacía es "desconocido" (tasklist
// siempre lista al menos System Idle Process cuando funciona).
assert.equal(steamClientRunningState(['explorer.exe', 'Steam.exe']), 'running')
assert.equal(steamClientRunningState(['steamwebhelper.exe', 'explorer.exe']), 'not-running')
assert.equal(steamClientRunningState([]), 'unknown')

// Lanzamiento de juego en curso o reciente.
assert.equal(isGameLaunchActive({ inFlight: 1, lastStartedAt: undefined }, 0), true)
assert.equal(isGameLaunchActive({ inFlight: 0, lastStartedAt: undefined }, 50_000), false)
assert.equal(isGameLaunchActive({ inFlight: 0, lastStartedAt: 1_000 }, 1_000 + RECENT_GAME_LAUNCH_WINDOW_MS - 1), true)
assert.equal(isGameLaunchActive({ inFlight: 0, lastStartedAt: 1_000 }, 1_000 + RECENT_GAME_LAUNCH_WINDOW_MS), false)

// Actividad de juego que bloquea el precalentado: sesión real del manager
// (splash cancelable, providerWait, GeForce NOW), flag de launchGame o xCloud reciente.
const idleActivity = {
  sessionActive: false,
  launcher: { inFlight: 0, lastStartedAt: undefined },
  cloudLaunchedAt: undefined
}
assert.equal(isGameActivityBlockingWarmup(idleActivity, 500_000), false)
assert.equal(isGameActivityBlockingWarmup({ ...idleActivity, sessionActive: true }, 500_000), true)
assert.equal(isGameActivityBlockingWarmup({ ...idleActivity, launcher: { inFlight: 1, lastStartedAt: 1 } }, 500_000), true)
assert.equal(isGameActivityBlockingWarmup({ ...idleActivity, cloudLaunchedAt: 499_000 }, 500_000), true)
assert.equal(isGameActivityBlockingWarmup({ ...idleActivity, cloudLaunchedAt: 1 }, 1 + RECENT_GAME_LAUNCH_WINDOW_MS), false)

// Decisión de precalentar.
const ready = {
  platform: 'win32' as NodeJS.Platform,
  enabled: true,
  startedInBackground: false,
  hasInstalledSteamGames: true,
  steamExecutableFound: true,
  cancelled: false,
  launcherVisible: true,
  gameLaunchActive: false
}
assert.equal(steamWarmupStaticSkipReason(ready), undefined)
assert.deepEqual(decideSteamWarmup({ ...ready, steamState: 'not-running' }), { warmUp: true })
assert.deepEqual(decideSteamWarmup({ ...ready, steamState: 'running' }), { warmUp: false, reason: 'steam-running' })
assert.deepEqual(decideSteamWarmup({ ...ready, steamState: 'unknown' }), { warmUp: false, reason: 'steam-state-unknown' })
assert.deepEqual(decideSteamWarmup({ ...ready, enabled: false, steamState: 'not-running' }), { warmUp: false, reason: 'disabled' })
assert.deepEqual(decideSteamWarmup({ ...ready, cancelled: true, steamState: 'not-running' }), { warmUp: false, reason: 'cancelled' })
assert.deepEqual(
  decideSteamWarmup({ ...ready, gameLaunchActive: true, steamState: 'not-running' }),
  { warmUp: false, reason: 'game-launch-active' }
)
assert.deepEqual(
  decideSteamWarmup({ ...ready, launcherVisible: false, steamState: 'not-running' }),
  { warmUp: false, reason: 'launcher-hidden' }
)
assert.deepEqual(
  decideSteamWarmup({ ...ready, startedInBackground: true, steamState: 'not-running' }),
  { warmUp: false, reason: 'started-in-background' }
)
assert.deepEqual(
  decideSteamWarmup({ ...ready, hasInstalledSteamGames: false, steamState: 'not-running' }),
  { warmUp: false, reason: 'no-installed-steam-games' }
)
assert.deepEqual(
  decideSteamWarmup({ ...ready, steamExecutableFound: false, steamState: 'not-running' }),
  { warmUp: false, reason: 'steam-not-found' }
)
assert.deepEqual(
  decideSteamWarmup({ ...ready, platform: 'darwin', steamState: 'not-running' }),
  { warmUp: false, reason: 'unsupported-platform' }
)
assert.equal(steamWarmupStaticSkipReason({ ...ready, enabled: false }), 'disabled')
assert.ok(STEAM_WARMUP_DELAY_MS >= 10_000, 'el precalentado no compite con el arranque')

// Ejecución con promesas diferidas: lo que cambie mientras tasklist está
// pendiente se revalida justo antes del spawn.
interface Deferred<T> { promise: Promise<T>; resolve: (value: T) => void }
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

const NOW = 1_000_000

interface Harness {
  deps: SteamWarmupDependencies
  state: {
    warmupEnabled: boolean
    desktopModeEnabled: boolean
    gameLaunchActive: boolean
    sessionPhase: 'idle' | 'launching' | 'running'
    cloudLaunchedAt: number | undefined
    launcherVisible: boolean
  }
  controller: AbortController
  tasklist: Deferred<readonly string[]>
  spawns: { executable: string; args: readonly string[] }[]
  logs: string[]
}

function harness(): Harness {
  const state: Harness['state'] = {
    warmupEnabled: true,
    desktopModeEnabled: true,
    gameLaunchActive: false,
    sessionPhase: 'idle',
    cloudLaunchedAt: undefined,
    launcherVisible: true
  }
  const tasklist = deferred<readonly string[]>()
  const spawns: Harness['spawns'] = []
  const logs: string[] = []
  const deps: SteamWarmupDependencies = {
    platform: 'win32',
    findExecutable: () => 'C:\\Steam\\steam.exe',
    readSettings: () => ({ warmupEnabled: state.warmupEnabled, desktopModeEnabled: state.desktopModeEnabled }),
    hasInstalledSteamGames: () => true,
    isGameLaunchActive: () =>
      isGameActivityBlockingWarmup({
        // Mismo criterio que GameSessionManager.hasActiveLaunch(): fase distinta de idle.
        sessionActive: state.sessionPhase !== 'idle',
        launcher: { inFlight: state.gameLaunchActive ? 1 : 0, lastStartedAt: undefined },
        cloudLaunchedAt: state.cloudLaunchedAt
      }, NOW),
    isLauncherVisible: () => state.launcherVisible,
    listProcessNames: () => tasklist.promise,
    spawn: async (executable, args) => { spawns.push({ executable, args }); return 4242 },
    log: (message) => { logs.push(message) }
  }
  return { deps, state, controller: new AbortController(), tasklist, spawns, logs }
}

async function runWith(
  change: (h: Harness) => void,
  processNames: readonly string[] = ['System Idle Process', 'explorer.exe'],
  before: (h: Harness) => void = () => undefined
): Promise<Harness> {
  const h = harness()
  before(h)
  const run = runSteamWarmupWith(h.deps, { startedInBackground: false, signal: h.controller.signal })
  await Promise.resolve()
  change(h)
  h.tasklist.resolve(processNames)
  await run
  return h
}

{
  const h = await runWith(() => undefined)
  assert.deepEqual(h.spawns, [{ executable: 'C:\\Steam\\steam.exe', args: ['-silent', '-nobigpicture'] }])
}
{
  const h = await runWith((x) => { x.state.warmupEnabled = false })
  assert.deepEqual(h.spawns, [], 'turning warm-up off while tasklist is pending prevents the spawn')
  assert.ok(h.logs.some((line) => line.includes('reason=disabled')))
}
{
  const h = await runWith((x) => { x.controller.abort() })
  assert.deepEqual(h.spawns, [], 'app shutdown while tasklist is pending prevents the spawn')
  assert.ok(h.logs.some((line) => line.includes('reason=cancelled')))
}
{
  const h = await runWith((x) => { x.state.gameLaunchActive = true })
  assert.deepEqual(h.spawns, [], 'a game launch that starts while tasklist is pending prevents the spawn')
  assert.ok(h.logs.some((line) => line.includes('reason=game-launch-active')))
}
{
  // Clic en un juego antes del timer: splash cancelable (fase launching), launchGame aún no corre.
  const h = await runWith(() => undefined, undefined, (x) => { x.state.sessionPhase = 'launching' })
  assert.deepEqual(h.spawns, [], 'a session in its cancelable splash blocks the warm-up')
  assert.ok(h.logs.some((line) => line.includes('reason=game-launch-active')))
}
{
  const h = await runWith((x) => { x.state.sessionPhase = 'launching' })
  assert.deepEqual(h.spawns, [], 'a session that starts while tasklist is pending blocks the spawn')
}
{
  // GeForce NOW pasa por GameSessionManager.startGeForceNow: fase launching/running.
  const h = await runWith((x) => { x.state.sessionPhase = 'running' })
  assert.deepEqual(h.spawns, [], 'an active GeForce NOW session blocks the spawn')
}
{
  // xCloud no pasa por el manager: cuenta su último lanzamiento.
  const h = await runWith((x) => { x.state.cloudLaunchedAt = NOW - 5_000 })
  assert.deepEqual(h.spawns, [], 'a recent xCloud launch blocks the spawn')
}
{
  const h = await runWith(() => undefined, undefined, (x) => { x.state.launcherVisible = false })
  assert.deepEqual(h.spawns, [], 'a hidden launcher window (tray/background) never warms up')
  assert.ok(h.logs.some((line) => line.includes('reason=launcher-hidden')))
}
{
  const h = await runWith((x) => { x.state.launcherVisible = false })
  assert.deepEqual(h.spawns, [], 'hiding the launcher while tasklist is pending blocks the spawn')
}
{
  const h = await runWith(() => undefined, [])
  assert.deepEqual(h.spawns, [], 'tasklist failure means unknown and skips the warm-up')
  assert.ok(h.logs.some((line) => line.includes('reason=steam-state-unknown')))
}
{
  const h = await runWith(() => undefined, ['System Idle Process', 'steam.exe'])
  assert.deepEqual(h.spawns, [])
  assert.ok(h.logs.some((line) => line.includes('reason=steam-running')))
}
{
  const h = await runWith((x) => { x.state.desktopModeEnabled = false })
  assert.deepEqual(h.spawns.map((spawn) => spawn.args), [['-silent']], 'desktop mode is read at spawn time')
}
{
  // Cancelado antes de empezar: ni siquiera consulta tasklist.
  const h = harness()
  let tasklistCalls = 0
  h.deps.listProcessNames = async () => { tasklistCalls += 1; return ['System Idle Process'] }
  h.controller.abort()
  await runSteamWarmupWith(h.deps, { startedInBackground: false, signal: h.controller.signal })
  assert.equal(tasklistCalls, 0)
  assert.deepEqual(h.spawns, [])
}

// El lanzamiento real de Steam pasa por el helper y marca el lanzamiento en curso.
const launcherSource = readFileSync('src/main/gameLauncher.ts', 'utf8')
assert.ok(!launcherSource.includes("['-silent', '-applaunch'"), 'gameLauncher still hardcodes -silent -applaunch')
assert.match(launcherSource, /steamLaunchArguments\(/)
assert.match(launcherSource, /export function gameLaunchActivity\(/)
const sessionSource = readFileSync('src/main/gameSessionManager.ts', 'utf8')
assert.match(sessionSource, /hasActiveLaunch\(\): boolean \{\s*return this\.status\.phase !== 'idle'/)
const ipcSource = readFileSync('src/main/ipcHandlers.ts', 'utf8')
assert.match(ipcSource, /isGameSessionActive: \(\) => gameSessionManager\.hasActiveLaunch\(\)/)
assert.match(ipcSource, /lastXCloudLaunchAt = Date\.now\(\)\s*\n\s*await xCloudWebService\.launch/)
assert.match(ipcSource, /isLauncherVisible: \(\) =>/)
const warmupSource = readFileSync('src/main/steam/steamWarmup.ts', 'utf8')
assert.match(warmupSource, /AbortController/, 'the scheduled warm-up can be cancelled while it runs')

console.log('steam warmup and desktop mode checks passed')
