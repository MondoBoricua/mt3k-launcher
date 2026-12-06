import { open, stat } from 'node:fs/promises'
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

/**
 * Reads only what was appended to a log since the previous call. Truncation,
 * rotation (a different file under the same name) and a missing file restart
 * cleanly at the beginning of whatever file exists next.
 */
export class IncrementalLogTail {
  private offset = 0
  private identity: string | undefined
  private decoder = new StringDecoder('utf8')
  private partial = ''
  readonly path: string

  constructor(path: string) {
    this.path = path
  }

  /** Starts after the current end so earlier sessions never count as progress. */
  async prime(): Promise<void> {
    try {
      const details = await stat(this.path)
      this.offset = details.size
      this.identity = `${details.ino}:${details.birthtimeMs}`
    } catch (error) {
      if (!isMissingFile(error)) throw error
      this.restart(undefined)
    }
  }

  async readNewLines(): Promise<string[]> {
    let details: Awaited<ReturnType<typeof stat>>
    try {
      details = await stat(this.path)
    } catch (error) {
      if (!isMissingFile(error)) throw error
      this.restart(undefined)
      return []
    }
    const size = Number(details.size)
    const identity = `${details.ino}:${details.birthtimeMs}`
    if ((this.identity !== undefined && identity !== this.identity) || size < this.offset) {
      this.restart(identity)
    }
    this.identity = identity
    if (size === this.offset) return []
    return this.readRange(size)
  }

  private restart(identity: string | undefined): void {
    this.offset = 0
    this.identity = identity
    this.decoder = new StringDecoder('utf8')
    this.partial = ''
  }

  private async readRange(size: number): Promise<string[]> {
    const skipped = size - this.offset > MAX_READ_BYTES
    const start = skipped ? size - MAX_READ_BYTES : this.offset
    if (skipped) {
      this.decoder = new StringDecoder('utf8')
      this.partial = ''
    }
    const buffer = Buffer.alloc(size - start)
    const handle = await open(this.path, 'r')
    let bytesRead = 0
    try {
      bytesRead = (await handle.read(buffer, 0, buffer.length, start)).bytesRead
    } finally {
      await handle.close()
    }
    this.offset = start + bytesRead
    const lines = (this.partial + this.decoder.write(buffer.subarray(0, bytesRead))).split(/\r?\n/)
    this.partial = lines.pop() ?? ''
    // After skipping ahead the first fragment is the tail of an unseen line.
    return (skipped ? lines.slice(1) : lines).filter((line) => line.length > 0)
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
