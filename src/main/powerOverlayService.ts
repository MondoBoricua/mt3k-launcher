import { execFile } from 'node:child_process'
import { win32 as winPath } from 'node:path'
import koffi from 'koffi'
import {
  detectExternalPowerManager,
  guidToWindowsBytes,
  normalizeGuid,
  parsePowerCfgActiveScheme,
  powerPresetFromOverlayGuid,
  windowsBytesToGuid,
  type ExternalPowerManagerConflict,
  type PowerModePreset
} from '../shared/launchProfilePolicy'

const SYSTEM32 = winPath.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
const POWERCFG_PATH = winPath.join(SYSTEM32, 'powercfg.exe')
const TASKLIST_PATH = winPath.join(SYSTEM32, 'tasklist.exe')

/**
 * Windows Power Mode overlay interop via powrprof.dll (loaded with koffi, matching displayModeService.ts).
 * Overlay GUIDs documented by Microsoft:
 * https://learn.microsoft.com/en-us/windows-hardware/customize/desktop/customize-power-slider
 */
interface PowrProfNative {
  getEffectiveOverlay: (guidBuffer: Buffer) => number
  setActiveOverlay: (guidBuffer: Buffer) => number
}

let native: PowrProfNative | undefined

function loadNative(): PowrProfNative {
  if (process.platform !== 'win32') throw new Error('Windows power overlay API unavailable')
  const powrprof = koffi.load('powrprof.dll')
  return {
    getEffectiveOverlay: powrprof.func('uint32_t __stdcall PowerGetEffectiveOverlayScheme(void *)'),
    setActiveOverlay: powrprof.func('uint32_t __stdcall PowerSetActiveOverlayScheme(void *)')
  }
}

function api(): PowrProfNative {
  return (native ??= loadNative())
}

export function getEffectivePowerOverlay(): string {
  const buffer = Buffer.alloc(16)
  const status = api().getEffectiveOverlay(buffer)
  if (status !== 0) {
    throw new Error(`PowerGetEffectiveOverlayScheme failed (code ${status})`)
  }
  return windowsBytesToGuid(buffer)
}

export function setActivePowerOverlay(guid: string): void {
  const normalized = normalizeGuid(guid)
  const buffer = Buffer.from(guidToWindowsBytes(normalized))
  const status = api().setActiveOverlay(buffer)
  if (status !== 0) {
    throw new Error(`PowerSetActiveOverlayScheme failed for ${normalized} (code ${status})`)
  }
}

export function probePowerOverlaySupport(): {
  supported: boolean
  current: PowerModePreset | 'custom' | 'unknown'
  currentGuid: string | null
} {
  if (process.platform !== 'win32') {
    return { supported: false, current: 'unknown', currentGuid: null }
  }
  try {
    const guid = getEffectivePowerOverlay()
    return {
      supported: true,
      current: powerPresetFromOverlayGuid(guid),
      currentGuid: guid
    }
  } catch {
    return { supported: false, current: 'unknown', currentGuid: null }
  }
}

/** Read active Windows power scheme GUID and friendly name via `powercfg /getactivescheme`. */
export function readActivePowerScheme(): Promise<{ guid: string | null; name: string | null }> {
  if (process.platform !== 'win32') return Promise.resolve({ guid: null, name: null })
  return new Promise((resolve) => {
    execFile(
      POWERCFG_PATH,
      ['/getactivescheme'],
      { windowsHide: true, timeout: 2_500 },
      (error, stdout) => {
        if (error || !stdout) {
          resolve({ guid: null, name: null })
          return
        }
        resolve(parsePowerCfgActiveScheme(String(stdout)))
      }
    )
  })
}

/** Enumerate running Windows process image names cleanly via `tasklist /FO CSV /NH`. */
export function listRunningProcessNames(): Promise<string[]> {
  if (process.platform !== 'win32') return Promise.resolve([])
  return new Promise((resolve) => {
    execFile(
      TASKLIST_PATH,
      ['/FO', 'CSV', '/NH'],
      { windowsHide: true, timeout: 2_500, maxBuffer: 1_024_000 },
      (error, stdout) => {
        if (error || !stdout) {
          resolve([])
          return
        }
        const names: string[] = []
        for (const line of String(stdout).split(/\r?\n/)) {
          const match = /^"([^"]+)"/.exec(line.trim())
          if (match?.[1]) names.push(match[1])
        }
        resolve(names)
      }
    )
  })
}

export async function detectExternalPowerConflict(): Promise<ExternalPowerManagerConflict> {
  if (process.platform !== 'win32') {
    return {
      detected: false,
      managers: [],
      activeSchemeGuid: null,
      activeSchemeName: null,
      nonBalancedPlan: false
    }
  }
  const [scheme, runningProcesses] = await Promise.all([
    readActivePowerScheme(),
    listRunningProcessNames()
  ])
  return detectExternalPowerManager({
    activeSchemeGuid: scheme.guid,
    activeSchemeName: scheme.name,
    runningProcesses
  })
}
