# MT3K Launcher: register the installed build as an Xbox Mode home app.
#
# Windows only lists packaged apps that declare the Gaming Home extension.
# ORBIT's signed package belongs to its author, so this script registers an
# unsigned copy under MT3K Launcher's own identity using Developer Mode.
#
# Requirements: Windows 11 24H2+, Developer Mode on, MT3K Launcher installed.
# The installer ships this script in resources\xbox-mode and runs it when
# setup finishes. To run it by hand, from a normal PowerShell window on the
# device (not over SSH):
#   powershell -ExecutionPolicy Bypass -File scripts\windows\Register-Mt3kLauncherXboxMode.ps1
# Undo:
#   powershell -ExecutionPolicy Bypass -File scripts\windows\Register-Mt3kLauncherXboxMode.ps1 -Remove
#
# Exit codes: 0 done, 1 failed, 3 skipped (-OnlyIfRegistered and nothing registered).
[CmdletBinding()]
param(
  [string]$Source,
  [string]$AssetsRoot,
  [string]$Stage = (Join-Path $env:LOCALAPPDATA 'ORBIT-MT3K-XboxMode'),
  [string]$Version,
  [string]$LogPath,
  [switch]$OnlyIfRegistered,
  [switch]$RefreshManifestOnly,
  [int]$WaitForProcessId,
  [switch]$Relaunch,
  [string]$RecoveryAumid,
  [switch]$Remove,
  [int]$LockWaitSeconds = 30
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$packageName = 'MT3K.OrbitGamingHome'
$displayName = 'MT3K Launcher'

function Write-Step([string]$Message) {
  Write-Host $Message
  if ($LogPath) { Add-Content -LiteralPath $LogPath -Value "$(Get-Date -Format s) $Message" -Encoding UTF8 }
}

function Stop-StagedOrbit {
  if (!(Test-Path -LiteralPath $Stage)) { return }
  $prefix = [System.IO.Path]::GetFullPath($Stage).TrimEnd('\') + '\'
  $filter = "Name = 'ORBIT.exe' OR Name = 'MT3KLauncher.exe'"
  try { $rows = @(Get-CimInstance Win32_Process -Filter $filter -ErrorAction Stop) }
  catch { $rows = @(Get-WmiObject Win32_Process -Filter $filter -ErrorAction Stop) }
  $rows |
    Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase) } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

# Rename-Item renames the folder itself, so it either happens or it does not. Move-Item
# is not used for a build in use: it falls back to moving the contents one by one and
# stops at the first file that is open, leaving the build split in two (measured on
# Windows 11, PowerShell 5.1). The registered package folder itself cannot be renamed
# at all, which is why only its "app" subfolder is swapped.
function Rename-Folder([string]$From, [string]$NewName) {
  $target = Join-Path (Split-Path -Parent $From) $NewName
  if (Test-Path -LiteralPath $target) { throw "Cannot rename to $NewName because it already exists." }
  Rename-Item -LiteralPath $From -NewName $NewName -ErrorAction Stop
}

# With -StopLauncher a launcher that Xbox Mode brought back in the meantime is stopped
# again before each attempt.
function Rename-FolderWithRetry([string]$From, [string]$NewName, [switch]$StopLauncher) {
  $attempts = 10
  for ($attempt = 1; $attempt -le $attempts; $attempt++) {
    if ($StopLauncher) { Stop-StagedOrbit }
    try { Rename-Folder $From $NewName; return }
    catch {
      if ($attempt -eq $attempts) { throw }
      Write-Step "The folder is still in use (attempt $attempt): $($_.Exception.Message)"
      Start-Sleep -Milliseconds 500
    }
  }
}

# What Electron needs to start. A copy without these is the broken state this script must never leave.
function Test-CompleteApp([string]$App) {
  if (!(Test-Path -LiteralPath (Join-Path $App 'MT3KLauncher.exe') -PathType Leaf)) { return $false }
  if (!(Test-Path -LiteralPath (Join-Path (Join-Path $App 'resources') 'app.asar') -PathType Leaf)) { return $false }
  $locales = Join-Path $App 'locales'
  if (!(Test-Path -LiteralPath $locales -PathType Container)) { return $false }
  return @(Get-ChildItem -LiteralPath $locales -Filter '*.pak' -File -ErrorAction SilentlyContinue).Count -gt 0
}

# Every file of the installed build must be in the copy with the same size.
function Assert-SameFiles([string]$From, [string]$To) {
  $base = [System.IO.Path]::GetFullPath($From).TrimEnd('\', '/')
  foreach ($file in @(Get-ChildItem -LiteralPath $base -Recurse -File -Force)) {
    $relative = $file.FullName.Substring($base.Length).TrimStart('\', '/')
    $copy = Join-Path $To $relative
    if (!(Test-Path -LiteralPath $copy -PathType Leaf) -or (Get-Item -LiteralPath $copy -Force).Length -ne $file.Length) {
      throw "The staged copy is incomplete: $relative"
    }
  }
}

# Folders this script set aside inside the stage: "app.retired-<32 hex>" (the build before
# a swap) and "app.failed-<32 hex>" (a build that could not be registered). Anything else
# belongs to someone else (the in-app updater keeps its own "app.previous") and is never touched.
function Get-AppLeftovers([string]$Kind) {
  if (!(Test-Path -LiteralPath $Stage -PathType Container)) { return @() }
  $pattern = '^app\.' + $Kind + '-[0-9a-f]{32}$'
  return @(Get-ChildItem -LiteralPath $Stage -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match $pattern } |
    Sort-Object LastWriteTimeUtc -Descending)
}

# The journal of a swap that has not been confirmed yet. It names the folder that holds
# the previous build, keeps the previous manifest and remembers whether this device had a
# registration, so a later run can finish or undo the work without guessing from leftovers.
function Get-PendingPath { return (Join-Path $Stage 'registration-pending.json') }

function Get-PendingOperation {
  $path = Get-PendingPath
  if (!(Test-Path -LiteralPath $path -PathType Leaf)) { return $null }
  try { $pending = Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json } catch { return $null }
  if (!$pending -or $pending -isnot [System.Management.Automation.PSCustomObject]) { return $null }
  foreach ($name in 'schemaVersion', 'package', 'retired', 'manifest', 'wasRegistered', 'target') {
    if ($null -eq $pending.PSObject.Properties[$name]) { return $null }
  }
  # Exact types: a text "true" or a 1 is not this script's handwriting.
  if ($pending.schemaVersion -ne 1 -or $pending.wasRegistered -isnot [bool]) { return $null }
  foreach ($name in 'package', 'retired', 'manifest', 'target') {
    if ($pending.$name -isnot [string]) { return $null }
  }
  if ($pending.package -ne $packageName) { return $null }
  if ($pending.retired -and $pending.retired -notmatch '^app\.retired-[0-9a-f]{32}$') { return $null }
  return $pending
}

# Written to a temporary file and swapped in, so a crash never leaves half a journal.
function Set-PendingOperation([string]$Retired, [string]$Manifest, [bool]$WasRegistered, [string]$Target) {
  $pending = [ordered]@{ schemaVersion = 1; package = $packageName; retired = $Retired; manifest = $Manifest; wasRegistered = $WasRegistered; target = $Target }
  $path = Get-PendingPath
  $temporary = "$path.tmp"
  $pending | ConvertTo-Json | Set-Content -LiteralPath $temporary -Encoding UTF8
  if (Test-Path -LiteralPath $path -PathType Leaf) { [System.IO.File]::Replace($temporary, $path, [NullString]::Value) }
  else { [System.IO.File]::Move($temporary, $path) }
}

function Clear-PendingOperation {
  $path = Get-PendingPath
  if (Test-Path -LiteralPath $path -PathType Leaf) { Remove-Item -LiteralPath $path -Force }
}

function Get-RegisteredHere {
  $current = @(Get-AppxPackage -Name $packageName)
  if ($current.Count -ne 1 -or !$current[0].InstallLocation) { return $null }
  $here = [System.IO.Path]::GetFullPath("$($current[0].InstallLocation)").TrimEnd('\', '/') -eq [System.IO.Path]::GetFullPath($Stage).TrimEnd('\', '/')
  if ($here) { return $current[0] }
  return $null
}

# An earlier run that could not finish left its journal. The build it set aside is the
# one named there, never one picked by date or by looks.
function Restore-InterruptedApp {
  $pending = Get-PendingOperation
  if (!$pending) { return }
  $app = Join-Path $Stage 'app'
  $registeredHere = Get-RegisteredHere
  # The swap AND the registration had already gone through; only closing the journal was
  # left. The live build is the right one: nothing is undone.
  if ($registeredHere -and $pending.target -and "$($registeredHere.Version)" -eq $pending.target -and (Test-CompleteApp $app)) {
    Clear-PendingOperation
    return
  }
  if ($pending.retired) {
    $retiredPath = Join-Path $Stage $pending.retired
    if ((Test-Path -LiteralPath $retiredPath -PathType Container) -and (Test-CompleteApp $retiredPath)) {
      if (Test-Path -LiteralPath $app) { Rename-FolderWithRetry $app ('app.failed-' + [guid]::NewGuid().ToString('N')) -StopLauncher }
      Rename-FolderWithRetry $retiredPath 'app'
      Write-Step "Recovered the previous Xbox Mode build from $($pending.retired)."
    }
  }
  # The previous manifest belongs with the previous build, also when the folder had
  # already been put back and only the manifest was left to restore.
  if ($pending.manifest -and (Test-CompleteApp $app)) {
    [System.IO.File]::WriteAllText((Join-Path $Stage 'AppxManifest.xml'), $pending.manifest, [System.Text.UTF8Encoding]::new($false))
  }
  # Files and registration agree again: nothing is pending. Otherwise the journal stays,
  # as the note that this device had a registration and it still has to be repaired.
  $registeredHere = Get-RegisteredHere
  if ($registeredHere -and "$($registeredHere.Version)" -ne $pending.target) { Clear-PendingOperation }
  elseif ($pending.wasRegistered -or $registeredHere) { Set-PendingOperation '' $pending.manifest $true $pending.target }
  else { Clear-PendingOperation }
}

# Set-aside folders are only removed when no operation is pending and a complete build is
# in place; until then one of them may be the only good copy.
function Remove-AppLeftovers {
  if (Get-PendingOperation) { return }
  if (Test-Path -LiteralPath (Get-PendingPath)) { return }
  if (!(Test-CompleteApp (Join-Path $Stage 'app'))) { return }
  foreach ($folder in @(Get-AppLeftovers 'retired') + @(Get-AppLeftovers 'failed')) {
    try { Remove-Item -LiteralPath $folder.FullName -Recurse -Force -ErrorAction Stop }
    catch { Write-Step "Leftover $($folder.Name) could not be removed yet: $($_.Exception.Message)" }
  }
}

function Resolve-OrbitSource {
  if ($Source) { $candidates = @($Source) }
  else {
    # Installed copy: <install>\resources\xbox-mode\this.ps1. Repository copy: scripts\windows\this.ps1.
    $candidates = @(
      (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)),
      (Join-Path $env:LOCALAPPDATA 'Programs\MT3K Launcher'),
      (Join-Path $env:ProgramFiles 'MT3K Launcher'),
      (Join-Path $env:LOCALAPPDATA 'Programs\ORBIT'),
      (Join-Path $env:ProgramFiles 'ORBIT')
    )
  }
  $found = $candidates | Where-Object { $_ -and ((Test-Path -LiteralPath (Join-Path $_ 'MT3KLauncher.exe')) -or (Test-Path -LiteralPath (Join-Path $_ 'ORBIT.exe'))) } | Select-Object -First 1
  if (!$found) { throw 'MT3K Launcher is not installed. Install MT3K-Launcher-Setup first, or pass -Source <folder with MT3KLauncher.exe or ORBIT.exe>.' }
  return [System.IO.Path]::GetFullPath($found)
}

function Resolve-PackageVersion([string]$OrbitRoot) {
  if ($Version) { return $Version }
  $releaseManifest = Join-Path $OrbitRoot 'resources\release-manifest.json'
  if (Test-Path -LiteralPath $releaseManifest) {
    $json = Get-Content -LiteralPath $releaseManifest -Raw -Encoding UTF8 | ConvertFrom-Json
    $property = $json.PSObject.Properties['windowsFileVersion']
    if ($property -and "$($property.Value)" -match '^\d+\.\d+\.\d+\.\d+$') { return "$($property.Value)" }
  }
  return '0.1.4.1'
}

function Resolve-ManifestTemplate {
  if ($AssetsRoot) { return (Join-Path $AssetsRoot 'AppxManifest.xml') }
  $shipped = Join-Path $PSScriptRoot 'AppxManifest.xml'
  if (Test-Path -LiteralPath $shipped) { return $shipped }
  return (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'build/xbox/AppxManifest.xml')
}

function New-LauncherManifest([string]$ManifestTemplate, [string]$LauncherExe,
  [string]$PackageVersion, [string]$IdentityName = 'MT3K.OrbitGamingHome',
  [string]$Publisher = 'CN=MT3K Edition', [string]$Architecture = 'x64') {
  [xml]$manifest = Get-Content -LiteralPath $manifestTemplate -Raw -Encoding UTF8
  $ns = [System.Xml.XmlNamespaceManager]::new($manifest.NameTable)
  $ns.AddNamespace('f', 'http://schemas.microsoft.com/appx/manifest/foundation/windows10')
  $ns.AddNamespace('uap', 'http://schemas.microsoft.com/appx/manifest/uap/windows10')
  $ns.AddNamespace('uap3', 'http://schemas.microsoft.com/appx/manifest/uap/windows10/3')
  $manifest.SelectSingleNode('/f:Package/f:Applications/f:Application', $ns).SetAttribute('Executable', "app\$launcherExe")
  $identity = $manifest.SelectSingleNode('/f:Package/f:Identity', $ns)
  $identity.SetAttribute('Name', $IdentityName)
  $identity.SetAttribute('Publisher', $Publisher)
  $identity.SetAttribute('Version', $PackageVersion)
  $identity.SetAttribute('ProcessorArchitecture', $Architecture)
  $manifest.SelectSingleNode('/f:Package/f:Properties/f:DisplayName', $ns).InnerText = $displayName
  $manifest.SelectSingleNode('/f:Package/f:Properties/f:PublisherDisplayName', $ns).InnerText = 'MT3K'
  $manifest.SelectSingleNode('/f:Package/f:Properties/f:Description', $ns).InnerText = 'MT3K Launcher, a controller-first gaming launcher based on ORBIT'
  $manifest.SelectSingleNode('//uap:VisualElements', $ns).SetAttribute('DisplayName', $displayName)
  $manifest.SelectSingleNode('//uap:VisualElements', $ns).SetAttribute('Description', 'MT3K Launcher, a controller-first gaming launcher based on ORBIT')
  $extension = $manifest.SelectSingleNode("//uap3:AppExtension[@Name='windows.gamingApp']", $ns)
  $extension.SetAttribute('DisplayName', $displayName)
  $extension.SetAttribute('Description', 'MT3K Launcher Gaming Home')
  return ,$manifest
}

$refreshHandled = $false
# One run at a time, whatever its mode: two runs working on the same folders and the same
# registration would undo each other. The installer waits for a run that is finishing.
$lock = New-Object System.Threading.Mutex($false, 'MT3KLauncherXboxModeRegistration')
$lockHeld = $false
try {
  try { $lockHeld = $lock.WaitOne([Math]::Max(0, $LockWaitSeconds) * 1000) } catch [System.Threading.AbandonedMutexException] { $lockHeld = $true }
  if (!$lockHeld) { throw 'Another MT3K Launcher registration is still running.' }
  $existing = @(Get-AppxPackage -Name $packageName)
  # Only the journal of an unfinished swap says that this device had a registration and
  # lost it. A device that never registered, or that removed its registration on purpose
  # (-Remove deletes the stage and the journal with it), is not registered silently.
  $pendingRepair = Get-PendingOperation
  $lostRegistration = $OnlyIfRegistered -and !$RefreshManifestOnly -and !$Remove -and $existing.Count -eq 0 -and
    $pendingRepair -and $pendingRepair.wasRegistered
  if ($lostRegistration) { Write-Step 'The Xbox Mode registration is missing; registering it again.' }
  if (($OnlyIfRegistered -or $RefreshManifestOnly) -and !$Remove -and $existing.Count -eq 0 -and !$lostRegistration) {
    Write-Step 'MT3K Launcher is not registered for Xbox Mode; nothing to refresh.'
    if ($RefreshManifestOnly) { exit 0 }
    exit 3
  }

  # Once the caller exits every refresh outcome must bring back the same AUMID.
  # Failures retain the previous manifest and a build-scoped marker; no automatic loop.
  if ($RefreshManifestOnly) {
    $originalManifest = $null
    $manifestPath = $null
    $refreshSucceeded = $false
    try {
      if ($existing.Count -ne 1) { throw 'Expected one existing Xbox Mode registration.' }
      $Stage = $existing[0].InstallLocation
      if ($WaitForProcessId -gt 0) { Wait-Process -Id $WaitForProcessId -ErrorAction SilentlyContinue }
      $manifestPath = Join-Path $Stage 'AppxManifest.xml'
      $originalManifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8
      [xml]$manifest = $originalManifest
      $previousIdentity = $manifest.Package.Identity
      $exe = 'MT3KLauncher.exe'
      if (!(Test-Path -LiteralPath (Join-Path $Stage "app\$exe"))) { throw 'MT3KLauncher.exe is missing; upgrade with the installer.' }
      $manifest = New-LauncherManifest (Resolve-ManifestTemplate) $exe $previousIdentity.Version $previousIdentity.Name $previousIdentity.Publisher $previousIdentity.ProcessorArchitecture
      $manifest.Save($manifestPath)
      Add-AppxPackage -Register $manifestPath
      $refreshSucceeded = $true
      Remove-Item -LiteralPath (Join-Path $Stage 'app/manifest-refresh.failed') -Force -ErrorAction SilentlyContinue
      Write-Step "Xbox Mode manifest refreshed: app\$exe"
    } catch {
      $refreshError = $_
      try {
        if ($originalManifest -and $manifestPath) {
          [System.IO.File]::WriteAllText($manifestPath, $originalManifest, [System.Text.UTF8Encoding]::new($false))
        }
      } catch { Write-Step "Manifest restore failed: $($_.Exception.Message)" }
      try {
        Set-Content -LiteralPath (Join-Path $Stage 'app/manifest-refresh.failed') -Value $refreshError.Exception.Message -Encoding UTF8
      } catch { Write-Step "Failure marker could not be written: $($_.Exception.Message)" }
      Write-Step "Manifest refresh failed; restoring previous manifest: $($refreshError.Exception.Message)"
    } finally {
      # Success launches the new exe; failure attempts activation through the restored manifest. Wait even
      # on preflight failure so activation cannot be swallowed by the exiting app.
      $refreshHandled = $true
      if ($Relaunch) {
        if ($WaitForProcessId -gt 0) { Wait-Process -Id $WaitForProcessId -ErrorAction SilentlyContinue }
        $aumid = if ($RecoveryAumid -match '^MT3K\.OrbitGamingHome_[a-z0-9]{13}!ORBIT$') { $RecoveryAumid } else { $existing[0].PackageFamilyName + '!ORBIT' }
        Start-Process explorer.exe -ArgumentList "shell:AppsFolder\$aumid"
      }
    }
    if ($refreshSucceeded) { exit 0 }
    exit 1
  }

  if (!$Remove) {
    # Validate everything before touching an existing registration.
    $devMode = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock' -ErrorAction SilentlyContinue
    if (!$devMode -or $devMode.PSObject.Properties['AllowDevelopmentWithoutDevLicense'] -eq $null -or $devMode.AllowDevelopmentWithoutDevLicense -ne 1) {
      throw 'Developer Mode is off. Turn it on in Settings > System > For developers, then run this script again.'
    }
    $Source = Resolve-OrbitSource
    $launcherExe = 'MT3KLauncher.exe'
    if (!(Test-Path -LiteralPath (Join-Path $Source $launcherExe))) { throw 'MT3KLauncher.exe is missing; upgrade with the installer.' }
    if (!(Test-CompleteApp $Source)) { throw "The installation in $Source is incomplete (resources\app.asar or locales are missing); run the installer again." }
    if ([System.IO.Path]::GetFullPath($Source).StartsWith([System.IO.Path]::GetFullPath($Stage).TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Use -RefreshManifestOnly for a staged source.' }
    if (!$AssetsRoot -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'AppxManifest.xml'))) { $AssetsRoot = $PSScriptRoot }
    if ($AssetsRoot) {
      $manifestTemplate = Join-Path $AssetsRoot 'AppxManifest.xml'
      $capability = Join-Path $AssetsRoot 'CustomCapability.SCCD'
      $logos = Join-Path $AssetsRoot 'appx'
    } else {
      $repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
      $manifestTemplate = Join-Path $repo 'build\xbox\AppxManifest.xml'
      $capability = Join-Path $repo 'build\xbox\CustomCapability.SCCD'
      $logos = Join-Path $repo 'build\appx'
    }
    foreach ($required in $manifestTemplate, $capability, (Join-Path $logos 'StoreLogo.png')) {
      if (!(Test-Path -LiteralPath $required)) { throw "Missing $required. Run this script from the installed ORBIT or a copy of the repository." }
    }
    $packageVersion = Resolve-PackageVersion $Source
  }

  if ($Remove) {
    Stop-StagedOrbit
    # The journal is what lets a later silent install register again. It goes first: if it
    # cannot be removed, the registration is not removed either.
    Clear-PendingOperation
    foreach ($pkg in $existing) {
      Write-Step "Removing previous registration $($pkg.PackageFullName)"
      Remove-AppxPackage -Package $pkg.PackageFullName
    }
    if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force }
    Write-Step 'MT3K Launcher Xbox Mode registration removed.'
    exit 0
  }

  Restore-InterruptedApp
  Remove-AppLeftovers
  $pendingBefore = Get-PendingOperation
  $wasRegistered = $existing.Count -gt 0 -or ($pendingBefore -and $pendingBefore.wasRegistered)
  # What the journal said before this run, for the ways out on which nothing changed.
  function Reset-PendingOperation {
    if ($pendingBefore) { Set-PendingOperation '' $pendingBefore.manifest $pendingBefore.wasRegistered $pendingBefore.target }
    else { Clear-PendingOperation }
  }

  # The new build is copied into the stage under another name. Until that copy is
  # complete and the swap succeeds, the "app" folder Xbox Mode starts stays as it was.
  $app = Join-Path $Stage 'app'
  $incoming = Join-Path $Stage 'app.incoming'
  $retiredName = 'app.retired-' + [guid]::NewGuid().ToString('N')
  $manifestPath = Join-Path $Stage 'AppxManifest.xml'
  New-Item -ItemType Directory -Force -Path $Stage | Out-Null
  if (Test-Path -LiteralPath $incoming) { Remove-Item -LiteralPath $incoming -Recurse -Force }
  Write-Step "Staging $Source into $Stage"
  $hadApp = $false
  $originalManifest = ''
  try {
    New-Item -ItemType Directory -Force -Path $incoming | Out-Null
    Copy-Item -Path (Join-Path $Source '*') -Destination $incoming -Recurse -Force
    Assert-SameFiles $Source $incoming
    if (!(Test-CompleteApp $incoming)) { throw 'The staged copy is incomplete.' }
    $manifest = New-LauncherManifest $manifestTemplate $launcherExe $packageVersion
    if (Test-Path -LiteralPath $manifestPath -PathType Leaf) { $originalManifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 }

    $hadApp = Test-Path -LiteralPath $app
    if ($hadApp) {
      # From here until the result is confirmed, the journal says where the previous build is.
      Set-PendingOperation $retiredName $originalManifest $wasRegistered $packageVersion
      try { Rename-FolderWithRetry $app $retiredName -StopLauncher }
      catch {
        # Nothing moved. The journal goes back to what it said before this run.
        Reset-PendingOperation
        throw
      }
    }
    try { Rename-FolderWithRetry $incoming 'app' }
    catch {
      # Nothing holds the previous build at this point; it goes straight back. If even
      # that fails, the journal still names it for the next run.
      if ($hadApp) {
        Rename-FolderWithRetry (Join-Path $Stage $retiredName) 'app'
        Reset-PendingOperation
      }
      throw
    }
  } catch {
    if (Test-Path -LiteralPath $incoming) { Remove-Item -LiteralPath $incoming -Recurse -Force -ErrorAction SilentlyContinue }
    throw
  }

  # A registration that lives in another folder can only be restored from its own manifest.
  $previousManifest = $null
  $previousFullName = $null
  if ($existing.Count -gt 0) {
    $previousFullName = "$($existing[0].PackageFullName)"
    if ($existing[0].InstallLocation) {
      $candidateManifest = Join-Path $existing[0].InstallLocation 'AppxManifest.xml'
      $sameFolder = [System.IO.Path]::GetFullPath("$($existing[0].InstallLocation)").TrimEnd('\', '/') -eq [System.IO.Path]::GetFullPath($Stage).TrimEnd('\', '/')
      if (!$sameFolder) {
        if (Test-Path -LiteralPath $candidateManifest -PathType Leaf) { $previousManifest = $candidateManifest }
        else { Write-Step "The registration in $($existing[0].InstallLocation) has no manifest; it cannot be restored if the new one is refused." }
      }
    }
  }
  $registrationPath = Join-Path (Join-Path $Stage 'Public') 'registration.json'
  $originalRegistration = if (Test-Path -LiteralPath $registrationPath -PathType Leaf) { Get-Content -LiteralPath $registrationPath -Raw -Encoding UTF8 } else { $null }
  try {
    # Without a previous build there is nothing to put back, but the registration that is
    # about to be replaced is still owed to this device if the new one is refused.
    if (!$hadApp -and $wasRegistered) { Set-PendingOperation '' $originalManifest $true $packageVersion }
    foreach ($dir in 'assets', 'Public') { New-Item -ItemType Directory -Force -Path (Join-Path $Stage $dir) | Out-Null }
    Copy-Item -Path (Join-Path $logos '*') -Destination (Join-Path $Stage 'assets') -Recurse -Force
    Copy-Item -LiteralPath $capability -Destination (Join-Path $Stage 'CustomCapability.SCCD') -Force
    $manifest.Save($manifestPath)

    # product is a protocol discriminator checked by Install/Verify-OrbitXboxPackage;
    # applicationId is the persistent AUMID. Neither is display copy.
    $registration = [ordered]@{ schemaVersion = 1; product = 'ORBIT'; role = 'gaming-home'; applicationId = 'ORBIT'; version = $packageVersion; channel = 'stable' }
    $registration | ConvertTo-Json | Set-Content -LiteralPath $registrationPath -Encoding UTF8

    foreach ($pkg in $existing) {
      Write-Step "Removing previous registration $($pkg.PackageFullName)"
      Remove-AppxPackage -Package $pkg.PackageFullName
    }
    Write-Step "Registering $packageName $packageVersion"
    Add-AppxPackage -Register $manifestPath
    $registeredNow = @(Get-AppxPackage -Name $packageName)
    if ($registeredNow.Count -ne 1) { throw 'Windows did not report the registration.' }
    $registered = $registeredNow[0]
    $registeredFolder = [System.IO.Path]::GetFullPath("$($registered.InstallLocation)").TrimEnd('\', '/')
    if ($registeredFolder -ne [System.IO.Path]::GetFullPath($Stage).TrimEnd('\', '/')) { throw "Windows registered $registeredFolder instead of $Stage." }
    if ("$($registered.Version)" -ne $packageVersion) { throw "Windows registered version $($registered.Version) instead of $packageVersion." }
  } catch {
    $registrationError = $_
    # Undo in three independent steps, so that a failure in one does not skip the others:
    # the registration that was refused, the files, and the registration that worked.
    $previousStillRegistered = $false
    try {
      $current = @(Get-AppxPackage -Name $packageName)
      $previousStillRegistered = $previousFullName -and $current.Count -eq 1 -and "$($current[0].PackageFullName)" -eq $previousFullName
      if (!$previousStillRegistered) {
        foreach ($pkg in $current) { Remove-AppxPackage -Package $pkg.PackageFullName }
      }
    } catch { Write-Step "The refused registration could not be removed: $($_.Exception.Message)" }

    $filesRestored = !$hadApp
    if ($hadApp) {
      try {
        Rename-FolderWithRetry $app ('app.failed-' + [guid]::NewGuid().ToString('N')) -StopLauncher
        Rename-FolderWithRetry (Join-Path $Stage $retiredName) 'app'
        if ($originalManifest) { [System.IO.File]::WriteAllText($manifestPath, $originalManifest, [System.Text.UTF8Encoding]::new($false)) }
        if ($null -ne $originalRegistration) { [System.IO.File]::WriteAllText($registrationPath, $originalRegistration, [System.Text.UTF8Encoding]::new($false)) }
        $filesRestored = $true
        Write-Step 'The previous Xbox Mode build was put back.'
      } catch { Write-Step "The previous build could not be put back; it stays in $retiredName for the next run: $($_.Exception.Message)" }
    }

    # The registration goes back to where it was: its own folder when it lived elsewhere.
    $restoreManifest = if ($previousManifest) { $previousManifest } elseif ($hadApp -and $filesRestored -and $originalManifest) { $manifestPath } else { $null }
    $registrationRestored = $previousStillRegistered -or $existing.Count -eq 0
    if (!$registrationRestored -and $restoreManifest -and (Test-Path -LiteralPath $restoreManifest -PathType Leaf)) {
      try {
        Add-AppxPackage -Register $restoreManifest
        $registrationRestored = @(Get-AppxPackage -Name $packageName).Count -eq 1
        if ($registrationRestored) { Write-Step 'The previous Xbox Mode build is registered again.' }
      } catch { Write-Step "The previous build could not be registered again: $($_.Exception.Message)" }
    }

    if ($filesRestored -and $registrationRestored -and !($wasRegistered -and $existing.Count -eq 0)) {
      Clear-PendingOperation
      Remove-AppLeftovers
    } elseif ($filesRestored) {
      # The files are back but the registration is not: the next install repairs it.
      Set-PendingOperation '' $originalManifest $true $packageVersion
    }
    throw $registrationError
  }
  Clear-PendingOperation
  Remove-AppLeftovers
  Write-Step "Registered $($registered.PackageFullName) at $($registered.InstallLocation)"
  Write-Step 'Done. Open Settings > Gaming > Xbox mode > Choose home app and pick MT3K Launcher.'
  exit 0
} catch {
  # Get-AppxPackage itself can fail before the refresh block. The parent passes
  # its verified stage/AUMID so that failure also gets a sticky marker/recovery.
  if ($RefreshManifestOnly -and !$refreshHandled) {
    try { Set-Content -LiteralPath (Join-Path $Stage 'app/manifest-refresh.failed') -Value $_.Exception.Message -Encoding UTF8 }
    catch { Write-Warning "Failure marker could not be written: $($_.Exception.Message)" }
    if ($Relaunch -and $RecoveryAumid -match '^MT3K\.OrbitGamingHome_[a-z0-9]{13}!ORBIT$') {
      if ($WaitForProcessId -gt 0) { Wait-Process -Id $WaitForProcessId -ErrorAction SilentlyContinue }
      Start-Process explorer.exe -ArgumentList "shell:AppsFolder\$RecoveryAumid"
    }
  }
  Write-Step "Failed: $($_.Exception.Message)"
  exit 1
} finally {
  # Runs on every way out, "exit" included.
  if ($lockHeld) { $lock.ReleaseMutex() }
  $lock.Dispose()
}
