import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  launchNsisInstaller,
  nsisInstallerArguments,
  quoteWindowsProcessArgument
} from '../src/main/nsisInstallerLaunch.ts'
import {
  PENDING_INSTALL_EXIT_GRACE_MS,
  PENDING_INSTALL_LAUNCH_GRACE_MS,
  PENDING_INSTALL_MAX_RUNTIME_MS,
  isPendingInstallConfirmation,
  isPendingInstallJournal,
  shouldWaitForPendingInstall,
  type PendingInstallConfirmation,
  type PendingInstallJournal
} from '../src/main/appUpdateInstallJournal.ts'
import {
  appUpdateDownloadRetryDelay,
  canRetryAppUpdateDownload,
  compareAppVersions,
  isAllowedAppUpdateDownloadUrl,
  isValidAppUpdateContentRange,
  parseGitHubAppUpdateRelease,
  selectLatestBetaRelease
} from '../src/shared/appUpdatePolicy.ts'

const root = resolve(import.meta.dirname, '..')
const digest = `sha256:${'a'.repeat(64)}`

function release(version: string, prerelease = false): Record<string, unknown> {
  const betaPrefix = prerelease ? 'ORBIT-Beta' : 'ORBIT'
  return {
    tag_name: `v${version}`,
    name: `ORBIT ${version}`,
    body: 'Security and controller polish.',
    html_url: `https://github.com/MondoBoricua/mt3k-launcher/releases/tag/v${version}`,
    published_at: '2026-08-27T10:00:00Z',
    draft: false,
    prerelease,
    assets: [
      {
        id: 42,
        name: `${betaPrefix}-XboxMode-Setup-${version}-x64.exe`,
        size: 10_000_000,
        digest,
        state: 'uploaded',
        browser_download_url: `https://github.com/MondoBoricua/mt3k-launcher/releases/download/v${version}/${betaPrefix}-XboxMode-Setup-${version}-x64.exe`
      }
    ]
  }
}

assert.equal(compareAppVersions('1.2.0', '1.1.9'), 1)
assert.ok((compareAppVersions('1.0.0-beta.2', '1.0.0-beta.10') ?? 0) < 0)
assert.equal(compareAppVersions('1.0.0', '1.0.0-beta.10'), 1)
assert.equal(compareAppVersions('1.0', '1.0.0'), null)
assert.equal(compareAppVersions('1.0.0-beta.01', '1.0.0-beta.1'), null)
assert.equal(isValidAppUpdateContentRange('bytes 500-999/1000', 500, 1000), true)
assert.equal(isValidAppUpdateContentRange('bytes 499-999/1000', 500, 1000), false)
assert.equal(isValidAppUpdateContentRange('bytes 500-999/1001', 500, 1000), false)
assert.equal(isValidAppUpdateContentRange('bytes */1000', 500, 1000), false)
assert.equal(appUpdateDownloadRetryDelay(-1), null)
assert.equal(appUpdateDownloadRetryDelay(0), 1_000)
assert.equal(appUpdateDownloadRetryDelay(1), 3_000)
assert.equal(appUpdateDownloadRetryDelay(2), 8_000)
assert.equal(appUpdateDownloadRetryDelay(3), null)
assert.equal(canRetryAppUpdateDownload({ stage: 'error', error: 'download-failed' }), true)
assert.equal(canRetryAppUpdateDownload({ stage: 'error', error: 'verification-failed' }), false)
assert.equal(canRetryAppUpdateDownload({ stage: 'available' }), false)
assert.equal(
  isAllowedAppUpdateDownloadUrl(
    'https://github.com/MondoBoricua/mt3k-launcher/releases/download/v1.0.0/MT3KLauncher.exe'
  ),
  true
)
assert.equal(
  isAllowedAppUpdateDownloadUrl('https://release-assets.githubusercontent.com/download?id=42'),
  true
)
assert.equal(isAllowedAppUpdateDownloadUrl('https://example.com/MT3KLauncher.exe'), false)
assert.equal(isAllowedAppUpdateDownloadUrl('http://github.com/MT3KLauncher.exe'), false)
assert.deepEqual(
  nsisInstallerArguments({
    installDirectory: 'C:\\Users\\Orbit\\App',
    packagePath: 'C:\\Temp\\orbit-package.7z'
  }),
  [
    '--updated',
    '/S',
    '--force-run',
    '/D=C:\\Users\\Orbit\\App',
    '--package-file=C:\\Temp\\orbit-package.7z'
  ]
)
assert.equal(quoteWindowsProcessArgument('--updated'), '--updated')
assert.equal(
  quoteWindowsProcessArgument('/D=C:\\Program Files\\ORBIT\\'),
  '"/D=C:\\Program Files\\ORBIT\\\\"'
)
await assert.rejects(
  launchNsisInstaller({ installerPath: 'relative-installer.exe' }),
  /must be absolute/
)
await assert.rejects(
  launchNsisInstaller({ installerPath: resolve(root, 'missing-update-installer.exe') }),
  /ENOENT|not found/i
)
const confirmedChild = await launchNsisInstaller({ installerPath: process.execPath })
assert.ok(confirmedChild.processId)

