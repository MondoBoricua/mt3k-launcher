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
}

const FOREGROUND_PROBE_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class OrbitForegroundProbe {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

  public static uint ProcessId() {
    IntPtr window = GetForegroundWindow();
    if (window == IntPtr.Zero) return 0;
    uint processId;
    GetWindowThreadProcessId(window, out processId);
    return processId;
  }
}
'@
$processId = [OrbitForegroundProbe]::ProcessId()
if ($processId -eq 0) { exit 2 }
$process = Get-Process -Id $processId
[Console]::Out.Write("$processId|$($process.ProcessName).exe")
`

function encodedPowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

export function parseForegroundProbeOutput(output: string): ForegroundProcess | null {
  const match = /^(\d+)\|(.+\.exe)$/i.exec(output.trim())
  if (!match) return null
  const pid = Number(match[1])
  if (!Number.isSafeInteger(pid) || pid <= 0) return null
  return { pid, name: match[2].trim().toLowerCase() }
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
