import { shell, type BrowserWindow } from 'electron'
import type { ApplicationLaunchResult } from '@shared/ipc'
import { languageLocale } from '@shared/language'
import { isAllowedXCloudLaunchTarget } from '@shared/xcloud'
import { ChromiumWebAppSession, findChromiumWebAppBrowser } from '../chromiumWebAppSession'
import { settingsStore } from '../settingsStore'

export function findXCloudBrowser() {
  return process.platform === 'win32' ? findChromiumWebAppBrowser() : null
}

class XCloudWebService {
  private session = new ChromiumWebAppSession({
    profile: 'xcloud-browser-profile',
    logTag: 'xcloud',
    launchError: (browser) => `Xbox Cloud Gaming could not open with ${browser}`
  })

  isAvailable(): boolean {
    return findXCloudBrowser() !== null
  }

  async launch(mainWindow: BrowserWindow, targetUrl: string): Promise<ApplicationLaunchResult['controllerBridge']> {
    if (!isAllowedXCloudLaunchTarget(targetUrl)) throw new Error('Invalid Xbox Cloud Gaming launch target')
    const browser = findXCloudBrowser()
    if (!browser) {
      if (process.platform !== 'win32') {
        await shell.openExternal(targetUrl)
        return 'not-needed'
      }
      throw new Error('Xbox Cloud Gaming requires Microsoft Edge or Google Chrome')
    }
    return this.session.launch(mainWindow, targetUrl, browser, languageLocale(settingsStore.get('language')))
  }

  close(): void { this.session.close() }
  dispose(): void { this.session.dispose() }
}

export const xCloudWebService = new XCloudWebService()
