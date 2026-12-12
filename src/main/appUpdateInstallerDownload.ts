import { createHash, randomUUID } from 'node:crypto'
import { constants as fsConstants, createReadStream } from 'node:fs'
import { copyFile, link, mkdir, open, rm, stat } from 'node:fs/promises'
import { join, parse } from 'node:path'

/** What the release manifest promises about the installer, already validated by the update policy. */
export interface InstallerAsset {
  name: string
  size: number
  /** Lowercase hex SHA-256 published by GitHub for the asset. */
  digest: string
  downloadUrl: string
}

export type InstallerDownloadFailure = 'download-failed' | 'verification-failed' | 'save-failed'

export class InstallerDownloadError extends Error {
  readonly reason: InstallerDownloadFailure

  constructor(reason: InstallerDownloadFailure, message: string) {
    super(message)
    this.name = 'InstallerDownloadError'
    this.reason = reason
  }
}

export interface InstallerDownloadRequest {
  asset: InstallerAsset
  /** Folder the user can reach, normally Downloads. */
  directory: string
  /** Private folder of the app where the download is written and checked before it is published. */
  stagingDirectory: string
  /** Replaceable for tests; a volume without hard links makes `link` fail and `copyFile` take over. */
  fileSystem?: Partial<Pick<typeof import('node:fs/promises'), 'link' | 'copyFile'>>
  userAgent: string
  signal: AbortSignal
  /** Resolves redirects to a URL on an allowed host, or rejects. */
  resolveUrl: (url: string, signal: AbortSignal) => Promise<string>
  fetchResolved: (
    url: string,
    init: { headers: Record<string, string>; signal: AbortSignal }
  ) => Promise<Response>
  onProgress?: (transferredBytes: number) => void
  onVerifying?: () => void
  stallTimeoutMs?: number
  connectTimeoutMs?: number
  retryDelaysMs?: readonly number[]
}

export interface InstallerDownloadResult {
  path: string
  fileName: string
  /** True when a verified copy was already in the folder and nothing was downloaded. */
  reused: boolean
}

const SAFE_INSTALLER_NAME = /^[a-zA-Z0-9._-]{1,180}\.exe$/
const DEFAULT_STALL_TIMEOUT_MS = 45_000
const DEFAULT_CONNECT_TIMEOUT_MS = 30_000
const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [2_000, 6_000]
const MAX_NAME_ATTEMPTS = 50
/** Name of the staged download; the update cache cleanup recognises it. */
export const MANUAL_INSTALLER_PART_PATTERN = /^manual-installer-[a-f0-9-]{36}\.part$/

function errorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error
    ? String((error as { code: unknown }).code)
    : undefined
}

async function sizeOf(path: string): Promise<number | null> {
  try {
    const info = await stat(path)
    return info.isFile() ? info.size : -1
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null
    throw error
  }
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function matchesAsset(path: string, asset: InstallerAsset): Promise<boolean> {
  try {
    return (await sizeOf(path)) === asset.size && (await sha256Of(path)) === asset.digest
  } catch {
    // An unreadable file is simply not a usable copy; a new name is picked instead.
    return false
  }
}

function numberedName(name: string, index: number): string {
  if (index === 0) return name
  const { name: stem, ext } = parse(name)
  return `${stem}-${index + 1}${ext}`
}

function wait(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal.aborted) {
      rejectPromise(new Error('Installer download aborted'))
      return
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      rejectPromise(new Error('Installer download aborted'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolvePromise()
    }, milliseconds)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** Reads one chunk, failing when the server goes silent for too long. */
function readWithStallTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  stallTimeoutMs: number,
  abort: () => void
): Promise<ReadableStreamReadResult<Uint8Array>> {
  return new Promise((resolveRead, rejectRead) => {
    const timer = setTimeout(() => {
      abort()
      rejectRead(new Error('Installer download stalled'))
    }, stallTimeoutMs)
    reader.read().then(
      (result) => {
        clearTimeout(timer)
        resolveRead(result)
      },
      (error) => {
        clearTimeout(timer)
        rejectRead(error)
      }
    )
  })
}

/** One full transfer into `partialPath`; returns the SHA-256 of what was written. */
async function transferOnce(request: InstallerDownloadRequest, partialPath: string): Promise<string> {
  const { asset, signal } = request
  const attempt = new AbortController()
  const onOuterAbort = (): void => attempt.abort()
  signal.addEventListener('abort', onOuterAbort, { once: true })
  if (signal.aborted) attempt.abort()
  const connectTimer = setTimeout(
    () => attempt.abort(),
    request.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
  )
  try {
    let response: Response
    try {
      const resolvedUrl = await request.resolveUrl(asset.downloadUrl, attempt.signal)
      response = await request.fetchResolved(resolvedUrl, {
        headers: { Accept: 'application/octet-stream', 'User-Agent': request.userAgent },
        signal: attempt.signal
      })
    } finally {
      clearTimeout(connectTimer)
    }
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error(`Unexpected installer download response (${response.status})`)
    }
    const contentLength = Number(response.headers.get('content-length'))
    if (Number.isFinite(contentLength) && contentLength > 0 && contentLength !== asset.size) {
      await response.body.cancel().catch(() => undefined)
      throw new Error('Installer download length does not match the release')
    }
    const hash = createHash('sha256')
    const reader = response.body.getReader()
    const file = await open(partialPath, 'w').catch(async (error) => {
      await reader.cancel().catch(() => undefined)
      throw error
    })
    let transferred = 0
    try {
      while (true) {
        const chunk = await readWithStallTimeout(
          reader,
          request.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS,
          () => attempt.abort()
        )
        if (chunk.done) break
        if (!chunk.value || chunk.value.byteLength === 0) continue
        if (transferred + chunk.value.byteLength > asset.size) {
          throw new Error('Installer download exceeds the declared size')
        }
        let offset = 0
        while (offset < chunk.value.byteLength) {
          const { bytesWritten } = await file.write(
            chunk.value,
            offset,
            chunk.value.byteLength - offset
          )
          if (bytesWritten <= 0) throw new Error('Installer download could not be written')
          offset += bytesWritten
        }
        hash.update(chunk.value)
        transferred += chunk.value.byteLength
        request.onProgress?.(transferred)
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined)
      throw error
    } finally {
      reader.releaseLock()
      await file.close()
    }
    if (transferred !== asset.size) throw new Error('Installer download is incomplete')
    return hash.digest('hex')
  } finally {
    clearTimeout(connectTimer)
    signal.removeEventListener('abort', onOuterAbort)
  }
}

