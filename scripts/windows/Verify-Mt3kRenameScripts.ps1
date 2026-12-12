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
  function Move-Item { throw 'The rollback must rename folders, never move them piece by piece' }
  function Rename-Item {
    param($LiteralPath, $NewName, $ErrorAction)
    if ($LiteralPath -eq $AppDir) {
      $script:moveAttempts++
      if ($script:moveAttempts -le 2) { throw 'Simulated sharing violation' }
    }
    Microsoft.PowerShell.Management\Rename-Item -LiteralPath $LiteralPath -NewName $NewName -ErrorAction Stop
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
  function Rename-Item { param($LiteralPath, $NewName, $ErrorAction) throw 'Still locked' }
  $failed = $false
  try { Restore-PreviousApp } catch { $failed = $true }
  if (!$failed -or !(Test-Path (Join-Path $AppDir 'new.txt')) -or !(Test-Path (Join-Path $previous 'old.txt'))) { throw 'Exhausted rollback damaged a build' }
  if ($script -notmatch 'try \{ Restore-PreviousApp \}' -or $script -notmatch 'rollback failed; retained app.previous') { throw 'Rollback errors are not caught/logged by updater' }
  if ($script -notmatch '\$originalManifest = Get-Content[^\r\n]+-Encoding UTF8') { throw 'Manifest snapshot encoding missing' }
  # A folder with a file in use is moved piece by piece by Move-Item; the updater must only rename.
  $updaterCode = @($script -split '\r?\n' | Where-Object { $_ -notmatch '^\s*#' }) -join ' '
  if ($updaterCode -cmatch '(?<![A-Za-z])Move-Item') { throw 'The updater moves a build with Move-Item' }
  if ($script -notmatch '\[System\.IO\.Directory\]::Move\(\$newRoot, \$AppDir\)') { throw 'The updater does not promote the new build with a single rename' }
} finally {
  Remove-Item Function:Move-Item, Function:Rename-Item, Function:Start-Sleep, Function:Get-AppxPackage, Function:Add-AppxPackage, Function:Write-UpdateLog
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
  $swapApp = Join-Path $swapStage 'app'
  $swapLog = Join-Path $swapRoot 'register.log'
  $oldManifest = '<old manifest Version="0.1.4.24"/>'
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
  function New-OldApp([string]$At) {
    New-Item -ItemType Directory (Join-Path $At 'locales'), (Join-Path $At 'resources') -Force | Out-Null
    Set-Content (Join-Path $At 'MT3KLauncher.exe') 'old build'
    Set-Content (Join-Path $At 'locales/es.pak') 'old locale'
    Set-Content (Join-Path $At 'resources/app.asar') 'old asar'
  }
  function Clear-Stage { if (Test-Path $swapStage) { Microsoft.PowerShell.Management\Remove-Item $swapStage -Recurse -Force } }
  function New-InstalledStage {
    Clear-Stage
    New-OldApp $swapApp
    New-Item -ItemType Directory (Join-Path $swapStage 'Public') -Force | Out-Null
    Set-Content (Join-Path $swapStage 'AppxManifest.xml') $oldManifest
    Set-Content (Join-Path $swapStage 'Public/registration.json') '{}'
  }
  function Test-OldApp([string]$At) {
    (Test-Path (Join-Path $At 'MT3KLauncher.exe')) -and
    ((Get-Content (Join-Path $At 'MT3KLauncher.exe') -Raw).Trim() -eq 'old build') -and
    ((Get-Content (Join-Path $At 'locales/es.pak') -Raw).Trim() -eq 'old locale') -and
    ((Get-Content (Join-Path $At 'resources/app.asar') -Raw).Trim() -eq 'old asar')
  }
  function Assert-OldStageIntact([string]$Case) {
    if (!(Test-OldApp $swapApp)) { throw "$Case : the installed build changed" }
    if ((Get-Content (Join-Path $swapStage 'AppxManifest.xml') -Raw).Trim() -ne $oldManifest) { throw "$Case : the installed manifest changed" }
  }
  function Assert-NewStage([string]$Case) {
    if ((Get-Content (Join-Path $swapApp 'MT3KLauncher.exe') -Raw).Trim() -ne 'new build') { throw "$Case : the new build is not staged" }
    if ((Get-Content (Join-Path $swapApp 'locales/es.pak') -Raw).Trim() -ne 'new locale') { throw "$Case : the new locales are not staged" }
    if (!(Test-Path (Join-Path $swapStage 'Public/registration.json')) -or !(Test-Path (Join-Path $swapStage 'CustomCapability.SCCD')) -or !(Test-Path (Join-Path $swapStage 'assets/StoreLogo.png'))) { throw "$Case : registration files are missing" }
    if ((Get-Content (Join-Path $swapStage 'AppxManifest.xml') -Raw) -notmatch 'Version="0\.1\.4\.25"') { throw "$Case : the manifest is not the new one" }
  }
  function Get-AppSiblings { @(Get-ChildItem $swapStage -Directory | Where-Object { $_.Name -like 'app.*' } | ForEach-Object { $_.Name } | Sort-Object) }
  function Assert-NoSwapLeftovers([string]$Case) {
    $left = Get-AppSiblings
    if ($left.Count) { throw "$Case : leftover folders $($left -join ', ')" }
    if (@(Get-ChildItem $swapRoot -Directory | Where-Object { $_.Name -like 'ORBIT-MT3K-XboxMode?*' }).Count) { throw "$Case : folders appeared next to the stage" }
  }
  function Reset-Swap([hashtable]$With) {
    $global:mt3kSwap = @{
      Packages = 1; Version = '0.1.4.24'; Location = $swapStage; Removed = 0; Registered = @(); FailRegister = 0
      FailRenames = @{ app = 0; incoming = 0; retired = 0 }; Renames = @{ app = 0; incoming = 0; retired = 0 }
      Stops = 0; FailCopy = $false; SkipCopy = $null; FailLeftoverRemoval = $false; LieAbout = $null; FailRemove = 0
      FailStageRemoval = $false; FailJournalRemoval = $false
    }
    foreach ($key in $With.Keys) { $global:mt3kSwap[$key] = $With[$key] }
  }
  function Get-ItemProperty { param($LiteralPath, $ErrorAction) [pscustomobject]@{ AllowDevelopmentWithoutDevLicense = 1 } }
  function Get-CimInstance { param($ClassName, $Filter, $ErrorAction) $global:mt3kSwap.Stops++; @() }
  function Start-Sleep { param($Milliseconds) }
  function Get-AppxPackage {
    param($Name)
    if ($global:mt3kSwap.Packages -le 0) { return }
    # Windows only misreports the registration this run made, not the one it found.
    $lie = if ($global:mt3kSwap.Registered.Count -eq 1) { $global:mt3kSwap.LieAbout } else { $null }
    $version = if ($lie -eq 'version') { '9.9.9.9' } else { $global:mt3kSwap.Version }
    $location = if ($lie -eq 'location') { Join-Path $swapRoot 'elsewhere' } else { $global:mt3kSwap.Location }
    [pscustomobject]@{ PackageFullName = "MT3K.OrbitGamingHome_$($version)_x64__test"; InstallLocation = $location; PackageFamilyName = 'MT3K.OrbitGamingHome_test'; Version = $version }
  }
  function Remove-AppxPackage {
    param($Package)
    if ($global:mt3kSwap.FailRemove -gt 0) { $global:mt3kSwap.FailRemove--; throw 'Simulated removal error' }
    $global:mt3kSwap.Removed++; $global:mt3kSwap.Packages = 0
  }
  function Set-Journal([string]$Retired, [bool]$WasRegistered, [string]$Target = '0.1.4.25') {
    [ordered]@{ schemaVersion = 1; package = 'MT3K.OrbitGamingHome'; retired = $Retired; manifest = $oldManifest; wasRegistered = $WasRegistered; target = $Target } |
      ConvertTo-Json | Set-Content (Join-Path $swapStage 'registration-pending.json')
  }
  function Assert-NoJournal([string]$Case) { if (Test-Path (Join-Path $swapStage 'registration-pending.json')) { throw "$Case : the journal of the operation was left behind" } }
  function Add-AppxPackage {
    param($Register)
    if ($global:mt3kSwap.FailRegister -gt 0) { $global:mt3kSwap.FailRegister--; throw 'Simulated deployment error' }
    $text = Get-Content -LiteralPath $Register -Raw
    $global:mt3kSwap.Registered += $text
    $global:mt3kSwap.Packages = 1
    $global:mt3kSwap.Version = [regex]::Match($text, 'Version="(\d+\.\d+\.\d+\.\d+)"').Groups[1].Value
    $global:mt3kSwap.Location = Split-Path -Parent $Register
  }
  # The script must never move a build with Move-Item: on Windows it moves what it can and stops halfway.
  function Move-Item { throw 'Move-Item must not be used by the registration' }
  function Rename-Item {
    param($LiteralPath, $NewName, $ErrorAction)
    $leaf = Split-Path -Leaf $LiteralPath
    $kind = if ($leaf -eq 'app') { 'app' } elseif ($leaf -eq 'app.incoming') { 'incoming' } elseif ($leaf -like 'app.retired-*') { 'retired' } else { $null }
    if ($kind) {
      $global:mt3kSwap.Renames[$kind]++
      if ($global:mt3kSwap.Renames[$kind] -le $global:mt3kSwap.FailRenames[$kind]) { throw 'Simulated sharing violation' }
    }
    Microsoft.PowerShell.Management\Rename-Item -LiteralPath $LiteralPath -NewName $NewName -ErrorAction Stop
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
    if ($global:mt3kSwap -and $global:mt3kSwap.FailLeftoverRemoval -and $target -match 'app\.(retired|failed)-[0-9a-f]{32}$') { throw 'Simulated sharing violation' }
    if ($global:mt3kSwap -and $global:mt3kSwap.FailStageRemoval -and $target -eq $swapStage) { throw 'Simulated sharing violation' }
    if ($global:mt3kSwap -and $global:mt3kSwap.FailJournalRemoval -and $target -like '*registration-pending.json') { throw 'Simulated sharing violation' }
    if ($LiteralPath) { Microsoft.PowerShell.Management\Remove-Item -LiteralPath $LiteralPath -Recurse:$Recurse -Force:$Force -ErrorAction Stop }
    else { Microsoft.PowerShell.Management\Remove-Item -Path $Path -Recurse:$Recurse -Force:$Force -ErrorAction Stop }
  }
  function Invoke-Register([switch]$OnlyIfRegistered, [switch]$Remove, [int]$LockWaitSeconds = 30) {
    & $registerScript -Source $swapSource -AssetsRoot $swapAssets -Stage $swapStage -LogPath $swapLog -OnlyIfRegistered:$OnlyIfRegistered -Remove:$Remove -LockWaitSeconds $LockWaitSeconds *> $null
    $LASTEXITCODE
  }
  function Get-LastLog { (Get-Content $swapLog -Tail 4) -join ' | ' }

  # 1. Upgrade over an installed build.
  New-InstalledStage; Reset-Swap @{}
  if ((Invoke-Register) -ne 0) { throw "Upgrade failed: $(Get-LastLog)" }
  Assert-NewStage 'upgrade'; Assert-NoJournal 'upgrade'
  if ($global:mt3kSwap.Removed -ne 1 -or $global:mt3kSwap.Registered.Count -ne 1 -or $global:mt3kSwap.Registered[0] -notmatch 'Version="0\.1\.4\.25"') { throw 'Upgrade did not replace the registration once with the new version' }
  Assert-NoSwapLeftovers 'upgrade'

  # 2. The launcher keeps a file open (Xbox Mode restarted it): nothing is deleted, nothing is unregistered.
  New-InstalledStage; Reset-Swap @{ FailRenames = @{ app = 999; incoming = 0; retired = 0 } }
  if ((Invoke-Register) -ne 1) { throw 'A locked install must fail' }
  Assert-OldStageIntact 'locked install'
  if ($global:mt3kSwap.Removed -ne 0 -or $global:mt3kSwap.Registered.Count -ne 0) { throw 'A locked install must keep the registration' }
  if ($global:mt3kSwap.Renames.app -ne 10 -or $global:mt3kSwap.Stops -lt 10) { throw 'A locked install must stop the launcher before each of its ten attempts' }
  Assert-NoSwapLeftovers 'locked install'; Assert-NoJournal 'locked install'

  # 3. The lock goes away after two attempts.
  New-InstalledStage; Reset-Swap @{ FailRenames = @{ app = 2; incoming = 0; retired = 0 } }
  if ((Invoke-Register) -ne 0 -or $global:mt3kSwap.Renames.app -ne 3) { throw "A briefly locked install must succeed on retry: $(Get-LastLog)" }
  Assert-NewStage 'retry'; Assert-NoSwapLeftovers 'retry'

  # 4. The copy breaks halfway, or silently loses a file: the installed build is not involved at all.
  foreach ($broken in @{ FailCopy = $true }, @{ SkipCopy = 'locales/en-US.pak' }, @{ SkipCopy = 'resources/app.asar' }) {
    New-InstalledStage; Reset-Swap $broken
    if ((Invoke-Register) -ne 1) { throw 'A failed or incomplete copy must fail' }
    Assert-OldStageIntact 'failed copy'
    if ($global:mt3kSwap.Removed -ne 0 -or $global:mt3kSwap.Renames.app -ne 0) { throw 'A failed copy must not reach the swap' }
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
  #    previous build and its manifest come back and are registered again.
  foreach ($refusal in @{ FailRegister = 1 }, @{ LieAbout = 'version' }, @{ LieAbout = 'location' }) {
    New-InstalledStage; Reset-Swap $refusal
    if ((Invoke-Register) -ne 1) { throw 'A refused registration must fail' }
    Assert-OldStageIntact 'refused registration'
    if ((Get-Content (Join-Path $swapStage 'Public/registration.json') -Raw).Trim() -ne '{}') { throw 'The previous registration record was not put back' }
    if ($global:mt3kSwap.Registered[-1].Trim() -ne $oldManifest) { throw 'The previous build was not registered again' }
    if ($global:mt3kSwap.Packages -ne 1 -or $global:mt3kSwap.Version -ne '0.1.4.24') { throw 'The previous registration is not the active one' }
    Assert-NoSwapLeftovers 'refused registration'; Assert-NoJournal 'refused registration'
  }

  # 6b. Windows will not even remove the previous registration: it is still the active one,
  #     so the files go back under it and nothing is registered or removed again.
  New-InstalledStage; Reset-Swap @{ FailRemove = 99 }
  if ((Invoke-Register) -ne 1) { throw 'A refused removal must fail' }
  Assert-OldStageIntact 'refused removal'
  if ($global:mt3kSwap.Packages -ne 1 -or $global:mt3kSwap.Version -ne '0.1.4.24' -or $global:mt3kSwap.Registered.Count -ne 0 -or $global:mt3kSwap.Removed -ne 0) { throw 'A refused removal must leave the previous registration alone' }
  Assert-NoSwapLeftovers 'refused removal'; Assert-NoJournal 'refused removal'

  # 6c. Neither the new nor the previous build can be registered: the files are back, the
  #     journal remembers that a registration is owed, and the next silent install pays it.
  New-InstalledStage; Reset-Swap @{ FailRegister = 2 }
  if ((Invoke-Register) -ne 1) { throw 'A double refusal must fail' }
  Assert-OldStageIntact 'double refusal'
  if ($global:mt3kSwap.Packages -ne 0) { throw 'The double refusal was meant to leave no registration' }
  $owed = Get-Content (Join-Path $swapStage 'registration-pending.json') -Raw | ConvertFrom-Json
  if ($owed.wasRegistered -ne $true -or "$($owed.retired)") { throw "The owed registration was not noted: $(Get-Content (Join-Path $swapStage 'registration-pending.json') -Raw) :: $(Get-LastLog)" }
  Reset-Swap @{ Packages = 0 }
  if ((Invoke-Register -OnlyIfRegistered) -ne 0 -or $global:mt3kSwap.Packages -ne 1 -or $global:mt3kSwap.Version -ne '0.1.4.25') { throw "The owed registration was not repaired: $(Get-LastLog)" }
  Assert-NewStage 'repair'; Assert-NoSwapLeftovers 'repair'; Assert-NoJournal 'repair'

  # 6d. The previous registration lived in another folder: it goes back there, not to the stage.
  New-InstalledStage
  $external = Join-Path $swapRoot 'external'
  New-Item -ItemType Directory $external -Force | Out-Null
  Set-Content (Join-Path $external 'AppxManifest.xml') '<external manifest Version="0.1.4.20"/>'
  Reset-Swap @{ FailRegister = 1; Location = $external; Version = '0.1.4.20' }
  if ((Invoke-Register) -ne 1) { throw 'A refused registration must fail' }
  Assert-OldStageIntact 'external registration'
  if ($global:mt3kSwap.Registered[-1].Trim() -ne '<external manifest Version="0.1.4.20"/>' -or $global:mt3kSwap.Location -ne $external) { throw 'The registration did not go back to its own folder' }
  Assert-NoSwapLeftovers 'external registration'

  # 7. First install: nothing staged, nothing registered.
  Clear-Stage; Reset-Swap @{ Packages = 0 }
  if ((Invoke-Register) -ne 0 -or $global:mt3kSwap.Removed -ne 0 -or $global:mt3kSwap.Registered.Count -ne 1) { throw "First install failed: $(Get-LastLog)" }
  Assert-NewStage 'first install'; Assert-NoSwapLeftovers 'first install'

  # 8. The swap fails and the previous build cannot be put back either: it stays under its
  #    retired name, and the NEXT run brings it back before doing anything else, even when
  #    that run fails too.
  New-InstalledStage; Reset-Swap @{ FailRenames = @{ app = 0; incoming = 999; retired = 999 } }
  if ((Invoke-Register) -ne 1) { throw 'A failed promotion must fail' }
  $retiredNow = @(Get-AppSiblings | Where-Object { $_ -match '^app\.retired-[0-9a-f]{32}$' })
  if ((Test-Path $swapApp) -or $retiredNow.Count -ne 1 -or !(Test-OldApp (Join-Path $swapStage $retiredNow[0]))) { throw 'The previous build was not kept aside' }
  if ($global:mt3kSwap.Removed -ne 0) { throw 'A failed promotion must keep the registration' }
  Reset-Swap @{ FailCopy = $true }
  if ((Invoke-Register) -ne 1) { throw 'The retry was meant to fail while copying' }
  Assert-OldStageIntact 'recovery before a failing retry'
  if ((Get-Content $swapLog -Raw) -notmatch 'Recovered the previous Xbox Mode build') { throw 'The recovery was not logged' }
  Assert-NoSwapLeftovers 'recovery before a failing retry'
  # And a healthy retry after the same accident upgrades normally.
  New-InstalledStage; Reset-Swap @{ FailRenames = @{ app = 0; incoming = 999; retired = 999 } }
  if ((Invoke-Register) -ne 1) { throw 'A failed promotion must fail' }
  Reset-Swap @{}
  if ((Invoke-Register) -ne 0) { throw "The retry after a failed promotion failed: $(Get-LastLog)" }
  Assert-NewStage 'retry after failed promotion'; Assert-NoSwapLeftovers 'retry after failed promotion'

  # 9. Recovery follows the journal, never the looks or the date of a folder. A broken live
  #    copy is replaced by the build the journal names, together with its manifest...
  New-InstalledStage
  Microsoft.PowerShell.Management\Remove-Item (Join-Path $swapApp 'locales') -Recurse -Force
  Set-Content (Join-Path $swapApp 'MT3KLauncher.exe') 'half deleted'
  Set-Content (Join-Path $swapStage 'AppxManifest.xml') '<new manifest that was never registered/>'
  New-OldApp (Join-Path $swapStage "app.retired-$guidA")
  New-OldApp (Join-Path $swapStage "app.retired-$guidB")
  Set-Content (Join-Path $swapStage "app.retired-$guidB/MT3KLauncher.exe") 'unrelated newer build'
  (Get-Item (Join-Path $swapStage "app.retired-$guidA")).LastWriteTimeUtc = (Get-Date).ToUniversalTime().AddDays(-3)
  Set-Journal "app.retired-$guidA" $true
  Reset-Swap @{ FailCopy = $true }
  if ((Invoke-Register) -ne 1) { throw 'The run was meant to fail while copying' }
  Assert-OldStageIntact 'journaled recovery'; Assert-NoJournal 'journaled recovery'
  # ...and without a journal nothing is recovered and nothing is deleted: there is no way to know which copy is right.
  New-InstalledStage
  Microsoft.PowerShell.Management\Remove-Item (Join-Path $swapApp 'locales') -Recurse -Force
  New-OldApp (Join-Path $swapStage "app.retired-$guidA"); New-OldApp (Join-Path $swapStage "app.retired-$guidB")
  Reset-Swap @{ FailCopy = $true }
  if ((Invoke-Register) -ne 1) { throw 'The run was meant to fail while copying' }
  if (Test-Path (Join-Path $swapApp 'locales')) { throw 'A build was recovered without a journal' }
  if (!(Test-OldApp (Join-Path $swapStage "app.retired-$guidA")) -or !(Test-OldApp (Join-Path $swapStage "app.retired-$guidB"))) { throw 'A set-aside build was deleted while the live copy is broken' }
  # A journal that is not this script's (wrong package, a path instead of a folder name) is ignored.
  $journalHead = '{"schemaVersion":1,"package":"MT3K.OrbitGamingHome","manifest":"","target":"0.1.4.25",'
  foreach ($bogus in ('{"schemaVersion":1,"package":"Other.App","manifest":"","target":"0.1.4.25","retired":"app.retired-' + $guidA + '","wasRegistered":true}'),
    ($journalHead + '"retired":"..\\..\\elsewhere","wasRegistered":true}'),
    ($journalHead + '"retired":"","wasRegistered":"true"}'),
    ($journalHead + '"retired":"","wasRegistered":1}'),
    ($journalHead + '"retired":7,"wasRegistered":true}'),
    '{"package":"MT3K.OrbitGamingHome","manifest":"","target":"0.1.4.25","retired":"","wasRegistered":true}',
    '{"schemaVersion":2,"package":"MT3K.OrbitGamingHome","manifest":"","target":"0.1.4.25","retired":"","wasRegistered":true}',
    '[{"schemaVersion":1}]', 'not json', '{', '{}') {
    New-InstalledStage
    Set-Content (Join-Path $swapStage 'registration-pending.json') $bogus
    Reset-Swap @{ Packages = 0 }
    if ((Invoke-Register -OnlyIfRegistered) -ne 3) { throw "A bogus journal was trusted: $bogus" }
    Assert-OldStageIntact 'bogus journal'
  }

  # 9b. The install had gone through and only closing the journal failed. The next run must
  #     not undo it: the live build is the registered one, and it stays.
  New-InstalledStage; Reset-Swap @{ FailJournalRemoval = $true }
  if ((Invoke-Register) -ne 1) { throw 'A journal that cannot be closed must be reported' }
  Assert-NewStage 'confirmed with an open journal'
  if ($global:mt3kSwap.Version -ne '0.1.4.25' -or !(Test-Path (Join-Path $swapStage 'registration-pending.json'))) { throw 'The scenario did not leave a confirmed install with its journal' }
  $carry = @{ Version = '0.1.4.25'; FailCopy = $true }
  Reset-Swap $carry
  if ((Invoke-Register) -ne 1) { throw 'The run was meant to fail while copying' }
  Assert-NewStage 'retry after a confirmed install'; Assert-NoJournal 'retry after a confirmed install'
  if ($global:mt3kSwap.Version -ne '0.1.4.25' -or $global:mt3kSwap.Removed -ne 0) { throw 'A confirmed install was undone by the retry' }
  Assert-NoSwapLeftovers 'retry after a confirmed install'

  # 9c. The previous folder had been put back but not yet its manifest when the run stopped.
  New-InstalledStage
  Set-Content (Join-Path $swapStage 'AppxManifest.xml') '<new manifest Version="0.1.4.25"/>'
  Set-Journal "app.retired-$guidA" $true
  Reset-Swap @{ FailCopy = $true }
  if ((Invoke-Register) -ne 1) { throw 'The run was meant to fail while copying' }
  Assert-OldStageIntact 'manifest left to restore'; Assert-NoJournal 'manifest left to restore'

  # 9d. A removal that Windows completes but whose folder cannot be deleted still withdraws
  #     the permission to register again.
  New-InstalledStage; Set-Journal '' $true; Reset-Swap @{ FailStageRemoval = $true }
  if ((Invoke-Register -Remove) -ne 1 -or $global:mt3kSwap.Packages -ne 0) { throw 'The removal was meant to unregister and then fail deleting the folder' }
  Assert-NoJournal 'partial removal'
  Reset-Swap @{ Packages = 0 }
  if ((Invoke-Register -OnlyIfRegistered) -ne 3) { throw 'A registration removed on purpose came back after a partial removal' }
  # And when the journal itself cannot be removed, the registration is not removed either.
  New-InstalledStage; Set-Journal '' $true; Reset-Swap @{ FailJournalRemoval = $true }
  if ((Invoke-Register -Remove) -ne 1 -or $global:mt3kSwap.Packages -ne 1 -or $global:mt3kSwap.Removed -ne 0) { throw 'The registration was removed although its journal could not be withdrawn' }

  # 10. Folders of other owners inside the stage, and an incomplete set-aside copy, are not touched or used.
  New-InstalledStage; Reset-Swap @{}
  $foreign = 'app.retired-personal', 'app.failed-0123', "app.retired-$($guidA)x", 'app.previous', 'app-backup' | ForEach-Object { Join-Path $swapStage $_ }
  foreach ($folder in $foreign) { New-Item -ItemType Directory $folder -Force | Out-Null; Set-Content (Join-Path $folder 'keep.txt') 'mine' }
  if ((Invoke-Register) -ne 0) { throw "Foreign folders blocked the install: $(Get-LastLog)" }
  foreach ($folder in $foreign) { if ((Get-Content (Join-Path $folder 'keep.txt') -Raw).Trim() -ne 'mine') { throw "A foreign folder was touched: $folder" } }
  Assert-NewStage 'foreign folders'
  Clear-Stage
  New-Item -ItemType Directory (Join-Path $swapStage "app.retired-$guidB") -Force | Out-Null
  Set-Content (Join-Path $swapStage "app.retired-$guidB/MT3KLauncher.exe") 'half deleted'
  Reset-Swap @{ Packages = 0 }
  if ((Invoke-Register) -ne 0) { throw "An incomplete set-aside copy blocked the install: $(Get-LastLog)" }
  Assert-NewStage 'incomplete set-aside copy'; Assert-NoSwapLeftovers 'incomplete set-aside copy'

  # 11. Leftovers of an interrupted run are cleared once a complete build is in place; a
  #     leftover that cannot be removed yet is only a note in the log (StrictMode is on).
  New-InstalledStage; Reset-Swap @{}
  New-Item -ItemType Directory (Join-Path $swapStage 'app.incoming') -Force | Out-Null
  Set-Content (Join-Path $swapStage 'app.incoming/stale.txt') 'stale'
  New-OldApp (Join-Path $swapStage "app.retired-$guidA"); New-OldApp (Join-Path $swapStage "app.failed-$guidB")
  if ((Invoke-Register) -ne 0) { throw "Leftovers blocked the install: $(Get-LastLog)" }
  if (Test-Path (Join-Path $swapApp 'stale.txt')) { throw 'A stale partial copy leaked into the new build' }
  Assert-NewStage 'leftovers'; Assert-NoSwapLeftovers 'leftovers'
  New-InstalledStage; Reset-Swap @{ FailLeftoverRemoval = $true }
  New-OldApp (Join-Path $swapStage "app.retired-$guidA")
  if ((Invoke-Register) -ne 0) { throw "A locked leftover must not fail the install: $(Get-LastLog)" }
  if ((Get-Content $swapLog -Raw) -notmatch "Leftover app\.retired-$guidA could not be removed yet") { throw 'The locked leftover was not reported by name' }
  Assert-NewStage 'locked leftover'

  # 12. Only a journal says that this device lost its registration. A staged copy alone,
  #     or a registration removed on purpose, is never registered silently.
  New-InstalledStage; Set-Journal '' $true; Reset-Swap @{ Packages = 0 }
  if ((Invoke-Register -OnlyIfRegistered) -ne 0 -or $global:mt3kSwap.Registered.Count -ne 1) { throw "A lost registration was not repaired: $(Get-LastLog)" }
  Assert-NewStage 'lost registration'; Assert-NoJournal 'lost registration'
  New-InstalledStage; Reset-Swap @{ Packages = 0 }
  if ((Invoke-Register -OnlyIfRegistered) -ne 3) { throw 'A staged copy without a journal must not be registered silently' }
  Assert-OldStageIntact 'staged copy without journal'
  New-InstalledStage; Set-Journal '' $false; Reset-Swap @{ Packages = 0 }
  if ((Invoke-Register -OnlyIfRegistered) -ne 3) { throw 'A journal of a device that was not registered must not register it' }
  New-InstalledStage; Set-Journal "app.retired-$guidA" $true; New-OldApp (Join-Path $swapStage "app.retired-$guidA"); Reset-Swap @{}
  if ((Invoke-Register -Remove) -ne 0 -or (Test-Path $swapStage) -or $global:mt3kSwap.Packages -ne 0) { throw 'Removal did not clear the stage and the registration' }
  if ((Invoke-Register -OnlyIfRegistered) -ne 3 -or (Test-Path $swapStage)) { throw 'A registration removed on purpose came back' }
  Clear-Stage; Reset-Swap @{ Packages = 0 }
  if ((Invoke-Register -OnlyIfRegistered) -ne 3 -or (Test-Path $swapStage)) { throw 'A device without a registration must not be registered silently' }

  # 13. While another run holds the lock, no mode touches anything: not an install, not a removal.
  $lockFlag = Join-Path $swapRoot 'lock.flag'
  $holder = '$m = New-Object System.Threading.Mutex($false, ''MT3KLauncherXboxModeRegistration''); [void]$m.WaitOne(); Set-Content -LiteralPath ''' + $lockFlag + ''' -Value held; Start-Sleep -Seconds 25'
  $encodedHolder = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($holder))
  $holderProcess = Microsoft.PowerShell.Management\Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList '-NoProfile', '-EncodedCommand', $encodedHolder -PassThru
  try {
    $waited = 0
    while (!(Test-Path $lockFlag) -and $waited -lt 200) { Microsoft.PowerShell.Utility\Start-Sleep -Milliseconds 100; $waited++ }
    if (!(Test-Path $lockFlag)) { throw 'The lock holder did not start' }
    New-InstalledStage; Reset-Swap @{}
    if ((Invoke-Register -LockWaitSeconds 1) -ne 1 -or (Get-LastLog) -notmatch 'still running') { throw 'An install ran while another run held the lock' }
    Assert-OldStageIntact 'concurrent install'
    if ((Invoke-Register -Remove -LockWaitSeconds 1) -ne 1) { throw 'A removal ran while another run held the lock' }
    Assert-OldStageIntact 'concurrent removal'
    if ($global:mt3kSwap.Removed -ne 0 -or $global:mt3kSwap.Registered.Count -ne 0) { throw 'The registration changed while another run held the lock' }
  } finally {
    if (!$holderProcess.HasExited) { $holderProcess.Kill() }
  }
} finally {
  Microsoft.PowerShell.Management\Remove-Item Function:Get-ItemProperty, Function:Get-CimInstance, Function:Start-Sleep, Function:Get-AppxPackage, Function:Remove-AppxPackage, Function:Add-AppxPackage, Function:Move-Item, Function:Rename-Item, Function:Copy-Item, Function:Remove-Item -ErrorAction SilentlyContinue
  Remove-Variable mt3kSwap -Scope Global -ErrorAction SilentlyContinue
  if (Test-Path $swapRoot) { Microsoft.PowerShell.Management\Remove-Item $swapRoot -Recurse -Force }
}
Write-Host 'PASS: installer registration copies the new build aside and checks it file by file, swaps the app folder by rename with retries, keeps or restores the installed build on lock, copy and deployment failures, recovers a set-aside build first and leaves foreign folders alone'
exit 0
