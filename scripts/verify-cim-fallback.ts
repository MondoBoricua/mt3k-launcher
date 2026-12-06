import assert from 'node:assert/strict'
import { readFileSync, readdirSync, mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { spawnSync } from 'node:child_process'
import { runInNewContext } from 'node:vm'
import { WIN32_QUERY_FALLBACK, WIN32_DATE_CONVERSION } from '../src/shared/windowsWmi.ts'
import { wmiCreateProcessScript } from '../src/shared/appUpdatePolicy.ts'
import { createBackgroundServiceWatchdogScript } from '../src/main/orbitBackgroundServiceWatchdog.ts'

const source = (name: string) => readFileSync(new URL('../src/main/' + name + '.ts', import.meta.url), 'utf8')
const context = {
  WIN32_QUERY_FALLBACK, WIN32_DATE_CONVERSION,
  processId: 1234, rootProcessId: 1234, safeTimeoutMs: 2000,
  PROCESS_SAMPLE_INTERVAL_MS: 500, encodedProfile: Buffer.from('C:\\Example\\Profile').toString('base64')
}
const extract = (name: string, pattern: RegExp): string => {
  const match = source(name).match(pattern)
  assert.ok(match?.[1], name)
  const marker = source(name).match(/const (?:RESULT_MARKER|GRAPHICS_ENVIRONMENT_MARKER) = ('[^']+')/)
  const markers = marker ? { RESULT_MARKER: runInNewContext(marker[1]), GRAPHICS_ENVIRONMENT_MARKER: runInNewContext(marker[1]) } : {}
  return runInNewContext(match[1], { ...context, ...markers }) as string
}
const scripts: Record<string, string> = {
  applicationService: extract('applicationService', /const GRAPHICS_ENVIRONMENT_SCRIPT = (String\.raw`[\s\S]*?`)/),
  externalWindowActivation: extract('externalWindowActivation', /const script = (`[\s\S]*?`)/),
  gameSessionManager: extract('gameSessionManager', /const PROCESS_SNAPSHOT_SCRIPT = (`[\s\S]*?`)/),
  systemStatusService: extract('systemStatusService', /const SYSTEM_STATUS_SCRIPT = (String\.raw`[\s\S]*?`)/),
  systemUpdateService: extract('systemUpdateService', /const SYSTEM_UPDATE_SCRIPT = (String\.raw`[\s\S]*?`)/),
  windowsProcess: extract('windowsProcess', /const script = (\[[\s\S]*?\]\.join\('; '\)|\[[\s\S]*?\]\.join\(';'\))/),
  netflixMediaService: extract('netflixMediaService', /const script = (\[[\s\S]*?\]\.join\('\\n'\))/),
  displayModeService: extract('displayModeService', /const VIDEO_ADAPTERS_SCRIPT = (`[\s\S]*?`)/),
  fsr4LiteService: extract('fsr4LiteService', /const output = await powershell\((\[[\s\S]*?\]\.join\('; '\))\)/),
  orbitBackgroundServiceWatchdog: createBackgroundServiceWatchdogScript(),
  RegisterMt3kLauncherXboxMode: readFileSync(new URL('../scripts/windows/Register-Mt3kLauncherXboxMode.ps1', import.meta.url), 'utf8')
}
for (const [name, script] of Object.entries(scripts)) {
  assert.match(script, /try\s*\{[^\n]*Get-CimInstance/, name)
  assert.match(script, /Get-WmiObject/, name)
  assert.match(script, /ErrorAction\s*=?\s*'?Stop/, name)
}
// Guard: no main-process script may call CIM directly; new sites must use the shared helper.
for (const file of readdirSync(new URL('../src/main/', import.meta.url))) {
  if (!file.endsWith('.ts')) continue
  const text = readFileSync(new URL('../src/main/' + file, import.meta.url), 'utf8')
  const direct = text.split('\n').filter((line) => /Get-CimInstance|Invoke-CimMethod/.test(line) && !/try \{ \$r = Invoke-CimMethod/.test(line))
  assert.deepEqual(direct, [], 'direct CIM call in src/main/' + file)
}
assert.match(scripts.displayModeService, /Get-Mt3kWin32Rows -ClassName Win32_VideoController/)
assert.match(scripts.gameSessionManager, /\$ErrorActionPreference = 'SilentlyContinue'/)
assert.match(scripts.gameSessionManager, /\$rows = @\(Get-Mt3kWin32Rows Win32_Process -Filter \$filter\)/)
assert.match(scripts.externalWindowActivation, /\$ErrorActionPreference = 'SilentlyContinue'/)
assert.match(scripts.externalWindowActivation, /\$rows = @\(Get-Mt3kWin32Rows Win32_Process\)/)
assert.match(scripts.systemStatusService, /\$ErrorActionPreference = 'Stop'/)
assert.match(scripts.systemStatusService, /Get-Mt3kWin32Rows Win32_IP4RouteTable -Filter "Destination='0.0.0.0'" -ErrorAction SilentlyContinue/)
assert.match(scripts.windowsProcess, /Get-Mt3kWin32Rows Win32_Process -Filter 'ProcessId = 1234' -ErrorAction SilentlyContinue/)
assert.match(scripts.orbitBackgroundServiceWatchdog, /\$ErrorActionPreference='Stop'/)
assert.match(scripts.RegisterMt3kLauncherXboxMode, /\$ErrorActionPreference = 'Stop'/)
const create = wmiCreateProcessScript('"C:\\O\'Neil\\example.exe" --help')
assert.match(create, /O''Neil/)
assert.match(create, /try \{ \$r = Invoke-CimMethod.*-ErrorAction Stop \} catch \{ \$r = \(\[wmiclass\]'Win32_Process'\)\.Create\(\$command\) \}/)
assert.match(create, /exit \(100 \+ \[int\]\$r\.ReturnValue\)/)
assert.match(create, /\[Console\]::Out\.Write\(\[string\]\$r\.ProcessId\); exit 0/)
scripts.appUpdatePolicy = wmiCreateProcessScript('"C:\\Windows\\System32\\cmd.exe" /d /c exit 0')
const refreshSource = source('xboxManifestRefresh')
const root = "C:\\Users\\O'Neil\\AppData\\Local\\ORBIT-MT3K-XboxMode"
const userData = "C:\\Users\\O'Neil\\AppData\\Roaming\\ORBIT"
const refreshContext = {
  root,
  script: win32.join(root, 'app', 'resources', 'xbox-mode', 'Register-Mt3kLauncherXboxMode.ps1'),
  powershell: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  quote: (value: string) => '"' + value + '"',
  join: win32.join,
  app: { getPath: () => userData },
  process: { pid: 1234 }
}
const command = runInNewContext(refreshSource.match(/const command = (`[^\n]+`)/)![1], refreshContext) as string
const registeredRoot = runInNewContext(refreshSource.match(/const registeredRoot = ([^\n]+)/)![1], { root }) as string
const escapedCommand = runInNewContext(refreshSource.match(/const escapedCommand = ([^\n]+)/)![1], { command }) as string
assert.ok(registeredRoot.includes("O''Neil"))
assert.ok(escapedCommand.includes("O''Neil"))
const refresh = runInNewContext(refreshSource.match(/const launchScript = (`[^\n]+`)/)![1], { registeredRoot, escapedCommand }) as string
assert.ok(refresh.includes("$packages[0].InstallLocation -ne '" + registeredRoot + "'"))
assert.ok(refresh.includes("$command = '" + escapedCommand + "' + ' -RecoveryAumid ' + $family + '!ORBIT'"))
assert.match(refresh, /try \{ \$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @\{ CommandLine = \$command \} -ErrorAction Stop \} catch \{ \$r = \(\[wmiclass\]'Win32_Process'\)\.Create\(\$command\) \}/)
assert.match(refresh, /if \(\$r\.ReturnValue -ne 0\) \{ exit \(100 \+ \[int\]\$r\.ReturnValue\) \}; \[Console\]::Out\.Write\(\[string\]\$r\.ProcessId\); exit 0/)
scripts.xboxManifestRefresh = refresh

const output = process.env.CIM_SAMPLE_DIR || mkdtempSync(join(tmpdir(), 'orbit-cim-'))
mkdirSync(output, { recursive: true })
try {
  for (const [name, script] of Object.entries(scripts)) {
    writeFileSync(join(output, name + '.ps1'), script)
  }
  const parse = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command',
    "$failed = $false; Get-ChildItem -LiteralPath $env:CIM_PARSE_DIR -Filter '*.ps1' | ForEach-Object { $tokens = $null; $errors = $null; $null = [System.Management.Automation.Language.Parser]::ParseFile($_.FullName,[ref]$tokens,[ref]$errors); if ($errors.Count) { $errors | Out-String | Write-Host; $failed = $true } else { Write-Host ('Parsed: ' + $_.Name) } }; if ($failed) { exit 1 }"
  ], { env: { ...process.env, CIM_PARSE_DIR: output }, encoding: 'utf8' })
  if (parse.error && (parse.error as NodeJS.ErrnoException).code === 'ENOENT') {
    console.log('pwsh unavailable; syntax parsing skipped')
  } else {
    assert.ifError(parse.error)
    console.log(parse.stdout)
    assert.equal(parse.status, 0, parse.stderr)
    const mocks = String.raw`
function Get-CimInstance {
  [CmdletBinding()]
  param([string]$ClassName, [string]$Filter)
  if ($ClassName -ne 'Win32_Process' -or $Filter -ne 'ProcessId = 1234' -or $ErrorActionPreference -ne 'Stop') { throw 'CIM arguments changed' }
  [Console]::Out.WriteLine('CIM attempted')
  throw 'mock CIM failed'
}
function Get-WmiObject {
  [CmdletBinding()]
  param([string]$Class, [string]$Filter)
  if ($Class -ne 'Win32_Process' -or $Filter -ne 'ProcessId = 1234') { throw 'WMI arguments changed' }
  [Console]::Out.WriteLine('WMI preference: ' + $ErrorActionPreference)
  throw 'mock WMI failed'
}
`
    for (const [preference, override, expected] of [
      ['SilentlyContinue', '', 'SilentlyContinue'],
      ['Stop', '', 'Stop'],
      ['Stop', ' -ErrorAction SilentlyContinue', 'SilentlyContinue'],
      ['SilentlyContinue', ' -ErrorAction Stop', 'Stop']
    ]) {
      const mockScript = WIN32_QUERY_FALLBACK + mocks +
        "\n$ErrorActionPreference = '" + preference + "'\n" +
        "$rows = @(Get-Mt3kWin32Rows Win32_Process -Filter 'ProcessId = 1234'" + override + ")\n" +
        "if ($rows.Count -ne 0) { throw 'Expected no rows' }; [Console]::Out.WriteLine('continued with no rows')"
      const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', mockScript], { encoding: 'utf8' })
      assert.ifError(result.error)
      const expectedOutput = ['CIM attempted', 'WMI preference: ' + expected]
      if (expected === 'SilentlyContinue') expectedOutput.push('continued with no rows')
      assert.equal(result.stdout.trim(), expectedOutput.join('\n'), result.stderr)
      assert.equal(result.status, expected === 'Stop' ? 1 : 0, result.stderr)
      if (expected === 'Stop') assert.match(result.stderr, /mock WMI failed/)
      console.log('Mocked double failure:', preference + override, '=>', expected, 'exit', result.status)
    }

  }
} finally {
  if (!process.env.CIM_SAMPLE_DIR) rmSync(output, { recursive: true, force: true })
}
console.log('CIM fallback contract:', Object.keys(scripts).length, 'scripts')
