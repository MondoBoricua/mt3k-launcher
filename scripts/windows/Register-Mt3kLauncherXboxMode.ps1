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
  [switch]$Remove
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

# Move-Item into a folder that exists would nest the source inside it instead of failing.
function Move-Folder([string]$From, [string]$To) {
  if (Test-Path -LiteralPath $To) { throw "Cannot move to $To because it already exists." }
  Move-Item -LiteralPath $From -Destination $To -ErrorAction Stop
}

# Renaming a folder fails while any file in it is open, so either the whole folder moves
# or nothing does: a build in use is never half deleted. With -StopLauncher a launcher
# that Xbox Mode brought back in the meantime is stopped again before each attempt.
function Move-FolderWithRetry([string]$From, [string]$To, [switch]$StopLauncher) {
  $attempts = 10
  for ($attempt = 1; $attempt -le $attempts; $attempt++) {
    if ($StopLauncher) { Stop-StagedOrbit }
    try { Move-Folder $From $To; return }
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

function Test-CompleteBuild([string]$Root) {
  if (!(Test-Path -LiteralPath (Join-Path $Root 'AppxManifest.xml') -PathType Leaf)) { return $false }
  return (Test-CompleteApp (Join-Path $Root 'app'))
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

# Folders this script set aside: "<stage>.retired-<32 hex>" (the build before a swap) and
# "<stage>.failed-<32 hex>" (a build that could not be registered). Anything else next to
# the stage belongs to someone else and is never touched.
function Get-StageLeftovers([string]$Kind) {
  $parent = Split-Path -Parent $Stage
  if (!(Test-Path -LiteralPath $parent)) { return @() }
  $pattern = '^' + [regex]::Escape((Split-Path -Leaf $Stage)) + '\.' + $Kind + '-[0-9a-f]{32}$'
  return @(Get-ChildItem -LiteralPath $parent -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match $pattern } |
    Sort-Object LastWriteTimeUtc -Descending)
}

# A run that failed and could not put the previous build back left it under a retired
# name. It is the only good copy, so it returns to its place before anything else happens.
function Restore-InterruptedStage {
  if (Test-CompleteBuild $Stage) { return }
  $candidate = Get-StageLeftovers 'retired' | Where-Object { Test-CompleteBuild $_.FullName } | Select-Object -First 1
  if (!$candidate) { return }
  if (Test-Path -LiteralPath $Stage) {
    Move-FolderWithRetry $Stage ("$Stage.failed-" + [guid]::NewGuid().ToString('N')) -StopLauncher
  }
  Move-FolderWithRetry $candidate.FullName $Stage
  Write-Step "Recovered the previous Xbox Mode build from $($candidate.Name)."
}

# Only while a complete build is in place: until then a leftover may be the only good copy.
function Remove-StageLeftovers {
  if (!(Test-CompleteBuild $Stage)) { return }
  foreach ($folder in @(Get-StageLeftovers 'retired') + @(Get-StageLeftovers 'failed')) {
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
try {
  $existing = @(Get-AppxPackage -Name $packageName)
  # A registration that an earlier failed run lost is repaired by the next install: the
  # staged copy and its marker (or a set-aside build) show that this device had one.
  $lostRegistration = $OnlyIfRegistered -and !$RefreshManifestOnly -and !$Remove -and $existing.Count -eq 0 -and (
    (Test-Path -LiteralPath (Join-Path (Join-Path $Stage 'Public') 'registration.json') -PathType Leaf) -or
    @(Get-StageLeftovers 'retired').Count -gt 0)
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
    foreach ($pkg in $existing) {
      Write-Step "Removing previous registration $($pkg.PackageFullName)"
      Remove-AppxPackage -Package $pkg.PackageFullName
    }
    if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force }
    Write-Step 'MT3K Launcher Xbox Mode registration removed.'
    exit 0
  }

  # One registration at a time: two runs sharing the same work folders would destroy each other's copy.
  $lock = New-Object System.Threading.Mutex($false, 'MT3KLauncherXboxModeRegistration')
  $lockHeld = $false
  try { $lockHeld = $lock.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $lockHeld = $true }
  if (!$lockHeld) { $lock.Dispose(); throw 'Another MT3K Launcher registration is still running.' }
  try {
    Restore-InterruptedStage
    Remove-StageLeftovers

    # The new build is prepared next to the live one. Until it is complete and the swap
    # succeeds, the copy Xbox Mode starts stays exactly as it was.
    $incoming = "$Stage.incoming"
    $retired = "$Stage.retired-" + [guid]::NewGuid().ToString('N')
    if (Test-Path -LiteralPath $incoming) { Remove-Item -LiteralPath $incoming -Recurse -Force }
    Write-Step "Staging $Source into $Stage"
    $hadStage = $false
    try {
      foreach ($dir in 'app', 'assets', 'Public') { New-Item -ItemType Directory -Force -Path (Join-Path $incoming $dir) | Out-Null }
      Copy-Item -Path (Join-Path $Source '*') -Destination (Join-Path $incoming 'app') -Recurse -Force
      Copy-Item -Path (Join-Path $logos '*') -Destination (Join-Path $incoming 'assets') -Recurse -Force
      Copy-Item -LiteralPath $capability -Destination (Join-Path $incoming 'CustomCapability.SCCD') -Force

      $manifest = New-LauncherManifest $manifestTemplate $launcherExe $packageVersion
      $manifest.Save((Join-Path $incoming 'AppxManifest.xml'))

      # product is a protocol discriminator checked by Install/Verify-OrbitXboxPackage;
      # applicationId is the persistent AUMID. Neither is display copy.
      $registration = [ordered]@{ schemaVersion = 1; product = 'ORBIT'; role = 'gaming-home'; applicationId = 'ORBIT'; version = $packageVersion; channel = 'stable' }
      $registration | ConvertTo-Json | Set-Content -LiteralPath (Join-Path (Join-Path $incoming 'Public') 'registration.json') -Encoding UTF8
      Assert-SameFiles $Source (Join-Path $incoming 'app')
      if (!(Test-CompleteBuild $incoming)) { throw 'The staged copy is incomplete.' }

      $hadStage = Test-Path -LiteralPath $Stage
      if ($hadStage) { Move-FolderWithRetry $Stage $retired -StopLauncher }
      try { Move-FolderWithRetry $incoming $Stage }
      catch {
        # The live folder is free at this point; the previous build goes straight back.
        if ($hadStage) { Move-FolderWithRetry $retired $Stage }
        throw
      }
    } catch {
      if (Test-Path -LiteralPath $incoming) { Remove-Item -LiteralPath $incoming -Recurse -Force -ErrorAction SilentlyContinue }
      throw
    }

    # A registration that lives in another folder can only be restored from its own manifest.
    $previousManifest = $null
    if ($existing.Count -gt 0 -and $existing[0].InstallLocation) {
      $candidateManifest = Join-Path $existing[0].InstallLocation 'AppxManifest.xml'
      $sameFolder = [System.IO.Path]::GetFullPath($existing[0].InstallLocation).TrimEnd('\', '/') -eq [System.IO.Path]::GetFullPath($Stage).TrimEnd('\', '/')
      if (!$sameFolder -and (Test-Path -LiteralPath $candidateManifest -PathType Leaf)) { $previousManifest = $candidateManifest }
    }
    try {
      foreach ($pkg in $existing) {
        Write-Step "Removing previous registration $($pkg.PackageFullName)"
        Remove-AppxPackage -Package $pkg.PackageFullName
      }
      Write-Step "Registering $packageName $packageVersion"
      Add-AppxPackage -Register (Join-Path $Stage 'AppxManifest.xml')
      $registeredNow = @(Get-AppxPackage -Name $packageName)
      if ($registeredNow.Count -ne 1) { throw 'Windows did not report the registration.' }
      $registered = $registeredNow[0]
      $registeredFolder = [System.IO.Path]::GetFullPath("$($registered.InstallLocation)").TrimEnd('\', '/')
      if ($registeredFolder -ne [System.IO.Path]::GetFullPath($Stage).TrimEnd('\', '/')) { throw "Windows registered $registeredFolder instead of $Stage." }
      if ("$($registered.Version)" -ne $packageVersion) { throw "Windows registered version $($registered.Version) instead of $packageVersion." }
    } catch {
      $registrationError = $_
      # Put the build that worked back, and register it again when it had been registered.
      try {
        foreach ($pkg in @(Get-AppxPackage -Name $packageName)) { Remove-AppxPackage -Package $pkg.PackageFullName }
        $restoreManifest = $previousManifest
        if ($hadStage) {
          Move-FolderWithRetry $Stage ("$Stage.failed-" + [guid]::NewGuid().ToString('N')) -StopLauncher
          Move-FolderWithRetry $retired $Stage
          $restoreManifest = Join-Path $Stage 'AppxManifest.xml'
          Write-Step 'The previous Xbox Mode build was put back.'
        }
        if ($existing.Count -gt 0 -and $restoreManifest -and (Test-Path -LiteralPath $restoreManifest -PathType Leaf)) {
          Add-AppxPackage -Register $restoreManifest
          Write-Step 'The previous Xbox Mode build is registered again.'
        }
        Remove-StageLeftovers
      } catch { Write-Step "The previous build could not be restored: $($_.Exception.Message)" }
      throw $registrationError
    }
    Remove-StageLeftovers
  } finally {
    $lock.ReleaseMutex()
    $lock.Dispose()
  }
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
}
