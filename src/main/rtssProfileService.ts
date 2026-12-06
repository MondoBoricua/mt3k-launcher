import { randomUUID } from 'node:crypto'
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join, win32 as winPath } from 'node:path'
import type { LibraryGame } from '../shared/ipc'
import { resolveGameExecutable, walkDirectoryDecision } from '../shared/fsr4LitePolicy'
import {
  normalizeRtssDirectoryCandidate,
  patchRtssProfileLimit,
  sanitizeRtssExeName,
  type RtssRestoreEntry
} from '../shared/launchProfilePolicy'

const MAX_RTSS_CFG_BYTES = 256 * 1024
const RTSS_WALK_MAX_FILES = 400

const WINDOWS_REG_PATH = winPath.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'reg.exe'
)

const WINDOWS_POWERSHELL_PATH = winPath.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe'
)

const RTSS_REGISTRY_PROBES: ReadonlyArray<{ key: string; value: string }> = [
  { key: 'HKLM\\SOFTWARE\\WOW6432Node\\Unwinder\\RTSS', value: 'InstallPath' },
  { key: 'HKLM\\SOFTWARE\\WOW6432Node\\Unwinder\\RTSS', value: 'InstallDir' },
  { key: 'HKLM\\SOFTWARE\\Unwinder\\RTSS', value: 'InstallPath' },
  { key: 'HKLM\\SOFTWARE\\Unwinder\\RTSS', value: 'InstallDir' },
  { key: 'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\RTSS', value: 'InstallLocation' },
  { key: 'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\RTSS', value: 'DisplayIcon' },
  { key: 'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\RTSS', value: 'UninstallString' },
  { key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\RTSS', value: 'InstallLocation' },
  { key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\RTSS', value: 'DisplayIcon' }
]

export type RtssReloadResult = 'ok' | 'missing-dll' | 'failed'

export interface RtssInstallation {
  installed: boolean
  installDir: string | null
  profilesDir: string | null
  hooksDllPath: string | null
}

let rtssCache: { at: number; value: RtssInstallation } | undefined
const RTSS_DETECT_CACHE_TTL_MS = 60_000

function queryRegistryValue(key: string, valueName: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      WINDOWS_REG_PATH,
      ['query', key, '/v', valueName],
      { windowsHide: true, timeout: 2_500 },
      (error, stdout) => {
        if (error || !stdout) {
          resolve(null)
          return
        }
        for (const line of String(stdout).split(/\r?\n/)) {
          const match = /^\s*\S+\s+REG_(?:SZ|EXPAND_SZ)\s+(.+)$/i.exec(line)
          if (match?.[1]) {
            resolve(match[1].trim())
            return
          }
        }
        resolve(null)
      }
    )
  })
}

export function standardRtssDirectories(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots = [
    env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    env.ProgramFiles || 'C:\\Program Files'
  ]
  const out: string[] = []
  const seen = new Set<string>()
  for (const root of roots) {
    const dir = normalizeRtssDirectoryCandidate(winPath.join(root, 'RivaTuner Statistics Server'))
    if (!dir) continue
    const key = dir.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      out.push(dir)
    }
  }
  return out
}

export async function detectRtssInstallation(forceRefresh = false): Promise<RtssInstallation> {
  if (process.platform !== 'win32') {
    return { installed: false, installDir: null, profilesDir: null, hooksDllPath: null }
  }
  if (!forceRefresh && rtssCache && Date.now() - rtssCache.at < RTSS_DETECT_CACHE_TTL_MS) {
    return { ...rtssCache.value }
  }
  const candidates: string[] = []
  const seen = new Set<string>()
  const pushCandidate = (raw: string | null | undefined): void => {
    const dir = normalizeRtssDirectoryCandidate(raw)
    if (!dir) return
    const key = dir.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      candidates.push(dir)
    }
  }

  const registryValues = await Promise.all(
    RTSS_REGISTRY_PROBES.map((probe) => queryRegistryValue(probe.key, probe.value))
  )
  for (const value of registryValues) pushCandidate(value)
  for (const dir of standardRtssDirectories()) pushCandidate(dir)

  let result: RtssInstallation = {
    installed: false,
    installDir: null,
    profilesDir: null,
    hooksDllPath: null
  }
  for (const dir of candidates) {
    if (existsSync(winPath.join(dir, 'RTSS.exe'))) {
      const hooks = winPath.join(dir, 'RTSSHooks64.dll')
      result = {
        installed: true,
        installDir: dir,
        profilesDir: winPath.join(dir, 'Profiles'),
        hooksDllPath: existsSync(hooks) ? hooks : null
      }
      break
    }
  }
  rtssCache = { at: Date.now(), value: result }
  return { ...result }
}

