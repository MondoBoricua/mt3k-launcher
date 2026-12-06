import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, type BrowserWindow } from 'electron'
import type { ApplicationLaunchResult } from '@shared/ipc'
import { activateExternalProcessWindow } from './externalWindowActivation'
import { MediaControllerBridge } from './mediaControllerBridge'
import { revealOrbitWindow } from './orbitWindow'

export interface ChromiumWebAppBrowser {
  executable: string
  name: 'Microsoft Edge' | 'Google Chrome'
}

function browserCandidates(): ChromiumWebAppBrowser[] {
  const programFilesX86 = process.env['PROGRAMFILES(X86)']
  const programFiles = process.env.PROGRAMFILES
  const localAppData = process.env.LOCALAPPDATA
  return [
    programFilesX86
      ? {
          executable: join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          name: 'Microsoft Edge' as const
        }
      : null,
    programFiles
      ? {
          executable: join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          name: 'Microsoft Edge' as const
        }
      : null,
    localAppData
      ? {
          executable: join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          name: 'Microsoft Edge' as const
        }
      : null,
    programFiles
      ? {
          executable: join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          name: 'Google Chrome' as const
        }
      : null,
    programFilesX86
      ? {
          executable: join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          name: 'Google Chrome' as const
        }
      : null,
    localAppData
      ? {
          executable: join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          name: 'Google Chrome' as const
        }
      : null
  ].filter((candidate): candidate is ChromiumWebAppBrowser => Boolean(candidate))
}

export function findChromiumWebAppBrowser(): ChromiumWebAppBrowser | null {
  return browserCandidates().find((candidate) => existsSync(candidate.executable)) ?? null
}

function launchArguments(targetUrl: string, profile: string, locale?: string): string[] {
  const profilePath = join(app.getPath('userData'), profile)
  return [
    `--app=${targetUrl}`,
    `--user-data-dir=${profilePath}`,
    ...(locale ? [`--lang=${locale}`] : []),
    '--start-fullscreen',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-mode',
    '--disable-session-crashed-bubble'
  ]
}

export class ChromiumWebAppSession {
  private browserProcess: ChildProcess | null = null
  private mainWindow: BrowserWindow | null = null
  private controller = new MediaControllerBridge()
  private controllerActive = false
  private disposing = false

  constructor(private readonly options: {
    profile: string
    logTag: string
    launchError: (browser: string) => string
  }) {}

  async launch(
    mainWindow: BrowserWindow,
    targetUrl: string,
    browser: ChromiumWebAppBrowser,
    locale?: string
  ): Promise<ApplicationLaunchResult['controllerBridge']> {
    if (this.browserProcess && this.browserProcess.exitCode === null) {
      this.close()
    }

    this.mainWindow = mainWindow
    this.disposing = false
    const browserProcess = spawn(browser.executable, launchArguments(targetUrl, this.options.profile, locale), {
      stdio: 'ignore',
      windowsHide: false
    })
    this.browserProcess = browserProcess
    browserProcess.on('error', (error) => {
      console.warn(`[${this.options.logTag}] ${browser.name} launch failed:`, error.message)
    })
    browserProcess.once('exit', () => {
      if (this.browserProcess === browserProcess) this.finishSession()
    })

    try {
      await new Promise<void>((resolve, reject) => {
        browserProcess.once('spawn', resolve)
        browserProcess.once('error', reject)
      })
    } catch (error) {
      if (this.browserProcess === browserProcess) this.browserProcess = null
      this.mainWindow = null
      throw new Error(
        error instanceof Error
          ? `${this.options.launchError(browser.name)}: ${error.message}`
          : this.options.launchError(browser.name)
      )
    }

    const controllerPromise = this.controller.start({
      direction: () => undefined,
      confirm: () => undefined,
      back: () => undefined,
      backHold: () => undefined,
      exitChord: () => this.close(),
      playPause: () => undefined,
      search: () => undefined,
      history: () => undefined
    })
    if (!mainWindow.isDestroyed()) mainWindow.hide()
    const [controllerActive, browserFocused] = await Promise.all([
      controllerPromise,
      activateExternalProcessWindow(browserProcess.pid ?? 0)
    ])
    if (this.browserProcess !== browserProcess || browserProcess.exitCode !== null) {
      this.controller.dispose()
      this.controllerActive = false
      return 'unavailable'
    }
    this.controllerActive = controllerActive
    if (!browserFocused && browserProcess.exitCode === null) {
      console.warn(`[${this.options.logTag}] ${browser.name} window could not receive foreground focus`)
    } else {
      console.info(`[${this.options.logTag}] ${browser.name} window received foreground focus`)
    }
    return this.controllerActive ? 'active' : 'unavailable'
  }

  close(): void {
    const browserProcess = this.browserProcess
    if (!browserProcess || browserProcess.exitCode !== null) {
      this.finishSession()
      return
    }
    if (!browserProcess.kill()) this.finishSession()
  }

  dispose(): void {
    this.disposing = true
    this.controller.dispose()
    const browserProcess = this.browserProcess
    this.browserProcess = null
    if (browserProcess && browserProcess.exitCode === null) browserProcess.kill()
    this.mainWindow = null
    this.controllerActive = false
  }

  private finishSession(): void {
    this.controller.dispose()
    this.controllerActive = false
    this.browserProcess = null
    const mainWindow = this.mainWindow
    this.mainWindow = null
    if (!this.disposing && mainWindow && !mainWindow.isDestroyed()) {
      void revealOrbitWindow(mainWindow)
    }
  }
}

