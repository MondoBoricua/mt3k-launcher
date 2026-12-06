import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, shell, type BrowserWindow } from 'electron'
import type { ApplicationLaunchResult } from '@shared/ipc'
import { languageLocale } from '@shared/language'
import {
  XCLOUD_ALLOWED_HOST_SUFFIXES,
  isAllowedXCloudLaunchTarget
} from '@shared/xcloud'
import { activateExternalProcessWindow } from '../externalWindowActivation'
import { MediaControllerBridge } from '../mediaControllerBridge'
import { revealOrbitWindow } from '../orbitWindow'
import { settingsStore } from '../settingsStore'
import type { WebAppControllerConfig } from '../webAppControllerRuntime'

interface XCloudBrowser {
  executable: string
  name: 'Microsoft Edge' | 'Google Chrome'
}

/** Provider-scoped controller config compatible with webAppControllerRuntime.ts. */
export const XCLOUD_WEB_CONTROLLER_CONFIG: WebAppControllerConfig = {
  allowedHostSuffixes: [...XCLOUD_ALLOWED_HOST_SUFFIXES],
  searchPathHints: ['/play/search'],
  searchTerms: ['search', 'suche', 'buscar', 'поиск'],
  playerSelectors: ['video', '[data-testid="game-stream"]']
}

function browserCandidates(): XCloudBrowser[] {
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
  ].filter((candidate): candidate is XCloudBrowser => Boolean(candidate))
}

export function findXCloudBrowser(): XCloudBrowser | null {
  if (process.platform !== 'win32') return null
  return browserCandidates().find((candidate) => existsSync(candidate.executable)) ?? null
}

function launchArguments(targetUrl: string, locale: string): string[] {
  const profilePath = join(app.getPath('userData'), 'xcloud-browser-profile')
  return [
    `--app=${targetUrl}`,
    `--user-data-dir=${profilePath}`,
    `--lang=${locale}`,
    '--start-fullscreen',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-mode',
    '--disable-session-crashed-bubble'
  ]
}

/**
 * Launches Xbox Cloud Gaming URLs in a dedicated fullscreen Chromium web-app
 * profile with the same controller exit-chord bridge used by GeForce NOW web mode.
 * xbox.com/play consumes XInput natively for both menus and cloud gameplay, so
 * directional/button events pass straight to Chromium while the exit chord
 * cleanly closes the session and returns focus to MT3K Launcher.
 */
class XCloudWebService {
  private browserProcess: ChildProcess | null = null
  private mainWindow: BrowserWindow | null = null
  private controller = new MediaControllerBridge()
  private controllerActive = false
  private disposing = false

  isAvailable(): boolean {
    return process.platform === 'win32' && findXCloudBrowser() !== null
  }

  async launch(
    mainWindow: BrowserWindow,
    targetUrl: string
  ): Promise<ApplicationLaunchResult['controllerBridge']> {
    if (!isAllowedXCloudLaunchTarget(targetUrl)) {
      throw new Error('Invalid Xbox Cloud Gaming launch target')
    }
    const browser = findXCloudBrowser()
    if (!browser) {
      if (process.platform !== 'win32') {
        await shell.openExternal(targetUrl)
        return 'not-needed'
      }
      throw new Error('Xbox Cloud Gaming requires Microsoft Edge or Google Chrome')
    }

    if (this.browserProcess && this.browserProcess.exitCode === null) {
      this.close()
    }

    this.mainWindow = mainWindow
    this.disposing = false
    const locale = languageLocale(settingsStore.get('language'))
    const browserProcess = spawn(browser.executable, launchArguments(targetUrl, locale), {
      stdio: 'ignore',
      windowsHide: false
    })
    this.browserProcess = browserProcess
    browserProcess.on('error', (error) => {
      console.warn(`[xcloud] ${browser.name} launch failed:`, error.message)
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
      console.warn(`[xcloud] Could not start ${browser.name}:`, error)
      throw new Error(
        error instanceof Error
          ? `Xbox Cloud Gaming could not open with ${browser.name}: ${error.message}`
          : `Xbox Cloud Gaming could not open with ${browser.name}`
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
      console.warn(`[xcloud] ${browser.name} window could not receive foreground focus`)
    } else {
      console.info(`[xcloud] ${browser.name} window received foreground focus`)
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

export const xCloudWebService = new XCloudWebService()