/**
 * Prepare backup + mutation thunk for `<rtssDir>/Profiles/<exeName>.cfg`.
 * The caller MUST persist the journal durably BEFORE invoking `apply()`.
 */
export function prepareRtssBackupAndPatch(input: {
  rtssDir: string
  exeName: string
  limit: number
  backupDir: string
}): { entry: RtssRestoreEntry; apply: () => void } {
  const safeExe = sanitizeRtssExeName(input.exeName)
  if (!safeExe) throw new Error(`Invalid RTSS executable name: ${input.exeName}`)
  const profilesDir = join(input.rtssDir, 'Profiles')
  const profilePath = join(profilesDir, `${safeExe}.cfg`)
  const existed = existsSync(profilePath)

  let originalContent: string | null = null
  let backupPath: string | undefined

  if (existed) {
    const raw = readFileSync(profilePath)
    if (raw.length > MAX_RTSS_CFG_BYTES) {
      throw new Error(`RTSS profile exceeds size cap (${raw.length} bytes)`)
    }
    // latin1 preserves every raw byte 0x00..0xFF losslessly for Windows-1252/ANSI .cfg files.
    originalContent = raw.toString('latin1')
    mkdirSync(input.backupDir, { recursive: true })
    backupPath = join(input.backupDir, `${randomUUID()}.cfg.bak`)
    writeFileSync(backupPath, raw, { mode: 0o600, flush: true, flag: 'wx' })
  }

  const patched = patchRtssProfileLimit(originalContent, input.limit)
  const entry: RtssRestoreEntry = {
    profilePath,
    rtssDir: input.rtssDir,
    exeName: safeExe,
    existed,
    ...(backupPath ? { backupPath } : {}),
    appliedLimit: input.limit
  }

  const apply = (): void => {
    mkdirSync(profilesDir, { recursive: true })
    const tmp = `${profilePath}.mt3k.tmp`
    try {
      writeFileSync(tmp, patched, { encoding: 'latin1', flush: true })
      renameSync(tmp, profilePath)
    } catch {
      try {
        if (existsSync(tmp)) unlinkSync(tmp)
      } catch {
        // Ignore cleanup failure before fallback direct write.
      }
      writeFileSync(profilePath, patched, { encoding: 'latin1', flush: true })
    }
  }

  return { entry, apply }
}

/** Restore an RTSS profile file from its journal entry (restore backup or delete created file). */
export function restoreRtssProfileFile(entry: RtssRestoreEntry, keepBackup = false): void {
  if (entry.existed) {
    if (!entry.backupPath || !existsSync(entry.backupPath)) {
      throw new Error(`RTSS profile backup missing: ${entry.backupPath ?? 'none'}`)
    }
    const original = readFileSync(entry.backupPath)
    const tmp = `${entry.profilePath}.mt3k.restore.tmp`
    try {
      writeFileSync(tmp, original, { flush: true })
      renameSync(tmp, entry.profilePath)
    } catch {
      try {
        if (existsSync(tmp)) unlinkSync(tmp)
      } catch {
        // Ignore cleanup failure before fallback direct write.
      }
      writeFileSync(entry.profilePath, original, { flush: true })
    }
    if (!keepBackup) removeRtssBackup(entry)
  } else if (existsSync(entry.profilePath)) {
    unlinkSync(entry.profilePath)
  }
}

/** Remove the backup only after the journal no longer references it. */
export function removeRtssBackup(entry: RtssRestoreEntry): void {
  if (entry.backupPath && existsSync(entry.backupPath)) unlinkSync(entry.backupPath)
}

/**
 * Signal a running RTSS instance to reload profile `.cfg` files via `RTSSHooks64.dll::UpdateProfiles()`.
 * Runs in an isolated short-lived PowerShell process using LoadLibrary/GetProcAddress/FreeLibrary
 * so Electron never loads or locks RTSSHooks64.dll in-process.
 * Source: RTSS SDK (`RTSSSharedMemorySample` / `RTSSProfileInterface`) and https://github.com/xanderfrangos/rtss-cli
 */
