/** Exercise the actual service and repository with in-memory settings/storage and deferred CLI results. */
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const settings = { moonlightEnabled: true, moonlightHosts: ['pc'] }
const pending: Array<(error?: Error) => void> = []
const globals = globalThis as typeof globalThis & { moonlightTestSettings: typeof settings; moonlightTestCli: Function }
globals.moonlightTestSettings = settings
globals.moonlightTestCli = (_exe: string, _args: string[], _options: unknown, callback: Function) => {
  pending.push((error) => callback(error ?? null, { stdout: 'Desktop\n', stderr: '' }))
}
const moduleUrl = (source: string) => 'data:text/javascript,' + encodeURIComponent(source)
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'electron') return { url: moduleUrl('export const app={on(){}}; export const shell={}'), shortCircuit: true }
    if (specifier === 'electron-store') return { url: moduleUrl('export default class Store { constructor({defaults}) { this.store=structuredClone(defaults) } get(key){return this.store[key]} }'), shortCircuit: true }
    if (specifier.endsWith('/settingsStore')) return { url: moduleUrl('export const settingsStore={get:k=>globalThis.moonlightTestSettings[k],set:(k,v)=>globalThis.moonlightTestSettings[k]=v}'), shortCircuit: true }
    if (specifier === 'node:child_process' && context.parentURL?.includes('/moonlightService.ts')) return { url: moduleUrl('export const execFile=(...args)=>globalThis.moonlightTestCli(...args); export const spawn=()=>{}'), shortCircuit: true }
    if (specifier.startsWith('@shared/')) return next(pathToFileURL(resolve('src/shared', specifier.slice(8) + '.ts')).href, context)
    if (specifier.startsWith('.') && !/\.[a-z0-9]+$/i.test(specifier)) return next(specifier + '.ts', context)
    return next(specifier, context)
  }
})
try {
  const { MoonlightService } = await import('../src/main/moonlight/moonlightService.ts')
  const { gameRepository } = await import('../src/main/library/gameRepository.ts')
  const service = new MoonlightService()
  Object.assign(service, { isSupported: () => true, executablePath: process.execPath, ensureDetection: async () => service.getStatus() })
  const start = async () => {
    const promise = service.refresh(true)
    await new Promise<void>((done) => setImmediate(done))
    return { promise }
  }
  // Use independent assertions so both defects are reproduced in the red run.
  const checks: Array<[string, () => Promise<void>]> = [
    ['pending refresh cannot revive disabled provider', async () => {
      const { promise } = await start()
      settings.moonlightEnabled = false
      service.clearLibrary()
      pending.shift()!()
      await promise
      assert.equal(gameRepository.getGamesByProvider('moonlight').length, 0)
      }],
    ['pending refresh cannot revive removed host', async () => {
      settings.moonlightEnabled = true
      const older = await start()
      settings.moonlightHosts = []
      await service.refresh(true)
      pending.shift()!()
      await older.promise
      assert.equal(gameRepository.getGamesByProvider('moonlight').length, 0)
    }],
    ['temporary failure and disable preserve playtime on reimport', async () => {
      settings.moonlightEnabled = true
      settings.moonlightHosts = ['pc']
      const first = await start()
      pending.shift()!()
      await first.promise
      const game = gameRepository.getGamesByProvider('moonlight')[0]
      assert.ok(game)
      gameRepository.recordGameSession(game.id, 120, Date.now())
      const failed = await start()
      pending.shift()!(new Error('offline'))
      await failed.promise
      assert.equal(gameRepository.getGamesByProvider('moonlight').length, 0)
      const second = await start()
      pending.shift()!()
      await second.promise
      assert.equal(gameRepository.getGame(game.id)?.playtimeSeconds, 120)
      settings.moonlightEnabled = false
      service.clearLibrary()
      assert.equal(gameRepository.getGamesByProvider('moonlight').length, 0)
      settings.moonlightEnabled = true
      const third = await start()
      pending.shift()!()
      await third.promise
      assert.equal(gameRepository.getGame(game.id)?.playtimeSeconds, 120)
    }]
  ]
  let failed = 0
  for (const [name, check] of checks) {
    try { await check(); console.log('PASS:', name) }
    catch (error) { failed++; console.error('FAIL:', name, error) }
  }
  assert.equal(failed, 0)
} finally {
  hooks.deregister()
  delete (globals as Partial<typeof globals>).moonlightTestSettings
  delete (globals as Partial<typeof globals>).moonlightTestCli
}
