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

export function handleTitleMusicMediaRequest(request: Request): Promise<Response> | undefined {
  const source = streamForRequest(request.url)
  if (!source) return undefined
  if (request.method === 'HEAD') {
    return Promise.resolve(new Response(null, { status: 200, headers: responseHeaders(source.mimeType) }))
  }
  if (request.method !== 'GET') {
    return Promise.resolve(new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } }))
  }
  const previous = failures.get(source.videoId)
  if (request.signal.aborted || playback.signal.aborted || (previous && previous.until > Date.now())) {
    return Promise.resolve(new Response(null, { status: 503 }))
  }
  const signal = AbortSignal.any([playback.signal, request.signal])
  const recordFailure = (): void => {
    if (signal.aborted) return
    const count = (failures.get(source.videoId)?.count ?? 0) + 1
    failures.delete(source.videoId)
    failures.set(source.videoId, { count, until: Date.now() + musicRetryDelay(count) })
    if (failures.size > MAX_STREAMS) failures.delete(failures.keys().next().value!)
    console.warn(`[title-music] Stream failed; cooldownMs=${musicRetryDelay(count)}`)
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
            if (!signal.aborted) failures.delete(source.videoId)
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
