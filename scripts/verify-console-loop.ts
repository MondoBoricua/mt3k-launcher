import assert from 'node:assert/strict'
import { launchInputReady, ownsSessionRoot, musicRetryDelay } from '../src/shared/consoleSessionPolicy.ts'
import {
  handleTitleMusicMediaRequest, musicCoolingDown, recordMusicFailure, prepareWithMusicBackoff, registerTitleMusicStream, setTitleMusicSessionActive
} from '../src/main/titleMusic/titleMusicProtocol.ts'

assert.equal(launchInputReady(100, 1599), false)
assert.equal(launchInputReady(100, 1600), true)
assert.equal(launchInputReady(undefined, 3000), false)
const root = { pid: 52, created: 101, dispatch: 100, inBaseline: false,
  direct: false, providerReported: false, exactPath: false }
assert.equal(ownsSessionRoot(root), false)
for (const key of ['direct', 'providerReported', 'exactPath']) {
  const owned = { ...root, [key]: true }
  assert.equal(ownsSessionRoot(owned), true)
  assert.equal(ownsSessionRoot({ ...owned, pid: -1 }), false)
  assert.equal(ownsSessionRoot({ ...owned, created: 99 }), false)
  assert.equal(ownsSessionRoot({ ...owned, inBaseline: true }), false)
}
assert.deepEqual([1, 2, 3, 20].map(musicRetryDelay), [30000, 60000, 120000, 900000])
let aborted = 0
let opened = 0
const source = {
  videoId: 'test', mimeType: 'audio/webm',
  open: async () => {
    opened++
    return { mimeType: 'audio/webm', abort: () => { aborted++ }, stream: new ReadableStream<Uint8Array>() }
  }
}
const request = new Request(registerTitleMusicStream(source))
const response = await handleTitleMusicMediaRequest(request)
assert.equal(response?.status, 200)
setTitleMusicSessionActive(true)
assert.equal(aborted, 1)
assert.equal((await handleTitleMusicMediaRequest(request))?.status, 503)
assert.equal(opened, 1)
setTitleMusicSessionActive(false)
const broken = registerTitleMusicStream({ ...source, open: async () => { throw new Error() } })
assert.equal((await handleTitleMusicMediaRequest(new Request(broken)))?.status, 502)
assert.equal((await handleTitleMusicMediaRequest(request))?.status, 503)
assert.equal(opened, 1)
console.log('Console loop: input guard, process ownership, retry bounds, stream cancellation and per-video cooldown passed.')

const { default: verifySessionManager } = await import('./verify-session-manager.cjs')
await verifySessionManager(await import('../src/shared/consoleSessionPolicy.ts'))
const { highestOwnedRoot } = await import('../src/shared/consoleSessionPolicy.ts')
const child = { pid: 34, created: 120 }, parent = { pid: 32, created: 100 }
const rows = new Map([[34, { ParentProcessId: 33, StartedAt: 120 }],
  [33, { ParentProcessId: 32, StartedAt: 110 }], [32, { ParentProcessId: 1, StartedAt: 100 }]])
assert.equal(highestOwnedRoot([child, parent], rows, child), parent)
assert.equal(highestOwnedRoot([child], rows), child)
rows.set(33, { ParentProcessId: 32, StartedAt: 140 })
assert.equal(highestOwnedRoot([child, parent], rows), child)
console.log('Manager close retry, concurrent exclusion and highest owned root passed.')

let prepares = 0
const failPreparation = async () => { prepares++; throw new Error('unavailable') }
assert.equal(await prepareWithMusicBackoff('audio-1', failPreparation), null)
assert.equal(await prepareWithMusicBackoff('audio-1', failPreparation), null)
assert.equal(prepares, 1, 'preparation uses the same per-video cooldown as playback')
setTitleMusicSessionActive(true)
assert.equal(await prepareWithMusicBackoff('audio-2', failPreparation), null)
assert.equal(prepares, 1)
setTitleMusicSessionActive(false)
console.log('Title music: preparation failure cooldown and session suspension passed.')

const realNow = Date.now
let clock = realNow()
try {
  Date.now = () => clock
  for (let attempt = 0; attempt < 3; attempt++) {
    recordMusicFailure('game:offline', 'resolve')
    assert.equal(musicCoolingDown('game:offline'), true)
    clock += 30_000
    assert.equal(musicCoolingDown('game:offline'), false)
  }
} finally {
  Date.now = realNow
}
console.log('Game music resolution retries after 30 seconds even after repeated network failures.')