function buildRtssReloadScript(hooksDllPath: string): string {
  const escaped = hooksDllPath.replace(/'/g, "''")
  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class Mt3kRtssReload {
  [UnmanagedFunctionPointer(CallingConvention.StdCall)]
  private delegate void UpdateProfilesDelegate();

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern IntPtr LoadLibraryW(string fileName);

  [DllImport("kernel32.dll", CharSet = CharSet.Ansi, SetLastError = true)]
  private static extern IntPtr GetProcAddress(IntPtr module, string procName);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool FreeLibrary(IntPtr module);

  public static bool Reload(string dllPath) {
    IntPtr mod = LoadLibraryW(dllPath);
    if (mod == IntPtr.Zero) return false;
    try {
      IntPtr proc = GetProcAddress(mod, "UpdateProfiles");
      if (proc == IntPtr.Zero) return false;
      var fn = (UpdateProfilesDelegate)Marshal.GetDelegateForFunctionPointer(proc, typeof(UpdateProfilesDelegate));
      fn();
      return true;
    } finally {
      FreeLibrary(mod);
    }
  }
}
'@
if (-not [Mt3kRtssReload]::Reload('${escaped}')) { exit 2 }
`
}

export function reloadRtssProfilesAsync(rtssDir: string): Promise<RtssReloadResult> {
  if (process.platform !== 'win32') return Promise.resolve('missing-dll')
  const hooksDllPath = winPath.join(rtssDir, 'RTSSHooks64.dll')
  if (!existsSync(hooksDllPath)) return Promise.resolve('missing-dll')
  const encoded = Buffer.from(buildRtssReloadScript(hooksDllPath), 'utf16le').toString('base64')
  return new Promise((resolve) => {
    execFile(
      WINDOWS_POWERSHELL_PATH,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 6_000 },
      (error) => resolve(error ? 'failed' : 'ok')
    )
  })
}

export function reloadRtssProfilesSync(rtssDir: string): RtssReloadResult {
  if (process.platform !== 'win32') return 'missing-dll'
  const hooksDllPath = winPath.join(rtssDir, 'RTSSHooks64.dll')
  if (!existsSync(hooksDllPath)) return 'missing-dll'
  const encoded = Buffer.from(buildRtssReloadScript(hooksDllPath), 'utf16le').toString('base64')
  try {
    execFileSync(
      WINDOWS_POWERSHELL_PATH,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 4_500 }
    )
    return 'ok'
  } catch {
    return 'failed'
  }
}

async function scanInstallDirExes(installDir: string): Promise<{
  entries: { relativePath: string; size: number }[]
  hasEngineDir: boolean
}> {
  const entries: { relativePath: string; size: number }[] = []
  let hasEngineDir = false
  const stack: { dir: string; depth: number }[] = [{ dir: installDir, depth: 0 }]
  while (stack.length > 0 && entries.length < RTSS_WALK_MAX_FILES) {
    const current = stack.pop()
    if (!current) break
    const children = await readdir(current.dir, { withFileTypes: true }).catch(() => [])
    for (const child of children) {
      if (entries.length >= RTSS_WALK_MAX_FILES) break
      if (child.isSymbolicLink()) continue
      const full = join(current.dir, child.name)
      const rel = full.slice(installDir.length).replace(/^[\\/]+/, '').replace(/\\/g, '/')
      if (child.isDirectory()) {
        if (current.depth === 0 && child.name.toLowerCase() === 'engine') hasEngineDir = true
        if (walkDirectoryDecision(child.name, current.depth) === 'descend') {
          stack.push({ dir: full, depth: current.depth + 1 })
        }
        continue
      }
      if (!child.isFile() || !child.name.toLowerCase().endsWith('.exe')) continue
      const size = await stat(full).then((info) => info.size).catch(() => 0)
      entries.push({ relativePath: rel, size })
    }
  }
  return { entries, hasEngineDir }
}

/** Resolve the executable basename used for RTSS `Profiles\<exe>.cfg` for a library game. */
export async function resolveRtssExecutableForGame(game: LibraryGame): Promise<string | null> {
  const direct =
    sanitizeRtssExeName(game.local?.executablePath) ??
    sanitizeRtssExeName(game.retro?.emulatorPath) ??
    sanitizeRtssExeName(game.metadata.launchExecutable)

  if (game.installDir && existsSync(game.installDir)) {
    try {
      const { entries, hasEngineDir } = await scanInstallDirExes(game.installDir)
      const storedRel = game.metadata.launchExecutable?.replace(/\\/g, '/') ?? direct
      const resolved = resolveGameExecutable({
        storedRelative: storedRel ?? null,
        entries,
        hasEngineDir
      })
      const fromScan = sanitizeRtssExeName(resolved?.relativePath)
      if (fromScan) return fromScan
    } catch {
      // Fall back to direct metadata hint below.
    }
  }
  return direct
}