const pendingCreatedAt = Date.now()
const pendingJournal: PendingInstallJournal = {
  targetVersion: '9.9.9',
  createdAt: pendingCreatedAt,
  transactionId: 'update-transaction',
  phase: 'launching'
}
const pendingConfirmation: PendingInstallConfirmation = {
  transactionId: pendingJournal.transactionId,
  installerPath: 'C:\\Temp\\ORBIT-Setup.exe',
  processId: 4242,
  startedAt: pendingCreatedAt + 1_000
}
assert.equal(isPendingInstallJournal(pendingJournal), true)
assert.equal(isPendingInstallJournal({ ...pendingJournal, transactionId: '' }), false)
assert.equal(isPendingInstallConfirmation(pendingConfirmation), true)
assert.equal(
  shouldWaitForPendingInstall(
    pendingJournal,
    undefined,
    false,
    false,
    pendingCreatedAt + 1_000
  ),
  true
)
assert.equal(
  shouldWaitForPendingInstall(
    pendingJournal,
    undefined,
    false,
    false,
    pendingCreatedAt + PENDING_INSTALL_LAUNCH_GRACE_MS
  ),
  false
)
assert.equal(
  shouldWaitForPendingInstall(
    pendingJournal,
    undefined,
    false,
    true,
    pendingCreatedAt + PENDING_INSTALL_LAUNCH_GRACE_MS
  ),
  true
)
assert.equal(
  shouldWaitForPendingInstall(
    pendingJournal,
    pendingConfirmation,
    true,
    false,
    pendingCreatedAt + PENDING_INSTALL_MAX_RUNTIME_MS - 1
  ),
  true
)
assert.equal(
  shouldWaitForPendingInstall(
    pendingJournal,
    pendingConfirmation,
    false,
    false,
    pendingConfirmation.startedAt + PENDING_INSTALL_EXIT_GRACE_MS
  ),
  false
)
assert.equal(
  shouldWaitForPendingInstall(
    pendingJournal,
    pendingConfirmation,
    true,
    true,
    pendingCreatedAt + PENDING_INSTALL_MAX_RUNTIME_MS
  ),
  false
)

const stable = parseGitHubAppUpdateRelease(release('1.2.3'), 'stable')
assert.equal(stable?.version, '1.2.3')
assert.equal(stable?.asset.digest, 'a'.repeat(64))
assert.equal(parseGitHubAppUpdateRelease(release('1.2.3'), 'beta'), null)

const wrongAsset = release('1.2.3')
;(wrongAsset.assets as Array<Record<string, unknown>>)[0].name = 'orbit.exe'
assert.equal(parseGitHubAppUpdateRelease(wrongAsset, 'stable'), null)

