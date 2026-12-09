import { execFile } from 'node:child_process'
import { win32 as path } from 'node:path'

const WINDOWS_POWERSHELL_PATH = path.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe'
)
const FOREGROUND_PROBE_TIMEOUT_MS = 2_000
const FOREGROUND_PROBE_MAX_OUTPUT = 1_024

export interface ForegroundProcess {
  pid: number
  /** Lower-case executable name, e.g. `steamwebhelper.exe`. */
  name: string
  /** Win32 class of the foreground window, e.g. `Progman` for the bare desktop. */
  className: string
  /** Decimal HWND of the foreground window, so a later activation can check it is still the same window. */
  windowHandle: string
  /** IsWindowVisible; undefined when the probe did not report it. */
  visible?: boolean
  width?: number
  height?: number
}

const FOREGROUND_PROBE_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class OrbitForegroundProbe {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);

  [StructLayout(LayoutKind.Sequential)]
  public struct Rect { public int Left, Top, Right, Bottom; }

  // pid|hwnd|visible|width|height|class (class last: it is the only free-form field).
  public static string Describe() {
    IntPtr window = GetForegroundWindow();
    if (window == IntPtr.Zero) return "";
    uint processId;
    GetWindowThreadProcessId(window, out processId);
    StringBuilder name = new StringBuilder(256);
    GetClassName(window, name, name.Capacity);
    Rect rect;
    // -1: the size could not be read; the caller then treats the window as possibly on screen.
    int width = -1, height = -1;
    if (GetWindowRect(window, out rect)) {
      width = Math.Max(0, rect.Right - rect.Left);
      height = Math.Max(0, rect.Bottom - rect.Top);
    }
    return processId + "|" + window.ToInt64() + "|" + (IsWindowVisible(window) ? 1 : 0) + "|" +
      width + "|" + height + "|" + name.ToString();
  }
}
'@
$owner = [OrbitForegroundProbe]::Describe()
if (-not $owner) { exit 2 }
$processId, $windowHandle, $visible, $width, $height, $className = $owner -split '\\|', 6
$process = Get-Process -Id ([int]$processId)
$base = "$processId|$($process.ProcessName).exe|$className|$windowHandle"
if ([int]$width -lt 0 -or [int]$height -lt 0) { [Console]::Out.Write($base) }
else { [Console]::Out.Write("$base|$visible|$width|$height") }
`

function encodedPowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

export function parseForegroundProbeOutput(output: string): ForegroundProcess | null {
  const match = /^(\d+)\|([^|]+\.exe)\|([^|]*)\|(\d+)(?:\|([01])\|(\d+)\|(\d+))?$/i.exec(output.trim())
  if (!match) return null
  const pid = Number(match[1])
  if (!Number.isSafeInteger(pid) || pid <= 0 || /^0+$/.test(match[4])) return null
  const base = { pid, name: match[2].trim().toLowerCase(), className: match[3].trim(), windowHandle: match[4] }
  if (match[5] === undefined) return base
  return { ...base, visible: match[5] === '1', width: Number(match[6]), height: Number(match[7]) }
}

/**
 * Reads which process owns the foreground window. Resolves null when it is
 * unknown (non-Windows host, no foreground window or a failed probe); callers
 * must treat null as "do not know", never as "nobody".
 */
export function readForegroundProcess(): Promise<ForegroundProcess | null> {
  if (process.platform !== 'win32') return Promise.resolve(null)
  return new Promise((resolve) => {
    execFile(
      WINDOWS_POWERSHELL_PATH,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodedPowerShell(FOREGROUND_PROBE_SCRIPT)],
      { windowsHide: true, encoding: 'utf8', timeout: FOREGROUND_PROBE_TIMEOUT_MS, maxBuffer: FOREGROUND_PROBE_MAX_OUTPUT },
      (error, stdout) => {
        if (error) {
          console.warn('[foreground-probe] could not read the foreground window owner:', error.message)
          resolve(null)
          return
        }
        resolve(parseForegroundProbeOutput(stdout))
      }
    )
  })
}
