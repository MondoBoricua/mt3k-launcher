# Cross-platform parser and pure-helper checks. Does not register packages or
# touch the registry. Run with pwsh on macOS or powershell on Windows.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$files = @('Register-Mt3kLauncherXboxMode.ps1', 'Register-OrbitMt3kXboxMode.ps1',
  'Build-OrbitXboxPackage.ps1', 'Install-OrbitXboxMode.ps1',
  'Verify-OrbitRelease.ps1', 'Verify-OrbitXboxPackage.ps1')
foreach ($file in $files) {
  $parseErrors = $null; $tokens = $null
  $null = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $file), [ref]$tokens, [ref]$parseErrors)
  if ($parseErrors.Count) { throw "$file : $($parseErrors[0].Message)" }
}
$text = Get-Content (Join-Path $root 'src/main/appUpdateService.ts') -Raw
$script = [regex]::Match($text, '(?s)const COMMUNITY_PACKAGE_UPDATE_SCRIPT = String.raw`(.*?)`').Groups[1].Value
if (!$script) { throw 'Updater script not found' }
$parseErrors = $null; $tokens = $null
$ast = [System.Management.Automation.Language.Parser]::ParseInput($script, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw "Updater: $($parseErrors[0].Message)" }
$helper = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Resolve-LauncherExe' }, $true)
. ([scriptblock]::Create($helper.Extent.Text))
$temp = Join-Path ([System.IO.Path]::GetTempPath()) ('mt3k-exe-' + [guid]::NewGuid().ToString('N'))
try {
  New-Item -ItemType Directory $temp | Out-Null
  if ($null -ne (Resolve-LauncherExe $temp)) { throw 'Empty archive accepted' }
  New-Item -ItemType File (Join-Path $temp 'ORBIT.exe') | Out-Null
  if ((Resolve-LauncherExe $temp) -ne 'ORBIT.exe') { throw 'Old-only archive rejected' }
  New-Item -ItemType File (Join-Path $temp 'MT3KLauncher.exe') | Out-Null
  if ((Resolve-LauncherExe $temp) -ne 'MT3KLauncher.exe') { throw 'New exe not preferred' }
  Remove-Item (Join-Path $temp 'ORBIT.exe')
  if ((Resolve-LauncherExe $temp) -ne 'MT3KLauncher.exe') { throw 'New-only archive rejected' }
} finally { Remove-Item $temp -Recurse -Force }
Write-Host 'PASS: six Windows scripts and embedded updater parse; actual archive helper accepts either executable and prefers MT3KLauncher.exe'

# Run the exact NSIS probe with process/sleep mocks in child PowerShell hosts.
# No executable is launched by the probe; a framework assembly stands in for
# the managed stub, and this host's native executable for pre-rename Electron.
$installerText = Get-Content (Join-Path $root 'build/installer.nsh') -Raw
$probe = [regex]::Match($installerText, 'nsExec::ExecToStack.*?-Command "([^"\r\n]+)"').Groups[1].Value.Replace('$$', '$')
if (!$probe) { throw 'NSIS shutdown probe not found' }
$probeFile = Join-Path ([IO.Path]::GetTempPath()) ('mt3k-shutdown-' + [guid]::NewGuid().ToString('N') + '.ps1')
$previousExe = $env:MT3K_SHUTDOWN_EXE
$hostExe = (Get-Process -Id $PID).Path
try {
  foreach ($case in @(
    @{ Name = 'stub already stopped'; Exe = [object].Assembly.Location; Busy = 0; Exit = 10; Sleeps = 0 },
    @{ Name = 'stub child stops'; Exe = [object].Assembly.Location; Busy = 3; Exit = 10; Sleeps = 3 },
    @{ Name = 'stub child timeout'; Exe = [object].Assembly.Location; Busy = 101; Exit = 2; Sleeps = 100 },
    @{ Name = 'real native ORBIT'; Exe = $hostExe; Busy = 101; Exit = 0; Sleeps = 0 },
    @{ Name = 'unreadable executable'; Exe = $probeFile + '.missing'; Busy = 0; Exit = 2; Sleeps = 0 }
  )) {
    $env:MT3K_SHUTDOWN_EXE = $case.Exe
    $mock = @'
$script:calls = 0; $script:sleeps = 0
function Get-Process { param($Name, $ErrorAction) if ($Name -ne 'MT3KLauncher') { throw 'Wrong process' }; $script:calls++; if ($script:calls -le BUSY) { [pscustomobject]@{ Id = 123 } } }
function Start-Sleep { param($Milliseconds) if ($Milliseconds -ne 100) { throw 'Wrong interval' }; $script:sleeps++ }
'@
    $body = $mock.Replace('BUSY', [string]$case.Busy) + "`ntry {`n" + $probe + "`n} finally { Write-Output ('sleeps=' + `$script:sleeps) }"
    [IO.File]::WriteAllText($probeFile, $body)
    $output = & $hostExe -NoProfile -File $probeFile
    if ($LASTEXITCODE -ne $case.Exit -or $output -notcontains ('sleeps=' + $case.Sleeps)) { throw "Shutdown probe failed: $($case.Name), exit=$LASTEXITCODE output=$output" }
  }
} finally {
  $env:MT3K_SHUTDOWN_EXE = $previousExe
  Remove-Item $probeFile -Force -ErrorAction SilentlyContinue
}
Write-Host 'PASS: NSIS stub probe skips shutdown, waits at most 10 seconds, fails on timeout and preserves native ORBIT shutdown'