const wrongDigest = release('1.2.3')
;(wrongDigest.assets as Array<Record<string, unknown>>)[0].digest = 'sha256:1234'
assert.equal(parseGitHubAppUpdateRelease(wrongDigest, 'stable'), null)

const newestBeta = selectLatestBetaRelease([
  release('2.0.0-beta.2', true),
  release('2.0.0-beta.11', true),
  release('1.9.9-beta.99', true)
])
assert.equal(newestBeta?.version, '2.0.0-beta.11')

const manifest = JSON.parse(
  readFileSync(resolve(root, 'resources/release-manifest.mt3k.json'), 'utf8')
) as Record<string, any>
assert.equal(manifest.updateMode, 'github-release')
assert.equal(manifest.automaticUpdatesEnabled, true)
assert.equal(manifest.xboxMode.automaticLegacyRemoval, false)
assert.equal(manifest.xboxMode.legacyPackageRetentionRequired, true)
assert.match(manifest.updates.owner, /^[a-zA-Z0-9-]+$/)
assert.match(manifest.updates.repository, /^[a-zA-Z0-9._-]+$/)
assert.equal(manifest.updates.community, true)
assert.deepEqual(manifest.updates.signerThumbprints, [])
assert.equal(manifest.updates.owner, 'MondoBoricua')
assert.equal(manifest.updates.repository, 'mt3k-launcher')
assert.equal(manifest.signingCertificate, undefined)

const installerScript = readFileSync(
  resolve(root, 'scripts/windows/Register-Mt3kLauncherXboxMode.ps1'),
  'utf8'
)
assert.match(installerScript, /\$packageName = 'MT3K\.OrbitGamingHome'/)
assert.match(installerScript, /Get-AppxPackage -Name \$packageName/)
assert.doesNotMatch(installerScript, /Add-ValidatedCertificateTrust|Import-Certificate|Set-ExecutionPolicy/i)
assert.doesNotMatch(installerScript, /Remove-AppxPackage -Package \$legacyPackage\.PackageFullName/)
assert.match(installerScript, /Add-AppxPackage -Register \$restoreManifest/)

const installer = readFileSync(resolve(root, 'build/installer.nsh'), 'utf8')
assert.match(installer, /Register-Mt3kLauncherXboxMode\.ps1/)
assert.doesNotMatch(installer, /Local Machine\\Trusted People|ORBIT-Development\.cer/)

const builderConfig = readFileSync(resolve(root, 'electron-builder.mt3k.yml'), 'utf8')
assert.match(builderConfig, /provider: github/)
assert.ok(builderConfig.includes('owner: ' + manifest.updates.owner))
assert.ok(builderConfig.includes('repo: ' + manifest.updates.repository))
assert.match(builderConfig, /forceCodeSigning:\s*false/)
assert.doesNotMatch(builderConfig, /certificateSha1:|rfc3161TimeStampServer:/)
assert.match(builderConfig, /differentialPackage:\s*false/)
for (const name of ['release-manifest', 'orbit-plus']) {
  assert.ok(builderConfig.includes(`from: resources/${name}.mt3k.json\n    to: ${name}.json`))
}

