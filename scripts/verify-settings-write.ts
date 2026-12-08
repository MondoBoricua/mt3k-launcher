import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { planSettingsWrite } from '../src/shared/settingsWritePlan.ts'

// 1. A snapshot with an unset RomM URL must not put `undefined` in the write.
const snapshot = { audioPreset: 'orbit', launcherMusic: true, rommEnabled: false, rommServerUrl: undefined }
const audioOff = planSettingsWrite({ ...snapshot, audioPreset: 'off' }, { audioPreset: 'off' })
assert.deepEqual(audioOff.values, { audioPreset: 'off', launcherMusic: true, rommEnabled: false })
assert.deepEqual(audioOff.deletions, [])

// 2. Clearing a key on purpose deletes it; a defined value is written.
const cleared = planSettingsWrite(
  { ...snapshot, rommServerUrl: undefined },
  { rommServerUrl: undefined }
)
assert.deepEqual(cleared.deletions, ['rommServerUrl'])
assert.equal('rommServerUrl' in cleared.values, false)
const configured = planSettingsWrite(
  { ...snapshot, rommServerUrl: 'https://romm.example.com' },
  { rommServerUrl: 'https://romm.example.com' }
)
assert.equal(configured.values.rommServerUrl, 'https://romm.example.com')
assert.deepEqual(configured.deletions, [])

// 3. Inputs are not mutated.
const frozenNext = Object.freeze({ a: 1, b: undefined })
const frozenPartial = Object.freeze({ b: undefined })
assert.deepEqual(planSettingsWrite(frozenNext, frozenPartial), { values: { a: 1 }, deletions: ['b'] })

// 4. Against the real store library: the raw snapshot throws and saves nothing
//    (the bug shipped in 0.1.4-mt3k.18 to .21), the plan saves the change.
const require = createRequire(import.meta.url)
const storeRequire = createRequire(require.resolve('electron-store'))
const { default: Conf } = (await import(pathToFileURL(storeRequire.resolve('conf')).href)) as {
  default: new (options: { cwd: string; configName: string; projectName: string }) => {
    set(values: Record<string, unknown>): void
    delete(key: string): void
    path: string
  }
}
const directory = await mkdtemp(join(tmpdir(), 'mt3k-settings-write-'))
try {
  const store = new Conf({ cwd: directory, configName: 'orbit-settings', projectName: 'mt3k-verify' })
  store.set({ audioPreset: 'orbit', launcherMusic: true })
  assert.throws(() => store.set({ ...snapshot, audioPreset: 'off' }), /rommServerUrl/)
  const afterFailure = JSON.parse(await readFile(store.path, 'utf8')) as Record<string, unknown>
  assert.equal(afterFailure.audioPreset, 'orbit')

  store.set(audioOff.values)
  for (const key of audioOff.deletions) store.delete(key)
  const afterPlan = JSON.parse(await readFile(store.path, 'utf8')) as Record<string, unknown>
  assert.equal(afterPlan.audioPreset, 'off')

  store.set(configured.values)
  store.set(cleared.values)
  for (const key of cleared.deletions) store.delete(key)
  const afterClear = JSON.parse(await readFile(store.path, 'utf8')) as Record<string, unknown>
  assert.equal('rommServerUrl' in afterClear, false)
} finally {
  await rm(directory, { recursive: true, force: true })
}

// 5. The settings handler writes through the plan, never the raw snapshot.
const handlers = readFileSync(new URL('../src/main/ipcHandlers.ts', import.meta.url), 'utf8')
assert.match(handlers, /planSettingsWrite\(next, partial\)/)
assert.doesNotMatch(handlers, /settingsStore\.set\(next\)/)

console.log('verify-settings-write: ok')