# Exercise the actual in-place refresh with AppX cmdlets mocked. This verifies
# filesystem/XML behavior, not Windows deployment, package identity or WMI.
$stageFixture = Join-Path ([System.IO.Path]::GetTempPath()) ('mt3k-manifest-' + [guid]::NewGuid().ToString('N'))
try {
  New-Item -ItemType Directory (Join-Path $stageFixture 'app') -Force | Out-Null
  New-Item -ItemType File (Join-Path $stageFixture 'app/MT3KLauncher.exe') | Out-Null
  $shippedAssets = Join-Path $stageFixture 'app/resources/xbox-mode'
  New-Item -ItemType Directory $shippedAssets -Force | Out-Null
  Copy-Item (Join-Path $root 'build/xbox/AppxManifest.xml') $shippedAssets
  Copy-Item (Join-Path $PSScriptRoot 'Register-Mt3kLauncherXboxMode.ps1') $shippedAssets
  $manifestPath = Join-Path $stageFixture 'AppxManifest.xml'
  $original = (Get-Content (Join-Path $root 'build/xbox/AppxManifest.xml') -Raw).Replace('ORBIT.GamingHome', 'MT3K.OrbitGamingHome').Replace('app\MT3KLauncher.exe', 'app\ORBIT.exe')
  $original = $original -replace '<desktop6:(Registry|FileSystem)WriteVirtualization>disabled</desktop6:(Registry|FileSystem)WriteVirtualization>', ''
  $original = $original.Replace('<rescap:Capability Name="unvirtualizedResources" />', '').Replace('Version="0.1.4.0"', 'Version="0.1.4.16"').Replace('Publisher="CN=Open Source Developer Luis Antonio Garcia Roque, O=Open Source Developer, L=Alfdorf, S=Baden-Württemberg, C=DE"', 'Publisher="CN=MT3K Edition"')
  [System.IO.File]::WriteAllText($manifestPath, $original)
  function Get-AppxPackage { param($Name) if ($global:mt3kNoPackage) { return }; [pscustomobject]@{ InstallLocation = $stageFixture; PackageFamilyName = 'MT3K.OrbitGamingHome_123456789abcd' } }
  function Add-AppxPackage {
    param($Register)
    if ($global:mt3kTestFailDeployment) { throw 'Simulated deployment error' }
    [xml]$candidate = Get-Content -LiteralPath $Register -Raw
    $target = @($candidate.Package.Applications.Application)[0].Executable
    if ($target -ne 'app\MT3KLauncher.exe' -or !(Test-Path -LiteralPath (Join-Path $stageFixture $target))) {
      throw 'Registration references a missing or retired executable'
    }
    $global:mt3kTestRegisteredManifest = $Register
  }
  function Start-Process { param($FilePath, $ArgumentList) $global:mt3kLaunches += $ArgumentList }
  $global:mt3kLaunches = @()
  $global:mt3kNoPackage = $false
  function Remove-AppxPackage { throw 'Refresh must not remove the package' }
  function Get-CimInstance { throw 'Refresh must not stop/copy the staged app' }
  function Get-WmiObject { throw 'Refresh must not stop/copy the staged app via WMI' }
  $global:mt3kTestFailDeployment = $false
  & (Join-Path $shippedAssets 'Register-Mt3kLauncherXboxMode.ps1') -Stage $stageFixture -OnlyIfRegistered -RefreshManifestOnly -Relaunch
  if ($LASTEXITCODE -ne 0) { throw 'Refresh failed' }
  if ($global:mt3kLaunches.Count -ne 1) { throw 'Successful refresh did not relaunch exactly once' }
  [xml]$updated = Get-Content $manifestPath -Raw
  if (@($updated.Package.Applications.Application)[0].Executable -ne 'app\MT3KLauncher.exe') { throw 'Manifest executable did not change' }
  if (@($updated.Package.Applications.Application)[0].Id -ne 'ORBIT' -or $updated.Package.Identity.Name -ne 'MT3K.OrbitGamingHome') { throw 'Identity changed' }
  if ($updated.Package.Identity.Version -ne '0.1.4.16' -or $updated.Package.Identity.Publisher -ne 'CN=MT3K Edition') { throw 'Refresh changed version/publisher' }
  $ns = [Xml.XmlNamespaceManager]::new($updated.NameTable)
  $ns.AddNamespace('f', 'http://schemas.microsoft.com/appx/manifest/foundation/windows10')
  $ns.AddNamespace('rescap', 'http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities')
  $ns.AddNamespace('desktop6', 'http://schemas.microsoft.com/appx/manifest/desktop/windows10/6')
  if (!$updated.SelectSingleNode("/f:Package/f:Capabilities/rescap:Capability[@Name='unvirtualizedResources']", $ns)) { throw 'Refresh failed to add opt-out' }
  foreach ($property in 'RegistryWriteVirtualization', 'FileSystemWriteVirtualization') {
    if ($updated.SelectSingleNode("/f:Package/f:Properties/desktop6:$property", $ns).InnerText -ne 'disabled') { throw 'Virtualization remains enabled' }
  }
  foreach ($prefix in 'desktop6', 'rescap') {
    if ($updated.Package.IgnorableNamespaces.Split(' ') -notcontains $prefix) { throw "Missing ignorable namespace: $prefix" }
  }
  $rank = -1
  foreach ($cap in $updated.Package.Capabilities.ChildNodes | Where-Object { $_ -is [Xml.XmlElement] }) {
    $nextRank = if ($cap.NamespaceURI -eq $ns.LookupNamespace('f')) { 0 } elseif ($cap.NamespaceURI -eq $ns.LookupNamespace('rescap')) { 1 } else { 2 }
    if ($nextRank -lt $rank) { throw 'Capabilities out of schema order' }; $rank = $nextRank
  }
  foreach ($family in $updated.Package.Dependencies.TargetDeviceFamily) {
    if ([version]$family.MinVersion -lt [version]'10.0.18362.0') { throw 'Minimum OS too old for opt-out' }
  }
  Write-Host 'PASS: old manifest regenerated without ORBIT.exe in stage, with AppData/HKCU opt-out, capability order, namespaces and preserved identity/version'
  if ($global:mt3kTestRegisteredManifest -ne $manifestPath) { throw 'Wrong manifest registered' }
  [System.IO.File]::WriteAllText($manifestPath, $original)
  # The already-renamed executable must also receive the opt-out, using the
  # same explicit shipped AssetsRoot as the in-app updater.
  [IO.File]::WriteAllText($manifestPath, $original.Replace('app\ORBIT.exe', 'app\MT3KLauncher.exe'))
  & (Join-Path $shippedAssets 'Register-Mt3kLauncherXboxMode.ps1') -Stage $stageFixture -RefreshManifestOnly -AssetsRoot $shippedAssets
  if ($LASTEXITCODE -ne 0 -or (Get-Content $manifestPath -Raw) -notmatch 'Name="unvirtualizedResources"') { throw 'Matching-executable refresh missed opt-out' }
  [IO.File]::WriteAllText($manifestPath, $original)
  $global:mt3kTestFailDeployment = $true
  & (Join-Path $shippedAssets 'Register-Mt3kLauncherXboxMode.ps1') -Stage $stageFixture -OnlyIfRegistered -RefreshManifestOnly -Relaunch
  if ($LASTEXITCODE -ne 1) { throw 'Deployment failure was not propagated' }
  if ((Get-Content $manifestPath -Raw) -cne $original) { throw 'Original manifest was not restored' }
  $failureMarker = Join-Path $stageFixture 'app/manifest-refresh.failed'
  if (!(Test-Path $failureMarker)) { throw 'Failure marker missing from build directory' }
  if ($global:mt3kLaunches.Count -ne 2) { throw 'Failed refresh did not recover via AUMID' }
  # Preflight errors are inside recovery too, before XML mutation / registration.
  Remove-Item (Join-Path $stageFixture 'app/MT3KLauncher.exe')
  & (Join-Path $shippedAssets 'Register-Mt3kLauncherXboxMode.ps1') -Stage $stageFixture -RefreshManifestOnly -Relaunch
  if ($LASTEXITCODE -ne 1 -or $global:mt3kLaunches.Count -ne 3) { throw 'Preflight failure lost launcher activation' }
  if (!(Test-Path $failureMarker)) { throw 'Preflight failure did not retain marker' }
  New-Item -ItemType File (Join-Path $stageFixture 'app/MT3KLauncher.exe') | Out-Null
  $global:mt3kTestFailDeployment = $false
  & (Join-Path $shippedAssets 'Register-Mt3kLauncherXboxMode.ps1') -Stage $stageFixture -RefreshManifestOnly -Relaunch
  if ($LASTEXITCODE -ne 0 -or (Test-Path $failureMarker)) { throw 'Successful registration did not clear marker' }
  $global:mt3kNoPackage = $true
  $before = Get-Content $manifestPath -Raw
  & (Join-Path $shippedAssets 'Register-Mt3kLauncherXboxMode.ps1') -Stage $stageFixture -OnlyIfRegistered -RefreshManifestOnly -Relaunch
  if ($LASTEXITCODE -ne 0 -or $global:mt3kLaunches.Count -ne 4) { throw 'No registration must be a successful no-op' }
  if ((Get-Content $manifestPath -Raw) -cne $before) { throw 'No-package refresh mutated manifest' }
  & (Join-Path $shippedAssets 'Register-Mt3kLauncherXboxMode.ps1') -Stage $stageFixture -OnlyIfRegistered
  if ($LASTEXITCODE -ne 3) { throw 'Installer registration prompt contract changed' }
  function Get-AppxPackage { param($Name) throw 'Simulated AppX lookup error' }
  & (Join-Path $shippedAssets 'Register-Mt3kLauncherXboxMode.ps1') -Stage $stageFixture -RefreshManifestOnly -Relaunch -RecoveryAumid 'MT3K.OrbitGamingHome_123456789abcd!ORBIT'
  if ($LASTEXITCODE -ne 1 -or $global:mt3kLaunches.Count -ne 5 -or !(Test-Path $failureMarker)) { throw 'AppX lookup failure lost recovery or marker' }
} finally {
  Remove-Item $stageFixture -Recurse -Force
  Remove-Variable mt3kTestFailDeployment, mt3kTestRegisteredManifest -Scope Global -ErrorAction SilentlyContinue
  Remove-Item Function:Get-AppxPackage, Function:Add-AppxPackage, Function:Remove-AppxPackage, Function:Get-CimInstance, Function:Get-WmiObject, Function:Start-Process
}
Write-Host 'PASS: actual manifest refresh preserves identity, avoids restaging and restores the manifest on simulated deployment failure'
# Exercise the actual updater rollback functions with filesystem sharing failures.
foreach ($name in @('Move-AppDirectoryWithRetry', 'Restore-PreviousApp')) {
  $helper = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name }, $true)
  if (!$helper) { throw "Missing updater helper $name" }
  . ([scriptblock]::Create($helper.Extent.Text))
}
$rollbackFixture = Join-Path ([System.IO.Path]::GetTempPath()) ('mt3k-rollback-' + [guid]::NewGuid().ToString('N'))
try {
  $PackageRoot = $rollbackFixture
  $AppDir = Join-Path $PackageRoot 'app'
  $previous = Join-Path $PackageRoot 'app.previous'
  New-Item -ItemType Directory $AppDir, $previous -Force | Out-Null
  Set-Content (Join-Path $AppDir 'new.txt') 'new'
  Set-Content (Join-Path $previous 'old.txt') 'old'
  $swapped = $true
  $originalManifest = $original.Replace('MT3K Launcher', 'MT3K Launcher José Игры')
  $script:moveAttempts = 0
  $script:rollbackLogs = @()
  function Write-UpdateLog { param($Message) $script:rollbackLogs += $Message }
  function Start-Sleep { param($Milliseconds) }
  function Get-AppxPackage { param($Name) return }
  function Add-AppxPackage { throw 'No registration should not attempt AppX deployment' }
  function Move-Item {
    param($LiteralPath, $Destination, $ErrorAction)
    if ($LiteralPath -eq $AppDir) {
      $script:moveAttempts++
      if ($script:moveAttempts -le 2) { throw 'Simulated sharing violation' }
    }
    Microsoft.PowerShell.Management\Move-Item -LiteralPath $LiteralPath -Destination $Destination -ErrorAction Stop
  }
  Restore-PreviousApp
  if ($script:moveAttempts -ne 3) { throw 'Sharing violation was not retried' }
  if (!(Test-Path (Join-Path $AppDir 'old.txt'))) { throw 'Previous app was not restored' }
  if ((Get-Content (Join-Path $PackageRoot 'AppxManifest.xml') -Raw -Encoding UTF8) -cne $originalManifest) { throw 'Rollback lost UTF-8 manifest' }
  if ($script:rollbackLogs.Count -lt 3) { throw 'Rollback did not log retries' }
  # Exhausted retries preserve both trees, including the live new build.
  Microsoft.PowerShell.Management\Move-Item -LiteralPath $AppDir -Destination $previous
  New-Item -ItemType Directory $AppDir | Out-Null
  Set-Content (Join-Path $AppDir 'new.txt') 'new'
  function Move-Item { param($LiteralPath, $Destination, $ErrorAction) throw 'Still locked' }
  $failed = $false
  try { Restore-PreviousApp } catch { $failed = $true }
  if (!$failed -or !(Test-Path (Join-Path $AppDir 'new.txt')) -or !(Test-Path (Join-Path $previous 'old.txt'))) { throw 'Exhausted rollback damaged a build' }
  if ($script -notmatch 'try \{ Restore-PreviousApp \}' -or $script -notmatch 'rollback failed; retained app.previous') { throw 'Rollback errors are not caught/logged by updater' }
  if ($script -notmatch '\$originalManifest = Get-Content[^\r\n]+-Encoding UTF8') { throw 'Manifest snapshot encoding missing' }
} finally {
  Remove-Item Function:Move-Item, Function:Start-Sleep, Function:Get-AppxPackage, Function:Add-AppxPackage, Function:Write-UpdateLog
  Remove-Item $rollbackFixture -Recurse -Force
}
Write-Host 'PASS: refresh success/failure/preflight/no-registration recovery; build-scoped marker; rollback retries, UTF-8 and retained builds'