const appUpdateService = readFileSync(resolve(root, 'src/main/appUpdateService.ts'), 'utf8')
assert.match(appUpdateService, /isValidAppUpdateContentRange/)
assert.match(appUpdateService, /DOWNLOAD_STALL_TIMEOUT_MS/)
assert.match(appUpdateService, /transferAppxUpdateWithRetries/)
assert.match(appUpdateService, /writeCompleteChunk/)
assert.match(appUpdateService, /response\.body\?\.cancel|response\.body\.cancel/)
assert.match(appUpdateService, /resolveAllowedDownloadUrl/)
assert.match(appUpdateService, /redirect: 'manual'/)
assert.match(appUpdateService, /request\.followRedirect\(\)/)
assert.match(appUpdateService, /redirect: 'error'/)
assert.doesNotMatch(appUpdateService, /response\.url/)
assert.match(
  appUpdateService,
  /canRetryAppUpdateDownload\(this\.snapshot\)/
)
assert.match(appUpdateService, /pending-install\.json\.tmp|pendingInstallTempPath/)
assert.match(appUpdateService, /pending-install-confirmed\.json/)
assert.match(appUpdateService, /verification: 'verifying'/)
assert.match(appUpdateService, /autoUpdater\.autoDownload = false/)
assert.match(appUpdateService, /createUpdaterCancellationToken/)
assert.match(appUpdateService, /expectedNsisVersion/)
assert.match(
  appUpdateService,
  /snapshot\.stage === 'installing'[\s\S]{0,160}handleInstallLaunchFailure\(\)/
)
assert.match(
  appUpdateService,
  /installerLaunchConfirmed && !afterConfirmedLaunch/
)
assert.doesNotMatch(appUpdateService, /\.quitAndInstall\(/)
const confirmedNsisLaunch = appUpdateService.indexOf('await launchNsisInstaller')
const quitAfterNsisLaunch = appUpdateService.indexOf('app.quit()', confirmedNsisLaunch)
assert.ok(confirmedNsisLaunch >= 0 && quitAfterNsisLaunch > confirmedNsisLaunch)
assert.match(appUpdateService, /start\(\): Promise<void>/)
assert.match(appUpdateService, /prepareForInstall\(transactionId\)/)
assert.match(appUpdateService, /await this\.waitForPendingInstall\(pending\)/)
const suspensionRenewal = appUpdateService.indexOf('await renewBackgroundAgentSuspension')
const installerLaunch = appUpdateService.indexOf('await launchNsisInstaller')
assert.ok(suspensionRenewal >= 0 && installerLaunch > suspensionRenewal)

const backgroundServiceManager = readFileSync(
  resolve(root, 'src/main/orbitBackgroundServiceManager.ts'),
  'utf8'
)
const startupBarrier = backgroundServiceManager.indexOf('await startupReconciliation')
const suspensionWait = backgroundServiceManager.indexOf(
  'await isBackgroundAgentSuspended(this.userDataPath)',
  startupBarrier
)
assert.ok(startupBarrier >= 0 && suspensionWait > startupBarrier)
assert.match(
  appUpdateService,
  /comparison !== null && comparison >= 0[\s\S]{0,700}recoverBackgroundAfterFailedInstall\(pending\.transactionId\)/
)
assert.match(
  appUpdateService,
  /pending === null[\s\S]{0,500}recoverBackgroundAfterFailedInstall\(\)/
)

const ipcHandlers = readFileSync(resolve(root, 'src/main/ipcHandlers.ts'), 'utf8')
const updateStartup = ipcHandlers.indexOf('const appUpdateStartup = appUpdateService.start()')
const backgroundStartup = ipcHandlers.indexOf(
  'backgroundServiceManager.start(appUpdateStartup)',
  updateStartup
)
assert.ok(updateStartup >= 0 && backgroundStartup > updateStartup)

const sharedIpc = readFileSync(resolve(root, 'src/shared/ipc.ts'), 'utf8')
assert.match(sharedIpc, /appUpdateDownload: 'app:update:download'/)
assert.match(sharedIpc, /appUpdateAutoDownload: boolean/)

const appUpdateStatusChip = readFileSync(
  resolve(root, 'src/renderer/src/components/AppUpdateStatusChip.tsx'),
  'utf8'
)
assert.match(appUpdateStatusChip, /canRetryAppUpdateDownload\(snapshot\)/)
assert.match(appUpdateStatusChip, /retryDownload[\s\S]{0,80}\? void download\(\)/)

console.log('App update policy and packaging contracts verified.')
