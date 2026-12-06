import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { GameProvider, SteamLaunchStage } from '@shared/ipc'
import {
  INITIAL_STEAM_LAUNCH_PROGRESS,
  reduceSteamLaunchProgress,
  steamLaunchProgressAt,
  steamLaunchStage,
  type SteamLaunchProgressState
} from './steamLaunchProgressPolicy'

/** Polling faster than the process sampler would only add file I/O. */
const STEAM_PROGRESS_POLL_INTERVAL_MS = 1_000
/** Bounds one read; a larger jump keeps only the newest lines. */
const MAX_READ_BYTES = 1024 * 1024

function isMissingFile(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
}

/** A Steam line is short; anything longer is a broken write, not a line. */
export const MAX_PARTIAL_LINE_CHARS = 64 * 1024

type FileHandle = Awaited<ReturnType<typeof open>>

async function openIfPresent(path: string): Promise<FileHandle | undefined> {
  try {
    return await open(path, 'r')
  } catch (error) {
    if (isMissingFile(error)) return undefined
    throw error
  }
}

/**
 * Reads only what was appended to a log since it was primed. Identity and size
 * come from the open handle, so a rotation between stat and read cannot mix
 * two files. A file that is truncated, replaced, or appears after priming is
 * new content and is read from its start. If priming failed (e.g. the log was
 * locked), the next successful access primes instead of emitting history.
 */
export class IncrementalLogTail {
  private offset = 0
  private identity: string | undefined
  private primed = false
  private decoder = new StringDecoder('utf8')
  private partial = ''
  private discardFragment = false
  readonly path: string

  constructor(path: string) {
    this.path = path
  }

  async prime(): Promise<void> {
    this.primed = false
    const handle = await openIfPresent(this.path)
    if (!handle) {
      this.restart(undefined)
      this.primed = true
      return
    }
    try {
      const details = await handle.stat()
      this.restart(`${details.ino}:${details.birthtimeMs}`)
      this.offset = Number(details.size)
      this.primed = true
    } finally {
      await handle.close()
    }
  }

  async readNewLines(): Promise<string[]> {
    if (!this.primed) {
      await this.prime()
      return []
    }
    const handle = await openIfPresent(this.path)
    if (!handle) {
      this.restart(undefined)
      return []
    }
    try {
      const details = await handle.stat()
      const size = Number(details.size)
      const identity = `${details.ino}:${details.birthtimeMs}`
      if ((this.identity !== undefined && identity !== this.identity) || size < this.offset) {
        this.restart(identity)
      }
      this.identity = identity
      return size === this.offset ? [] : await this.readRange(handle, size)
    } finally {
      await handle.close()
    }
  }

  /** Characters held for a line whose newline has not been written yet. */
  pendingLength(): number {
    return this.partial.length
  }

  private restart(identity: string | undefined): void {
    this.offset = 0
    this.identity = identity
    this.decoder = new StringDecoder('utf8')
    this.partial = ''
    this.discardFragment = false
  }

  private async readRange(handle: FileHandle, size: number): Promise<string[]> {
    const skipped = size - this.offset > MAX_READ_BYTES
    const start = skipped ? size - MAX_READ_BYTES : this.offset
    if (skipped) {
      this.decoder = new StringDecoder('utf8')
      this.partial = ''
      this.discardFragment = true
    }
    const buffer = Buffer.alloc(size - start)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
    this.offset = start + bytesRead
    return this.splitLines(this.decoder.write(buffer.subarray(0, bytesRead)))
  }

  private splitLines(text: string): string[] {
    const lines = (this.partial + text).split(/\r?\n/)
    this.partial = lines.pop() ?? ''
    // The first fragment after skipping ahead or dropping an oversized partial
    // is the tail of a line that was never seen whole.
    if (this.discardFragment && lines.length > 0) {
      lines.shift()
      this.discardFragment = false
    }
    if (this.partial.length > MAX_PARTIAL_LINE_CHARS) {
      this.partial = ''
      this.discardFragment = true
    }
    return lines.filter((line) => line.length > 0)
  }
}

export interface SteamLaunchProgressReading {
  state: SteamLaunchProgressState
  /** Undefined until Steam has written anything since the launch. */
  stage?: SteamLaunchStage
  /** Latest moment Steam showed progress for this launch. */
  progressAt?: number
}

/** Steam's progress only matters where MT3K hands a launch to Steam on Windows. */
export function shouldTrackSteamLaunchProgress(
  platform: NodeJS.Platform,
  provider: GameProvider | undefined,
  appId: number | undefined
): boolean {
  return platform === 'win32' && provider === 'steam' && Number.isSafeInteger(appId) && (appId ?? 0) > 0
}

/** Follows Steam's console and content logs for one launch of one app. */
export class SteamLaunchProgressMonitor {
  private readonly consoleLog: IncrementalLogTail
  private readonly contentLog: IncrementalLogTail
  private state: SteamLaunchProgressState = INITIAL_STEAM_LAUNCH_PROGRESS
  private lastPollAt: number | undefined
  private lastReading: SteamLaunchProgressReading | undefined
  private reportedFailure = false
  private readonly appId: number
  private readonly startedAt: number
  private readonly log: (message: string) => void

  constructor(
    steamPath: string,
    appId: number,
    startedAt: number,
    log: (message: string) => void = () => undefined
  ) {
    this.appId = appId
    this.startedAt = startedAt
    this.log = log
    this.consoleLog = new IncrementalLogTail(join(steamPath, 'logs', 'console_log.txt'))
    this.contentLog = new IncrementalLogTail(join(steamPath, 'logs', 'content_log.txt'))
  }

  async prime(): Promise<void> {
    await Promise.all([this.consoleLog, this.contentLog].map((tail) => this.guard(tail, () => tail.prime())))
  }

  async poll(now: number): Promise<SteamLaunchProgressReading> {
    if (this.lastReading && this.lastPollAt !== undefined &&
        now - this.lastPollAt < STEAM_PROGRESS_POLL_INTERVAL_MS) {
      return this.lastReading
    }
    this.lastPollAt = now
    const [consoleLines, contentLines] = await Promise.all([
      this.guard(this.consoleLog, () => this.consoleLog.readNewLines()),
      this.guard(this.contentLog, () => this.contentLog.readNewLines())
    ])
    this.state = reduceSteamLaunchProgress(
      reduceSteamLaunchProgress(this.state, {
        source: 'console', lines: consoleLines ?? [], appId: this.appId, readAt: now
      }),
      { source: 'content', lines: contentLines ?? [], appId: this.appId, readAt: now }
    )
    this.lastReading = {
      state: this.state,
      stage: this.hasSteamOutput() ? steamLaunchStage(this.state) : undefined,
      progressAt: steamLaunchProgressAt(this.state, { startedAt: this.startedAt, now })
    }
    return this.lastReading
  }

  private hasSteamOutput(): boolean {
    return this.state.lastClientActivityAt !== undefined || this.state.lastContentActivityAt !== undefined
  }

  /** A locked or unreadable log degrades to the default 60 s behaviour. */
  private async guard<T>(tail: IncrementalLogTail, read: () => Promise<T>): Promise<T | undefined> {
    try {
      return await read()
    } catch (error) {
      if (!this.reportedFailure) {
        this.reportedFailure = true
        this.log(`path=${tail.path} error=${error instanceof Error ? error.message : String(error)}`)
      }
      return undefined
    }
  }
}