/** Gives the staged file its place in the folder. A hard link is the same
 * verified file under a second name; where the volume cannot link, the copy is
 * exclusive and is checked again before it counts. Throws EEXIST when the name is taken. */
async function placeVerified(
  request: InstallerDownloadRequest,
  stagedPath: string,
  path: string
): Promise<void> {
  const linkFile = request.fileSystem?.link ?? link
  const copy = request.fileSystem?.copyFile ?? copyFile
  try {
    await linkFile(stagedPath, path)
    return
  } catch (error) {
    if (errorCode(error) === 'EEXIST') throw error
  }
  try {
    await copy(stagedPath, path, fsConstants.COPYFILE_EXCL)
  } catch (error) {
    // EEXIST means the file was there before and is not ours to touch.
    if (errorCode(error) !== 'EEXIST') await rm(path, { force: true }).catch(() => undefined)
    throw error
  }
  if (!(await matchesAsset(path, request.asset))) {
    await rm(path, { force: true }).catch(() => undefined)
    throw new Error('The copied installer does not match the verified download')
  }
}

/** Publishes the verified file under a name nothing else holds; never replaces a file. */
async function publishWithoutReplacing(
  request: InstallerDownloadRequest,
  stagedPath: string
): Promise<InstallerDownloadResult> {
  const { asset, directory } = request
  for (let index = 0; index < MAX_NAME_ATTEMPTS; index++) {
    const fileName = numberedName(asset.name, index)
    const path = join(directory, fileName)
    try {
      await placeVerified(request, stagedPath, path)
      return { path, fileName, reused: false }
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error
      if (await matchesAsset(path, asset)) return { path, fileName, reused: true }
    }
  }
  throw new Error('No free file name for the installer')
}

/**
 * Saves the release installer where the user can run it by hand. The download
 * is written to a private file of the app, the closed file is compared with the
 * size and SHA-256 GitHub publishes for the asset, and only then does it appear
 * in the folder under its real name. A failed, cancelled or tampered download
 * never leaves a runnable file behind, and no existing file is replaced.
 */
export async function downloadVerifiedInstaller(
  request: InstallerDownloadRequest
): Promise<InstallerDownloadResult> {
  const { asset, directory, signal } = request
  const aborted = (): InstallerDownloadError =>
    new InstallerDownloadError('download-failed', 'Installer download aborted')
  if (!SAFE_INSTALLER_NAME.test(asset.name) || !/^[a-f0-9]{64}$/.test(asset.digest)) {
    throw new InstallerDownloadError('download-failed', 'Unsafe installer asset')
  }
  if (signal.aborted) throw aborted()
  try {
    await mkdir(directory, { recursive: true })
    await mkdir(request.stagingDirectory, { recursive: true })
  } catch {
    throw new InstallerDownloadError('save-failed', 'The download folder is not available')
  }
  const existing = join(directory, asset.name)
  if (await matchesAsset(existing, asset)) {
    if (signal.aborted) throw aborted()
    return { path: existing, fileName: asset.name, reused: true }
  }

  // A fresh name per download, created exclusively: nothing that was already there is ever written or removed.
  const stagedPath = join(request.stagingDirectory, `manual-installer-${randomUUID()}.part`)
  try {
    await (await open(stagedPath, 'wx')).close()
  } catch {
    throw new InstallerDownloadError('save-failed', 'The installer could not be written')
  }
  const retryDelays = request.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS
  try {
    let streamDigest: string | undefined
    for (let attemptIndex = 0; streamDigest === undefined; attemptIndex++) {
      try {
        streamDigest = await transferOnce(request, stagedPath)
      } catch (error) {
        const code = errorCode(error)
        if (code === 'EACCES' || code === 'EPERM' || code === 'ENOSPC' || code === 'EROFS') {
          throw new InstallerDownloadError('save-failed', 'The installer could not be written')
        }
        const delay = retryDelays[attemptIndex]
        if (signal.aborted || delay === undefined) {
          throw new InstallerDownloadError(
            'download-failed',
            error instanceof Error ? error.message : 'Installer download failed'
          )
        }
        await wait(delay, signal).catch(() => {
          throw aborted()
        })
      }
    }
    request.onVerifying?.()
    // The closed file is what gets published, so it is the file that is checked, not only the stream.
    if (streamDigest !== asset.digest || !(await matchesAsset(stagedPath, asset))) {
      throw new InstallerDownloadError(
        'verification-failed',
        'The installer does not match the published SHA-256'
      )
    }
    if (signal.aborted) throw aborted()
    try {
      return await publishWithoutReplacing(request, stagedPath)
    } catch {
      throw new InstallerDownloadError('save-failed', 'The installer could not be saved')
    }
  } finally {
    await rm(stagedPath, { force: true }).catch(() => undefined)
  }
}
