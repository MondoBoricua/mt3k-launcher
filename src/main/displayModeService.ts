import { execFile } from 'node:child_process'
import { win32 as winPath } from 'node:path'
import koffi from 'koffi'
import { diagnosticLog } from './diagnosticLogStartup'
import { WIN32_QUERY_FALLBACK } from '@shared/windowsWmi'
import {
  isProfile,
  type DisplaySnapshot,
  type LaunchProfile,
  type VideoAdapterInfo
} from '@shared/launchProfilePolicy'

const WINDOWS_POWERSHELL_PATH = winPath.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe'
)

const VIDEO_ADAPTERS_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
${WIN32_QUERY_FALLBACK}
$gpus = @(Get-Mt3kWin32Rows -ClassName Win32_VideoController | ForEach-Object {
  $pnp = [string]$_.PNPDeviceID
  $bus = ''
  if ($pnp) {
    try {
      $cur = $pnp
      for ($i = 0; $i -lt 5 -and $cur; $i++) {
        $prop = Get-PnpDeviceProperty -InstanceId $cur -KeyName 'DEVPKEY_Device_Parent' -ErrorAction SilentlyContinue
        $parent = [string]$prop.Data
        if (-not $parent) { break }
        if ($parent -match 'USB4|THUNDERBOLT|TBT|OCULINK') { $bus = $parent; break }
        $pDev = Get-PnpDevice -InstanceId $parent -ErrorAction SilentlyContinue
        if ($pDev -and ([string]$pDev.FriendlyName -match 'Thunderbolt|USB4|OCuLink|eGPU')) { $bus = [string]$pDev.FriendlyName; break }
        $cur = $parent
      }
    } catch {}
  }
  [pscustomobject]@{
    name = [string]$_.Name
    pnpDeviceId = $pnp
    adapterCompatibility = [string]$_.AdapterCompatibility
    status = [string]$_.Status
    configManagerErrorCode = if ($null -ne $_.ConfigManagerErrorCode) { [int]$_.ConfigManagerErrorCode } else { 0 }
    busHint = $bus
  }
})
ConvertTo-Json -InputObject @($gpus) -Compress -Depth 3
`

let adapterCache: { at: number; adapters: VideoAdapterInfo[] } | undefined
const ADAPTER_CACHE_TTL_MS = 8_000

/**
 * Query active video controllers from Win32_VideoController plus PnP parent bus hints.
 * Non-Windows platforms always return an empty list.
 */
export async function listVideoAdapters(forceRefresh = false): Promise<VideoAdapterInfo[]> {
  if (process.platform !== 'win32') return []
  if (!forceRefresh && adapterCache && Date.now() - adapterCache.at < ADAPTER_CACHE_TTL_MS) {
    return adapterCache.adapters.map((item) => ({ ...item }))
  }
  const encoded = Buffer.from(VIDEO_ADAPTERS_SCRIPT, 'utf16le').toString('base64')
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(
        WINDOWS_POWERSHELL_PATH,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        { windowsHide: true, timeout: 5_000, maxBuffer: 512_000 },
        (error, output) => {
          if (error) reject(error)
          else resolve(String(output ?? ''))
        }
      )
    })
    const trimmed = stdout.trim()
    if (!trimmed) {
      adapterCache = { at: Date.now(), adapters: [] }
      return []
    }
    const parsed: unknown = JSON.parse(trimmed)
    const rawList = Array.isArray(parsed) ? parsed : [parsed]
    const adapters: VideoAdapterInfo[] = rawList
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => ({
        name: typeof item.name === 'string' ? item.name : '',
        pnpDeviceId: typeof item.pnpDeviceId === 'string' ? item.pnpDeviceId : undefined,
        adapterCompatibility:
          typeof item.adapterCompatibility === 'string' ? item.adapterCompatibility : undefined,
        status: typeof item.status === 'string' ? item.status : undefined,
        configManagerErrorCode:
          typeof item.configManagerErrorCode === 'number' ? item.configManagerErrorCode : undefined,
        busHint: typeof item.busHint === 'string' && item.busHint ? item.busHint : undefined
      }))
      .filter((item) => item.name.trim().length > 0)
    adapterCache = { at: Date.now(), adapters }
    return adapters.map((item) => ({ ...item }))
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    console.warn('[launch-profiles] Could not enumerate video adapters:', error)
    void diagnosticLog.write('warn', `[launch-profiles] Could not enumerate video adapters: ${detail}`)
    return adapterCache ? adapterCache.adapters.map((item) => ({ ...item })) : []
  }
}

// DEVMODEW is 220 bytes on both Win32 and Win64; WCHAR arrays are UTF-16.
// Only resolution and refresh are changed, preserving orientation, position and depth.
const DEVMODE_SIZE = 220
const CURRENT_SETTINGS = 0xffffffff
const CDS_TEST = 2
const CDS_FULLSCREEN = 4 // Intentionally omit CDS_UPDATEREGISTRY: never persist a game mode.
let native: ReturnType<typeof loadNative> | undefined
function loadNative() {
  if (process.platform !== 'win32') throw new Error('Windows display control unavailable')
  const user32 = koffi.load('user32.dll')
  return {
    enumerate: user32.func('int __stdcall EnumDisplaySettingsW(str16, uint32_t, void *)'),
    devices: user32.func('int __stdcall EnumDisplayDevicesW(str16, uint32_t, void *, uint32_t)'),
    change: user32.func('int32_t __stdcall ChangeDisplaySettingsExW(str16, void *, void *, uint32_t, void *)')
  }
}
function api() { return native ??= loadNative() }
function text(buffer: Buffer, start: number, bytes: number): string {
  return buffer.subarray(start, start + bytes).toString('utf16le').split('\0')[0]
}
function device(index: number, parent: string | null = null): Buffer | null {
  const result = Buffer.alloc(840) // DISPLAY_DEVICEW
  result.writeUInt32LE(result.length, 0)
  return api().devices(parent, index, result, parent ? 1 : 0) ? result : null
}
function identity(name: string): string {
  // EDD_GET_DEVICE_INTERFACE_NAME identifies the monitor, not just its model.
  // Include every active target in clone configurations; disconnected targets are ignored.
  const ids: string[] = []
  for (let i = 0; i < 64; i++) {
    const monitor = device(i, name)
    if (!monitor) break
    if (!(monitor.readUInt32LE(324) & 1)) continue
    const id = text(monitor, 328, 256)
    if (!id) throw new Error('Display monitor identity unavailable')
    ids.push(id)
  }
  if (!ids.length) throw new Error('Display monitor disconnected')
  return ids.sort().join('|')
}
function modeBuffer(name: string, index: number): Buffer | null {
  const buffer = Buffer.alloc(DEVMODE_SIZE)
  buffer.writeUInt16LE(DEVMODE_SIZE, 68)
  return api().enumerate(name, index, buffer) ? buffer : null
}
function profile(buffer: Buffer): LaunchProfile {
  return { width: buffer.readUInt32LE(172), height: buffer.readUInt32LE(176), refreshHz: buffer.readUInt32LE(184) }
}

export function captureDisplay(): DisplaySnapshot {
  if (process.platform !== 'win32') throw new Error('Windows display control unavailable')
  for (let i = 0; i < 64; i++) {
    const display = device(i)
    if (!display) break
    if (!(display.readUInt32LE(324) & 4)) continue // DISPLAY_DEVICE_PRIMARY_DEVICE
    const deviceName = text(display, 4, 64)
    const current = modeBuffer(deviceName, CURRENT_SETTINGS)
    if (!current || !isProfile(profile(current))) throw new Error('Cannot capture current display mode')
    return { deviceName, identity: identity(deviceName), profile: profile(current) }
  }
  throw new Error('Primary display unavailable')
}

export function listDisplayModes(snapshot?: DisplaySnapshot): LaunchProfile[] {
  if (process.platform !== 'win32') return []
  const target = snapshot ?? captureDisplay()
  const modes = new Map<string, LaunchProfile>()
  for (let i = 0; i < 4096; i++) {
    const buffer = modeBuffer(target.deviceName, i)
    if (!buffer) break
    const p = profile(buffer)
    if (buffer.readUInt32LE(168) !== 32 || !isProfile(p)) continue
    modes.set(`${p.width}:${p.height}:${p.refreshHz}`, p)
  }
  return [...modes.values()].sort((a, b) => a.width - b.width || a.height - b.height || a.refreshHz - b.refreshHz)
}

export function applyDisplay(snapshot: DisplaySnapshot): void {
  if (process.platform !== 'win32') throw new Error('Windows display control unavailable')
  if (!isProfile(snapshot.profile) || snapshot.profile.hdr !== undefined) throw new Error('Unsupported display snapshot')
  if (identity(snapshot.deviceName) !== snapshot.identity) throw new Error('Display identity changed')
  const buffer = modeBuffer(snapshot.deviceName, CURRENT_SETTINGS)
  if (!buffer) throw new Error('Display disconnected')
  buffer.writeUInt32LE(0x00080000 | 0x00100000 | 0x00400000, 72)
  buffer.writeUInt32LE(snapshot.profile.width, 172)
  buffer.writeUInt32LE(snapshot.profile.height, 176)
  buffer.writeUInt32LE(snapshot.profile.refreshHz, 184)
  const test = api().change(snapshot.deviceName, buffer, null, CDS_TEST, null)
  if (test !== 0) throw new Error(`Display mode test failed (${test})`)
  const result = api().change(snapshot.deviceName, buffer, null, CDS_FULLSCREEN, null)
  if (result !== 0) throw new Error(`Display mode change failed (${result})`)
}
