import { shell, type BrowserWindow } from 'electron'
import type { ApplicationLaunchResult } from '@shared/ipc'
import { GEFORCE_NOW_WEB_URL } from '@shared/geforceNow'
import { orbitPlusService } from '../orbitPlus/orbitPlusService'
import { ChromiumWebAppSession, findChromiumWebAppBrowser } from '../chromiumWebAppSession'

function parsedHttpsUrl(value: string): URL | null {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' ? parsed : null
  } catch {
    return null
  }
}

export function isAllowedGeForceNowLaunchTarget(value: string): boolean {
  const parsed = parsedHttpsUrl(value)
  return parsed?.hostname.toLowerCase() === 'play.geforcenow.com'
}

export const findGeForceNowBrowser = findChromiumWebAppBrowser

class GeForceNowWebService {
  private session = new ChromiumWebAppSession({
    profile: 'geforce-now-browser-profile',
    logTag: 'geforce-now',
    launchError: (browser) => `GeForce NOW konnte nicht mit ${browser} geöffnet werden`
  })

  isAvailable(): boolean {
    return process.platform === 'win32' && findGeForceNowBrowser() !== null
  }

  async launch(mainWindow: BrowserWindow, targetUrl = GEFORCE_NOW_WEB_URL): Promise<ApplicationLaunchResult['controllerBridge']> {
    orbitPlusService.requireFeature('cloud-gaming')
    if (!isAllowedGeForceNowLaunchTarget(targetUrl)) throw new Error('Invalid GeForce NOW launch target')
    const browser = findGeForceNowBrowser()
    if (!browser) throw new Error('GeForce NOW requires Microsoft Edge or Google Chrome')
    return this.session.launch(mainWindow, targetUrl, browser)
  }

  async launchInBrowser(targetUrl = GEFORCE_NOW_WEB_URL): Promise<void> {
    orbitPlusService.requireFeature('cloud-gaming')
    if (!isAllowedGeForceNowLaunchTarget(targetUrl)) {
      throw new Error('Invalid GeForce NOW browser target')
    }
    await shell.openExternal(targetUrl)
  }

  close(): void { this.session.close() }
  dispose(): void { this.session.dispose() }
}

export const geForceNowWebService = new GeForceNowWebService()
