import type { BrowserWindow } from 'electron'
import { IPC, type NativeControllerInputSnapshot } from '../shared/ipc'
import { nintendoSnapshot } from '../shared/nintendoController'
import { NintendoHidReader } from './nintendoHidReader'

export class NintendoControllerInputService {
  private readonly window: BrowserWindow
  private reader?: NintendoHidReader
  private timer?: NodeJS.Timeout
  private paused = false
  private started = false
  private published = nintendoSnapshot()

  constructor(window: BrowserWindow) {
    this.window = window
  }

  start(): void {
    if (this.started || process.platform !== 'win32') return
    this.started = true
    this.window.on('focus', this.poll)
    this.window.on('blur', this.stop)
    this.poll()
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return
    this.paused = paused
    this.poll()
  }

  dispose(): void {
    this.started = false
    this.window.off('focus', this.poll)
    this.window.off('blur', this.stop)
    this.stop()
  }

  private stop = (): void => {
    clearTimeout(this.timer)
    this.reader?.dispose()
    this.reader = undefined
    this.publish(nintendoSnapshot())
  }

  private poll = (): void => {
    if (!this.started || this.paused || this.window.isDestroyed() || !this.window.isFocused()) {
      this.stop()
      return
    }
    clearTimeout(this.timer)
    this.reader ??= new NintendoHidReader(undefined, true)
    const next = nintendoSnapshot()
    for (const { kind, state } of this.reader.poll()) {
      if (kind !== 'licensed') continue
      next.connected = true
      const pad = nintendoSnapshot(state)
      next.buttons |= pad.buttons
      next.axisX ||= pad.axisX
      next.axisY ||= pad.axisY
    }
    this.publish(next)
    const reader = this.reader
    if (!next.connected && reader.discovery) {
      void reader.discovery.then(() => {
        if (this.reader === reader) this.poll()
      })
    }
    this.timer = setTimeout(this.poll, next.connected ? 16 : 1000)
  }

  private publish(next: NativeControllerInputSnapshot): void {
    const prev = this.published
    if (prev.connected === next.connected && prev.buttons === next.buttons &&
        prev.axisX === next.axisX && prev.axisY === next.axisY) return
    this.published = next
    if (!this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {
      this.window.webContents.send(IPC.controllerInputState, next)
    }
  }
}