# Exercise the full installer registration with AppX, WMI and the registry mocked.
# The build Xbox Mode starts must survive every failure of an upgrade, and a build
# that a failed run set aside must never be deleted while it is the only good copy.
$swapRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('mt3k swap ' + [guid]::NewGuid().ToString('N'))
$registerScript = Join-Path $PSScriptRoot 'Register-Mt3kLauncherXboxMode.ps1'
try {
  $swapSource = Join-Path $swapRoot 'install'
  $swapAssets = Join-Path $swapRoot 'assets'
  $swapStage = Join-Path $swapRoot 'ORBIT-MT3K-XboxMode'
  $swapLog = Join-Path $swapRoot 'register.log'
  $guidA = 'a' * 32
  $guidB = 'b' * 32
  function New-Source {
    if (Test-Path $swapSource) { Microsoft.PowerShell.Management\Remove-Item $swapSource -Recurse -Force }
    New-Item -ItemType Directory (Join-Path $swapSource 'resources'), (Join-Path $swapSource 'locales') -Force | Out-Null
    Set-Content (Join-Path $swapSource 'MT3KLauncher.exe') 'new build'
    Set-Content (Join-Path $swapSource 'locales/es.pak') 'new locale'
    Set-Content (Join-Path $swapSource 'locales/en-US.pak') 'new locale en'
    Set-Content (Join-Path $swapSource 'resources/app.asar') 'new asar'
    Set-Content (Join-Path $swapSource 'resources/release-manifest.json') '{"windowsFileVersion":"0.1.4.25"}'
  }
  New-Source
  New-Item -ItemType Directory (Join-Path $swapAssets 'appx') -Force | Out-Null
  Copy-Item (Join-Path $root 'build/xbox/AppxManifest.xml') $swapAssets
  Set-Content (Join-Path $swapAssets 'CustomCapability.SCCD') 'sccd'
  Set-Content (Join-Path $swapAssets 'appx/StoreLogo.png') 'logo'
  function New-OldBuild([string]$At) {
    New-Item -ItemType Directory (Join-Path $At 'app/locales'), (Join-Path $At 'app/resources'), (Join-Path $At 'Public') -Force | Out-Null
    Set-Content (Join-Path $At 'app/MT3KLauncher.exe') 'old build'
    Set-Content (Join-Path $At 'app/locales/es.pak') 'old locale'
    Set-Content (Join-Path $At 'app/resources/app.asar') 'old asar'
    Set-Content (Join-Path $At 'AppxManifest.xml') '<old manifest Version="0.1.4.24"/>'
    Set-Content (Join-Path $At 'Public/registration.json') '{}'
  }
  function Clear-Stage {
    Get-ChildItem $swapRoot -Directory | Where-Object { $_.Name -like 'ORBIT-MT3K-XboxMode*' } | ForEach-Object { Microsoft.PowerShell.Management\Remove-Item $_.FullName -Recurse -Force }
  }
  function New-InstalledStage { Clear-Stage; New-OldBuild $swapStage }
  function Test-OldBuild([string]$At) {
    (Test-Path (Join-Path $At 'app/MT3KLauncher.exe')) -and
    ((Get-Content (Join-Path $At 'app/MT3KLauncher.exe') -Raw).Trim() -eq 'old build') -and
    ((Get-Content (Join-Path $At 'app/locales/es.pak') -Raw).Trim() -eq 'old locale') -and
    ((Get-Content (Join-Path $At 'app/resources/app.asar') -Raw).Trim() -eq 'old asar') -and
    ((Get-Content (Join-Path $At 'AppxManifest.xml') -Raw).Trim() -eq '<old manifest Version="0.1.4.24"/>')
  }
  function Assert-OldStageIntact([string]$Case) { if (!(Test-OldBuild $swapStage)) { throw "$Case : the installed build changed" } }
  function Assert-NewStage([string]$Case) {
    if ((Get-Content (Join-Path $swapStage 'app/MT3KLauncher.exe') -Raw).Trim() -ne 'new build') { throw "$Case : the new build is not staged" }
    if ((Get-Content (Join-Path $swapStage 'app/locales/es.pak') -Raw).Trim() -ne 'new locale') { throw "$Case : the new locales are not staged" }
    if (!(Test-Path (Join-Path $swapStage 'Public/registration.json')) -or !(Test-Path (Join-Path $swapStage 'CustomCapability.SCCD'))) { throw "$Case : registration files are missing" }
  }
  function Get-SwapSiblings { @(Get-ChildItem $swapRoot -Directory | Where-Object { $_.Name -like 'ORBIT-MT3K-XboxMode.*' } | ForEach-Object { $_.Name } | Sort-Object) }
  function Assert-NoSwapLeftovers([string]$Case) {
    $left = Get-SwapSiblings
    if ($left.Count) { throw "$Case : leftover folders $($left -join ', ')" }
  }
  function Reset-Swap([hashtable]$With) {
    $global:mt3kSwap = @{
      Packages = 1; Version = '0.1.4.24'; Location = $swapStage; Removed = 0; Registered = @(); FailRegister = 0
      FailMoves = @{ stage = 0; incoming = 0; retired = 0 }; Moves = @{ stage = 0; incoming = 0; retired = 0 }
      Stops = 0; FailCopy = $false; SkipCopy = $null; FailLeftoverRemoval = $false; LieAbout = $null
    }
    foreach ($key in $With.Keys) { $global:mt3kSwap[$key] = $With[$key] }
  }
  function Get-ItemProperty { param($LiteralPath, $ErrorAction) [pscustomobject]@{ AllowDevelopmentWithoutDevLicense = 1 } }
  function Get-CimInstance { param($ClassName, $Filter, $ErrorAction) $global:mt3kSwap.Stops++; @() }
  function Start-Sleep { param($Milliseconds) }
  function Get-AppxPackage {
    param($Name)
    if ($global:mt3kSwap.Packages -le 0) { return }
    $version = if ($global:mt3kSwap.LieAbout -eq 'version') { '9.9.9.9' } else { $global:mt3kSwap.Version }
    $location = if ($global:mt3kSwap.LieAbout -eq 'location') { Join-Path $swapRoot 'elsewhere' } else { $global:mt3kSwap.Location }
    [pscustomobject]@{ PackageFullName = "MT3K.OrbitGamingHome_$($version)_x64__test"; InstallLocation = $location; PackageFamilyName = 'MT3K.OrbitGamingHome_test'; Version = $version }
  }
  function Remove-AppxPackage { param($Package) $global:mt3kSwap.Removed++; $global:mt3kSwap.Packages = 0 }
  function Add-AppxPackage {
    param($Register)
    if ($global:mt3kSwap.FailRegister -gt 0) { $global:mt3kSwap.FailRegister--; throw 'Simulated deployment error' }
    $text = Get-Content -LiteralPath $Register -Raw
    $global:mt3kSwap.Registered += $text
    $global:mt3kSwap.Packages = 1
    $global:mt3kSwap.Version = [regex]::Match($text, 'Version="(\d+\.\d+\.\d+\.\d+)"').Groups[1].Value
    $global:mt3kSwap.Location = Split-Path -Parent $Register
  }
  function Move-Item {
    param($LiteralPath, $Destination, $ErrorAction)
    $kind = if ($LiteralPath -eq $swapStage) { 'stage' } elseif ($LiteralPath -like '*.incoming') { 'incoming' } elseif ($LiteralPath -like '*.retired-*') { 'retired' } else { $null }
    if ($kind) {
      $global:mt3kSwap.Moves[$kind]++
      if ($global:mt3kSwap.Moves[$kind] -le $global:mt3kSwap.FailMoves[$kind]) { throw 'Simulated sharing violation' }
    }
    Microsoft.PowerShell.Management\Move-Item -LiteralPath $LiteralPath -Destination $Destination -ErrorAction Stop
  }
  function Copy-Item {
    param($Path, $LiteralPath, $Destination, [switch]$Recurse, [switch]$Force)
    $fromInstall = $Path -and $Path.StartsWith($swapSource)
    if ($global:mt3kSwap.FailCopy -and $fromInstall) {
      # Leave a half-copied tree behind, as an interrupted copy would.
      Microsoft.PowerShell.Management\Copy-Item -Path (Join-Path $swapSource 'locales') -Destination $Destination -Recurse -Force
      throw 'Simulated copy failure'
    }
    if ($Path) { Microsoft.PowerShell.Management\Copy-Item -Path $Path -Destination $Destination -Recurse:$Recurse -Force:$Force }
    else { Microsoft.PowerShell.Management\Copy-Item -LiteralPath $LiteralPath -Destination $Destination -Recurse:$Recurse -Force:$Force }
    # A copy that reports success but lost a file.
    if ($global:mt3kSwap.SkipCopy -and $fromInstall) { Microsoft.PowerShell.Management\Remove-Item (Join-Path $Destination $global:mt3kSwap.SkipCopy) -Force }
  }
  function Remove-Item {
    param($LiteralPath, $Path, [switch]$Recurse, [switch]$Force, $ErrorAction)
    $target = if ($LiteralPath) { $LiteralPath } else { $Path }
    if ($global:mt3kSwap -and $global:mt3kSwap.FailLeftoverRemoval -and $target -match '\.(retired|failed)-[0-9a-f]{32}$') { throw 'Simulated sharing violation' }
    if ($LiteralPath) { Microsoft.PowerShell.Management\Remove-Item -LiteralPath $LiteralPath -Recurse:$Recurse -Force:$Force -ErrorAction Stop }
    else { Microsoft.PowerShell.Management\Remove-Item -Path $Path -Recurse:$Recurse -Force:$Force -ErrorAction Stop }
  }
  function Invoke-Register([switch]$OnlyIfRegistered) {
    & $registerScript -Source $swapSource -AssetsRoot $swapAssets -Stage $swapStage -LogPath $swapLog -OnlyIfRegistered:$OnlyIfRegistered *> $null
    $LASTEXITCODE
  }
  function Get-LastLog { (Get-Content $swapLog -Tail 4) -join ' | ' }

  # 1. Upgrade over an installed build.
  New-InstalledStage; Reset-Swap @{}
  if ((Invoke-Register) -ne 0) { throw "Upgrade failed: $(Get-LastLog)" }
  Assert-NewStage 'upgrade'
  if ($global:mt3kSwap.Removed -ne 1 -or $global:mt3kSwap.Registered.Count -ne 1 -or $global:mt3kSwap.Registered[0] -notmatch 'Version="0\.1\.4\.25"') { throw 'Upgrade did not replace the registration once with the new version' }
  Assert-NoSwapLeftovers 'upgrade'

  # 2. The launcher keeps a file open (Xbox Mode restarted it): nothing is deleted, nothing is unregistered.
  New-InstalledStage; Reset-Swap @{ FailMoves = @{ stage = 999; incoming = 0; retired = 0 } }
  if ((Invoke-Register) -ne 1) { throw 'A locked install must fail' }
  Assert-OldStageIntact 'locked install'
  if ($global:mt3kSwap.Removed -ne 0 -or $global:mt3kSwap.Registered.Count -ne 0) { throw 'A locked install must keep the registration' }
  if ($global:mt3kSwap.Moves.stage -ne 10 -or $global:mt3kSwap.Stops -lt 10) { throw 'A locked install must stop the launcher before each of its ten attempts' }
  Assert-NoSwapLeftovers 'locked install'

  # 3. The lock goes away after two attempts.
  New-InstalledStage; Reset-Swap @{ FailMoves = @{ stage = 2; incoming = 0; retired = 0 } }
  if ((Invoke-Register) -ne 0 -or $global:mt3kSwap.Moves.stage -ne 3) { throw "A briefly locked install must succeed on retry: $(Get-LastLog)" }
  Assert-NewStage 'retry'; Assert-NoSwapLeftovers 'retry'

  # 4. The copy breaks halfway, or silently loses a file: the installed build is not involved at all.
  foreach ($broken in @{ FailCopy = $true }, @{ SkipCopy = 'locales/en-US.pak' }, @{ SkipCopy = 'resources/app.asar' }) {
    New-InstalledStage; Reset-Swap $broken
    if ((Invoke-Register) -ne 1) { throw 'A failed or incomplete copy must fail' }
    Assert-OldStageIntact 'failed copy'
    if ($global:mt3kSwap.Removed -ne 0 -or $global:mt3kSwap.Moves.stage -ne 0) { throw 'A failed copy must not reach the swap' }
    Assert-NoSwapLeftovers 'failed copy'
  }

  # 5. An installation without locales or app.asar is refused before anything is prepared.
  foreach ($missing in 'locales', 'resources/app.asar') {
    New-Source; Microsoft.PowerShell.Management\Remove-Item (Join-Path $swapSource $missing) -Recurse -Force
    New-InstalledStage; Reset-Swap @{}
    if ((Invoke-Register) -ne 1 -or (Get-LastLog) -notmatch 'incomplete') { throw "An installation without $missing must be refused" }
    Assert-OldStageIntact "source without $missing"; Assert-NoSwapLeftovers "source without $missing"
    if ($global:mt3kSwap.Removed -ne 0) { throw 'An incomplete installation must keep the registration' }
  }
  New-Source

  # 6. Windows refuses the new registration, or reports another version or folder: the
  #    previous build comes back and is registered again.
  foreach ($refusal in @{ FailRegister = 1 }, @{ LieAbout = 'version' }, @{ LieAbout = 'location' }) {
    New-InstalledStage; Reset-Swap $refusal
    if ((Invoke-Register) -ne 1) { throw 'A refused registration must fail' }
    Assert-OldStageIntact 'refused registration'
    if ($global:mt3kSwap.Registered[-1].Trim() -ne '<old manifest Version="0.1.4.24"/>') { throw 'The previous build was not registered again' }
    if ($global:mt3kSwap.Packages -ne 1 -or $global:mt3kSwap.Version -ne '0.1.4.24') { throw 'The previous registration is not the active one' }
    Assert-NoSwapLeftovers 'refused registration'
  }

  # 7. First install: nothing staged, nothing registered.
  Clear-Stage; Reset-Swap @{ Packages = 0 }
  if ((Invoke-Register) -ne 0 -or $global:mt3kSwap.Removed -ne 0 -or $global:mt3kSwap.Registered.Count -ne 1) { throw "First install failed: $(Get-LastLog)" }
  Assert-NewStage 'first install'; Assert-NoSwapLeftovers 'first install'

  # 8. The swap fails and the previous build cannot be put back either: it stays under its
  #    retired name, and the NEXT run brings it back before doing anything else, even when
  #    that run fails too.
  New-InstalledStage; Reset-Swap @{ FailMoves = @{ stage = 0; incoming = 999; retired = 999 } }
  if ((Invoke-Register) -ne 1) { throw 'A failed promotion must fail' }
  $retiredNow = @(Get-SwapSiblings | Where-Object { $_ -match '\.retired-[0-9a-f]{32}$' })
  if ((Test-Path $swapStage) -or $retiredNow.Count -ne 1 -or !(Test-OldBuild (Join-Path $swapRoot $retiredNow[0]))) { throw 'The previous build was not kept aside' }
  if ($global:mt3kSwap.Removed -ne 0) { throw 'A failed promotion must keep the registration' }
  Reset-Swap @{ FailCopy = $true }
  if ((Invoke-Register) -ne 1) { throw 'The retry was meant to fail while copying' }
  Assert-OldStageIntact 'recovery before a failing retry'
  if ((Get-Content $swapLog -Raw) -notmatch 'Recovered the previous Xbox Mode build') { throw 'The recovery was not logged' }
  Assert-NoSwapLeftovers 'recovery before a failing retry'
  # And a healthy retry after the same accident upgrades normally.
  New-InstalledStage; Reset-Swap @{ FailMoves = @{ stage = 0; incoming = 999; retired = 999 } }
  if ((Invoke-Register) -ne 1) { throw 'A failed promotion must fail' }
  Reset-Swap @{}
  if ((Invoke-Register) -ne 0) { throw "The retry after a failed promotion failed: $(Get-LastLog)" }
  Assert-NewStage 'retry after failed promotion'; Assert-NoSwapLeftovers 'retry after failed promotion'

  # 9. A broken live copy (the state the old script left behind) is replaced by the complete set-aside build.
  Clear-Stage
  New-Item -ItemType Directory (Join-Path $swapStage 'app/locales') -Force | Out-Null
  Set-Content (Join-Path $swapStage 'app/MT3KLauncher.exe') 'half deleted'
  New-OldBuild "$swapStage.retired-$guidA"
  Reset-Swap @{ FailCopy = $true }
  if ((Invoke-Register) -ne 1) { throw 'The run was meant to fail while copying' }
  Assert-OldStageIntact 'broken live copy'

  # 10. Folders of other owners next to the stage, and an incomplete set-aside copy, are not touched or used.
  New-InstalledStage; Reset-Swap @{}
  $foreign = "$swapStage.retired-personal", "$swapStage.failed-0123", "$swapStage.retired-$($guidA)x", "$swapStage-backup"
  foreach ($folder in $foreign) { New-Item -ItemType Directory $folder -Force | Out-Null; Set-Content (Join-Path $folder 'keep.txt') 'mine' }
  if ((Invoke-Register) -ne 0) { throw "Foreign folders blocked the install: $(Get-LastLog)" }
  foreach ($folder in $foreign) { if ((Get-Content (Join-Path $folder 'keep.txt') -Raw).Trim() -ne 'mine') { throw "A foreign folder was touched: $folder" } }
  Assert-NewStage 'foreign folders'
  foreach ($folder in $foreign) { Microsoft.PowerShell.Management\Remove-Item $folder -Recurse -Force }
  Clear-Stage
  New-Item -ItemType Directory "$swapStage.retired-$guidB/app" -Force | Out-Null
  Set-Content "$swapStage.retired-$guidB/app/MT3KLauncher.exe" 'half deleted'
  Reset-Swap @{ Packages = 0 }
  if ((Invoke-Register) -ne 0) { throw "An incomplete set-aside copy blocked the install: $(Get-LastLog)" }
  Assert-NewStage 'incomplete set-aside copy'; Assert-NoSwapLeftovers 'incomplete set-aside copy'

  # 11. Leftovers of an interrupted run are cleared once a complete build is in place; a
  #     leftover that cannot be removed yet is only a note in the log (StrictMode is on).
  New-InstalledStage; Reset-Swap @{}
  New-Item -ItemType Directory "$swapStage.incoming/app" -Force | Out-Null
  Set-Content "$swapStage.incoming/app/stale.txt" 'stale'
  New-OldBuild "$swapStage.retired-$guidA"; New-OldBuild "$swapStage.failed-$guidB"
  if ((Invoke-Register) -ne 0) { throw "Leftovers blocked the install: $(Get-LastLog)" }
  if (Test-Path (Join-Path $swapStage 'app/stale.txt')) { throw 'A stale partial copy leaked into the new build' }
  Assert-NewStage 'leftovers'; Assert-NoSwapLeftovers 'leftovers'
  New-InstalledStage; Reset-Swap @{ FailLeftoverRemoval = $true }
  New-OldBuild "$swapStage.retired-$guidA"
  if ((Invoke-Register) -ne 0) { throw "A locked leftover must not fail the install: $(Get-LastLog)" }
  if ((Get-Content $swapLog -Raw) -notmatch "Leftover ORBIT-MT3K-XboxMode\.retired-$guidA could not be removed yet") { throw 'The locked leftover was not reported by name' }
  Assert-NewStage 'locked leftover'

  # 12. A registration lost by a failed run is repaired by the next silent install; a device
  #     that never registered keeps being asked instead.
  New-InstalledStage; Reset-Swap @{ Packages = 0 }
  if ((Invoke-Register -OnlyIfRegistered) -ne 0 -or $global:mt3kSwap.Registered.Count -ne 1) { throw "A lost registration was not repaired: $(Get-LastLog)" }
  Assert-NewStage 'lost registration'
  Clear-Stage; Reset-Swap @{ Packages = 0 }
  if ((Invoke-Register -OnlyIfRegistered) -ne 3 -or (Test-Path $swapStage)) { throw 'A device without a registration must not be registered silently' }
} finally {
  Remove-Item Function:Get-ItemProperty, Function:Get-CimInstance, Function:Start-Sleep, Function:Get-AppxPackage, Function:Remove-AppxPackage, Function:Add-AppxPackage, Function:Move-Item, Function:Copy-Item -ErrorAction SilentlyContinue
  Microsoft.PowerShell.Management\Remove-Item Function:Remove-Item -ErrorAction SilentlyContinue
  Remove-Variable mt3kSwap -Scope Global -ErrorAction SilentlyContinue
  if (Test-Path $swapRoot) { Microsoft.PowerShell.Management\Remove-Item $swapRoot -Recurse -Force }
}
Write-Host 'PASS: installer registration prepares the new copy aside and checks it file by file, swaps with retries, keeps or restores the installed build on lock, copy and deployment failures, recovers a set-aside build first and leaves foreign folders alone'
exit 0
