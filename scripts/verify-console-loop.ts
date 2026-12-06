import assert from 'node:assert/strict'
import { launchInputReady, ownsSessionRoot, musicRetryDelay } from '../src/shared/consoleSessionPolicy.ts'
import {
  handleTitleMusicMediaRequest, registerTitleMusicStream, setTitleMusicSessionActive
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
