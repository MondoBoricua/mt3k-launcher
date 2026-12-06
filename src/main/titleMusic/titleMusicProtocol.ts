import { createHash, randomUUID } from 'node:crypto'
import type { TitleMusicAudioSource } from './titleMusicSabrService'
import { titleMusicStreamExtension } from '../../shared/titleMusicAudio'
import { musicRetryDelay } from '../../shared/consoleSessionPolicy'

let playback = new AbortController()
export function titleMusicPlaybackSignal(): AbortSignal {
  return playback.signal
}
const failures = new Map<string, { count: number; until: number }>()

export function setTitleMusicSessionActive(active: boolean): void {
  if (active) {
    playback.abort()
  } else if (playback.signal.aborted) {
    playback = new AbortController()
  }
}

const STREAM_LIFETIME_MS = 25 * 60_000
const MAX_STREAMS = 100
const STREAM_PATH = /^\/([a-f0-9]{64})\.(?:webm|m4a)$/u
const streams = new Map<string, { source: TitleMusicAudioSource; expiresAt: number }>()

function pruneStreams(now = Date.now()): void {
  for (const [token, stream] of streams) {
    if (stream.expiresAt <= now) streams.delete(token)
  }
  while (streams.size > MAX_STREAMS) {
    const oldest = streams.keys().next().value
    if (typeof oldest !== 'string') break
    streams.delete(oldest)
  }
}

export function registerTitleMusicStream(source: TitleMusicAudioSource): string {
  pruneStreams()
  const token = createHash('sha256')
    .update(`${source.videoId}\0${randomUUID()}`)
    .digest('hex')
  streams.set(token, { source, expiresAt: Date.now() + STREAM_LIFETIME_MS })
  pruneStreams()
  return `orbit-media://title-music/${token}.${titleMusicStreamExtension(source.mimeType)}`
}

function streamForRequest(value: string): TitleMusicAudioSource | undefined {
  try {
    const url = new URL(value)
    if (
      url.protocol !== 'orbit-media:' ||
      url.hostname !== 'title-music' ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash
    ) {
      return undefined
    }
    const token = STREAM_PATH.exec(url.pathname)?.[1]
    if (!token) return undefined
    const stream = streams.get(token)
    if (!stream || stream.expiresAt <= Date.now()) {
      if (stream) streams.delete(token)
      return undefined
    }
    return stream.source
  } catch {
    return undefined
  }
}

function responseHeaders(mimeType: string): HeadersInit {
  return {
    'accept-ranges': 'none',
    'cache-control': 'no-store',
    'content-type': mimeType
  }
}

export function clearMusicFailure(key: string): void {
  failures.delete(key)
}

export function musicCoolingDown(key: string): boolean {
  return (failures.get(key)?.until ?? 0) > Date.now()
}

export function recordMusicFailure(key: string, phase: 'prepare' | 'stream' | 'resolve'): void {
  const count = phase === 'resolve' ? 1 : (failures.get(key)?.count ?? 0) + 1
  const delay = musicRetryDelay(count)
  failures.delete(key)
  failures.set(key, { count, until: Date.now() + delay })
  if (failures.size > MAX_STREAMS) failures.delete(failures.keys().next().value!)
  console.warn(`[title-music] ${phase} failed; cooldownMs=${delay}`)
}

export async function prepareWithMusicBackoff<T>(videoId: string, prepare: (id: string) => Promise<T>): Promise<T | null> {
  const signal = titleMusicPlaybackSignal()
  if (signal.aborted || musicCoolingDown(videoId)) return null
  try {
    const source = await prepare(videoId)
    return signal.aborted ? null : source
  } catch {
    if (!signal.aborted) recordMusicFailure(videoId, 'prepare')
    return null
  }
}

export function handleTitleMusicMediaRequest(request: Request): Promise<Response> | undefined {
  const source = streamForRequest(request.url)
  if (!source) return undefined
  if (request.method === 'HEAD') {
    return Promise.resolve(new Response(null, { status: 200, headers: responseHeaders(source.mimeType) }))
  }
  if (request.method !== 'GET') {
    return Promise.resolve(new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } }))
  }
  if (request.signal.aborted || playback.signal.aborted || musicCoolingDown(source.videoId)) {
    return Promise.resolve(new Response(null, { status: 503 }))
  }
  const signal = AbortSignal.any([playback.signal, request.signal])
  const recordFailure = (): void => {
    if (!signal.aborted) recordMusicFailure(source.videoId, 'stream')
  }
  return source.open().then(({ abort, mimeType, stream }) => {
    const reader = stream.getReader()
    const cleanup = (): void => {
      signal.removeEventListener('abort', stop)
    }
    const stop = (): void => {
      cleanup()
      void reader.cancel().catch(() => undefined)
      abort()
    }
    if (signal.aborted) {
      stop()
      return new Response(null, { status: 503 })
    }
    signal.addEventListener('abort', stop, { once: true })
    return new Response(new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read()
          if (done) {
            cleanup()
            if (!signal.aborted) clearMusicFailure(source.videoId)
            controller.close()
          } else {
            controller.enqueue(value)
          }
        } catch (error) {
          recordFailure()
          stop()
          controller.error(error)
        }
      },
      cancel: stop
    }), { headers: responseHeaders(mimeType) })
  }).catch(() => {
    recordFailure()
    return new Response(null, { status: 502 })
  })
}
