import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  STEAM_DESKTOP_MODE_ARGUMENT,
  STEAM_WARMUP_DELAY_MS,
  decideSteamWarmup,
  isSteamClientProcessName,
  isSteamDesktopModeEnabled,
  isSteamWarmupEnabled,
  steamClientLaunchArguments,
  steamConsoleShowsBigPictureSince,
  steamWarmupStaticSkipReason
} from '../src/main/steam/steamClientLaunchPolicy.ts'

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

// Decisión de precalentar.
const ready = {
  platform: 'win32' as NodeJS.Platform,
  enabled: true,
  startedInBackground: false,
  hasInstalledSteamGames: true,
  steamExecutableFound: true
}
assert.equal(steamWarmupStaticSkipReason(ready), undefined)
assert.deepEqual(decideSteamWarmup({ ...ready, steamRunning: false }), { warmUp: true })
assert.deepEqual(decideSteamWarmup({ ...ready, steamRunning: true }), { warmUp: false, reason: 'steam-running' })
assert.deepEqual(decideSteamWarmup({ ...ready, enabled: false, steamRunning: false }), { warmUp: false, reason: 'disabled' })
assert.deepEqual(
  decideSteamWarmup({ ...ready, startedInBackground: true, steamRunning: false }),
  { warmUp: false, reason: 'started-in-background' }
)
assert.deepEqual(
  decideSteamWarmup({ ...ready, hasInstalledSteamGames: false, steamRunning: false }),
  { warmUp: false, reason: 'no-installed-steam-games' }
)
assert.deepEqual(
  decideSteamWarmup({ ...ready, steamExecutableFound: false, steamRunning: false }),
  { warmUp: false, reason: 'steam-not-found' }
)
assert.deepEqual(
  decideSteamWarmup({ ...ready, platform: 'darwin', steamRunning: false }),
  { warmUp: false, reason: 'unsupported-platform' }
)
// Las condiciones baratas se deciden antes de preguntar si Steam corre (tasklist).
assert.equal(steamWarmupStaticSkipReason({ ...ready, enabled: false }), 'disabled')
assert.ok(STEAM_WARMUP_DELAY_MS >= 10_000, 'el precalentado no compite con el arranque')

// Proceso de Steam en la lista de tasklist.
assert.equal(isSteamClientProcessName(['explorer.exe', 'Steam.exe']), true)
assert.equal(isSteamClientProcessName(['steamwebhelper.exe', 'explorer.exe']), false)
assert.equal(isSteamClientProcessName([]), false)

// Big Picture en console_log.txt (formato real medido en la Ally, hora local).
const consoleLog = [
  '[2026-12-06 09:29:58] Loaded Config for Last Resort Path for App ID 769, Controller 0: ...',
  '[2026-12-06 09:30:31] ExecCommandLine: ""C:\\Program Files (x86)\\Steam\\steam.exe" -silent -applaunch 204450"',
  '[2026-12-06 09:31:42] Loaded Config for Last Resort Path for App ID 769, Controller 0: ...'
].join('\r\n')
assert.equal(steamConsoleShowsBigPictureSince(consoleLog, new Date(2026, 11, 6, 9, 31, 0)), true)
assert.equal(steamConsoleShowsBigPictureSince(consoleLog, new Date(2026, 11, 6, 9, 31, 43)), false)
assert.equal(steamConsoleShowsBigPictureSince('', new Date(0)), false)
assert.equal(steamConsoleShowsBigPictureSince('garbage line', new Date(0)), false)

// El lanzamiento real de Steam pasa por el helper, no por un arreglo fijo.
const launcherSource = readFileSync('src/main/gameLauncher.ts', 'utf8')
assert.ok(!launcherSource.includes("['-silent', '-applaunch'"), 'gameLauncher still hardcodes -silent -applaunch')
assert.match(launcherSource, /steamLaunchArguments\(/)

console.log('steam warmup and desktop mode checks passed')
