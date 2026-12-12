import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  InstallerDownloadError,
  MANUAL_INSTALLER_PART_PATTERN,
  downloadVerifiedInstaller,
  type InstallerAsset,
  type InstallerDownloadRequest
} from '../src/main/appUpdateInstallerDownload.ts'
import { parseCommunityAppUpdateRelease } from '../src/shared/appUpdatePolicy.ts'

const root = resolve(import.meta.dirname, '..')
const NAME = 'MT3K-Launcher-Setup-0.1.4-mt3k.25-x64.exe'
const payload = Buffer.alloc(300_000, 7)
payload.write('MZ installer body', 0)
const sha = (data: Buffer): string => createHash('sha256').update(data).digest('hex')
const asset: InstallerAsset = {
  name: NAME,
  size: payload.byteLength,
  digest: sha(payload),
  downloadUrl: `https://github.com/MondoBoricua/mt3k-launcher/releases/download/v0.1.4-mt3k.25/${NAME}`
}

const scratchDirectories: string[] = []
function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), 'mt3k-installer-'))
  scratchDirectories.push(directory)
  return directory
}

function bodyOf(data: Buffer, chunkSize = 64_000): ReadableStream<Uint8Array> {
  let offset = 0
  return new ReadableStream({
    pull(controller) {
      if (offset >= data.byteLength) {
        controller.close()
        return
      }
      controller.enqueue(new Uint8Array(data.subarray(offset, offset + chunkSize)))
      offset += chunkSize
    }
  })
}

const stagingDirectories: string[] = []

interface Harness {
  staging: string
  request: InstallerDownloadRequest
  fetches: () => number
  progress: number[]
  verifying: () => number
  abort: () => void
}

function harness(
  directory: string,
  respond: (attempt: number, signal: AbortSignal) => Response | Promise<Response>,
  overrides: Partial<InstallerDownloadRequest> = {}
): Harness {
  const controller = new AbortController()
  const staging = scratch()
  stagingDirectories.push(staging)
  let fetches = 0
  let verifying = 0
  const progress: number[] = []
  return {
    staging,
    fetches: () => fetches,
    verifying: () => verifying,
    progress,
    abort: () => controller.abort(),
    request: {
      asset,
      directory,
      stagingDirectory: staging,
      userAgent: 'ORBIT/test',
      signal: controller.signal,
      resolveUrl: async (url) => url.replace('github.com', 'objects.githubusercontent.com'),
      fetchResolved: async (url, init) => {
        assert.ok(url.startsWith('https://objects.githubusercontent.com/'), 'the resolved URL is fetched')
        assert.equal(init.headers.Accept, 'application/octet-stream')
        fetches += 1
        return respond(fetches, init.signal)
      },
      onProgress: (transferred) => progress.push(transferred),
      onVerifying: () => {
        verifying += 1
      },
      retryDelaysMs: [1, 1],
      stallTimeoutMs: 200,
      connectTimeoutMs: 500,
      ...overrides
    }
  }
}

const ok = (data: Buffer = payload, headers: Record<string, string> = {}): Response =>
  new Response(bodyOf(data), { status: 200, headers })

async function failure(run: Promise<unknown>): Promise<InstallerDownloadError> {
  try {
    await run
  } catch (error) {
    assert.ok(error instanceof InstallerDownloadError, `typed failure, got ${String(error)}`)
    return error
  }
  throw new assert.AssertionError({ message: 'the download was expected to fail' })
}

const files = (directory: string): string[] => readdirSync(directory).sort()

// 1. A good download is saved under the release name, verified, with nothing temporary left.
{
  const directory = scratch()
  const run = harness(directory, () => ok(payload, { 'content-length': String(payload.byteLength) }))
  const result = await downloadVerifiedInstaller(run.request)
  assert.deepEqual(files(directory), [NAME])
  assert.equal(result.fileName, NAME)
  assert.equal(result.path, join(directory, NAME))
  assert.equal(result.reused, false)
  assert.equal(sha(readFileSync(result.path)), asset.digest)
  assert.equal(run.fetches(), 1)
  assert.equal(run.verifying(), 1)
  assert.equal(run.progress.at(-1), payload.byteLength)
  assert.ok(run.progress.every((value, index, all) => index === 0 || value > all[index - 1]))

  // 2. Asking again reuses the verified copy without touching the network.
  const again = harness(directory, () => assert.fail('a verified copy must not be downloaded again'))
  const reused = await downloadVerifiedInstaller(again.request)
  assert.equal(reused.reused, true)
  assert.equal(reused.path, result.path)
  assert.equal(again.fetches(), 0)
}

// 3. A different file that already holds the name is never replaced.
{
  const directory = scratch()
  writeFileSync(join(directory, NAME), 'something the user keeps')
  const run = harness(directory, () => ok())
  const result = await downloadVerifiedInstaller(run.request)
  const second = 'MT3K-Launcher-Setup-0.1.4-mt3k.25-x64-2.exe'
  assert.equal(result.fileName, second)
  assert.deepEqual(files(directory), [second, NAME].sort())
  assert.equal(readFileSync(join(directory, NAME), 'utf8'), 'something the user keeps')
  assert.equal(sha(readFileSync(result.path)), asset.digest)
}

// 4. Same size, different bytes: discarded, nothing runnable or temporary stays.
{
  const directory = scratch()
  const tampered = Buffer.from(payload)
  tampered[1000] ^= 0xff
  const run = harness(directory, () => ok(tampered))
  const error = await failure(downloadVerifiedInstaller(run.request))
  assert.equal(error.reason, 'verification-failed')
  assert.deepEqual(files(directory), [])
  assert.equal(run.fetches(), 1, 'a digest mismatch is not retried')
}

// 5. A short body is retried a bounded number of times, then reported.
{
  const directory = scratch()
  const run = harness(directory, () => ok(payload.subarray(0, 100_000)))
  const error = await failure(downloadVerifiedInstaller(run.request))
  assert.equal(error.reason, 'download-failed')
  assert.equal(run.fetches(), 3)
  assert.equal(run.verifying(), 0)
  assert.deepEqual(files(directory), [])
}

// 6. A transient failure followed by a good transfer succeeds.
{
  const directory = scratch()
  const run = harness(directory, (attempt) => {
    if (attempt === 1) throw new Error('net::ERR_CONNECTION_RESET')
    return ok()
  })
  const result = await downloadVerifiedInstaller(run.request)
  assert.equal(run.fetches(), 2)
  assert.deepEqual(files(directory), [NAME])
  assert.equal(sha(readFileSync(result.path)), asset.digest)
}

// 7. More bytes than the release declares are refused.
{
  const directory = scratch()
  const run = harness(directory, () => ok(Buffer.concat([payload, Buffer.alloc(10, 1)])), {
    retryDelaysMs: []
  })
  const error = await failure(downloadVerifiedInstaller(run.request))
  assert.equal(error.reason, 'download-failed')
  assert.deepEqual(files(directory), [])
}

// 7b. A body that never ends is cut off at the declared size instead of filling the disk.
{
  const directory = scratch()
  let pulls = 0
  const endless = (): Response =>
    new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls += 1
          if (pulls > 400) controller.close()
          else controller.enqueue(new Uint8Array(64_000))
        }
      }),
      { status: 200 }
    )
  const run = harness(directory, endless, { retryDelaysMs: [] })
  const error = await failure(downloadVerifiedInstaller(run.request))
  assert.equal(error.reason, 'download-failed')
  assert.ok(pulls < 20, `stopped reading after the declared size (${pulls} chunks read)`)
  assert.deepEqual(files(directory), [])
}

// 8. Error statuses and a mismatched Content-Length are refused before writing.
for (const response of [
  () => new Response('missing', { status: 404 }),
  () => new Response(bodyOf(payload), { status: 206 }),
  () => ok(payload, { 'content-length': String(payload.byteLength + 1) })
]) {
  const directory = scratch()
  const run = harness(directory, response, { retryDelaysMs: [] })
  const error = await failure(downloadVerifiedInstaller(run.request))
  assert.equal(error.reason, 'download-failed')
  assert.deepEqual(files(directory), [])
}

// 9. Names that could escape the folder or are not an installer never reach the network.
for (const name of ['..\\evil.exe', '../evil.exe', 'setup.zip', 'a b.exe', '', `${'a'.repeat(200)}.exe`]) {
  const directory = scratch()
  const run = harness(directory, () => assert.fail('an unsafe asset must not be fetched'))
  const error = await failure(
    downloadVerifiedInstaller({ ...run.request, asset: { ...asset, name } })
  )
  assert.equal(error.reason, 'download-failed')
  assert.equal(run.fetches(), 0)
  assert.deepEqual(files(directory), [])
}
{
  const directory = scratch()
  const run = harness(directory, () => assert.fail('a malformed digest must not be fetched'))
  await failure(downloadVerifiedInstaller({ ...run.request, asset: { ...asset, digest: 'ABC' } }))
  assert.equal(run.fetches(), 0)
}

// 10. Cancelling mid-transfer stops without retrying and leaves nothing behind.
{
  const directory = scratch()
  let run: Harness
  run = harness(directory, (_attempt, signal) => {
    let sent = false
    return new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!sent) {
            sent = true
            controller.enqueue(new Uint8Array(payload.subarray(0, 50_000)))
            queueMicrotask(() => run.abort())
            return
          }
          return new Promise<void>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
            if (signal.aborted) reject(new Error('aborted'))
          })
        }
      }),
      { status: 200 }
    )
  })
  const error = await failure(downloadVerifiedInstaller(run.request))
  assert.equal(error.reason, 'download-failed')
  assert.equal(run.fetches(), 1)
  assert.deepEqual(files(directory), [])
}

// 11. A redirect to a host that is not allowed fails the download.
{
  const directory = scratch()
  const run = harness(directory, () => assert.fail('an unresolved URL must not be fetched'), {
    resolveUrl: async () => {
      throw new Error('Unsafe update download redirect')
    },
    retryDelaysMs: []
  })
  const error = await failure(downloadVerifiedInstaller(run.request))
  assert.equal(error.reason, 'download-failed')
  assert.deepEqual(files(directory), [])
}

// 12. A server that goes silent is given up on instead of hanging forever.
{
  const directory = scratch()
  const run = harness(
    directory,
    () => new Response(new ReadableStream<Uint8Array>({ pull: () => new Promise(() => undefined) }), { status: 200 }),
    { retryDelaysMs: [], stallTimeoutMs: 40 }
  )
  const startedAt = Date.now()
  const error = await failure(downloadVerifiedInstaller(run.request))
  assert.equal(error.reason, 'download-failed')
  assert.ok(Date.now() - startedAt < 2_000)
  assert.deepEqual(files(directory), [])
}

// 13. A folder that cannot be created is reported as a save problem.
{
  const directory = scratch()
  writeFileSync(join(directory, 'blocker'), 'x')
  const run = harness(join(directory, 'blocker', 'Downloads'), () => assert.fail('nothing to fetch'))
  const error = await failure(downloadVerifiedInstaller(run.request))
  assert.equal(error.reason, 'save-failed')
}

// 16. The file on disk is what gets checked: bytes that change after the transfer are caught.
{
  const directory = scratch()
  let run: Harness
  run = harness(directory, () => ok(), {
    onVerifying: () => {
      const [staged] = files(run.staging)
      assert.match(staged, MANUAL_INSTALLER_PART_PATTERN, 'the download is staged in the private folder')
      const corrupted = Buffer.from(payload)
      corrupted[5] ^= 0xff
      writeFileSync(join(run.staging, staged), corrupted)
    }
  })
  const error = await failure(downloadVerifiedInstaller(run.request))
  assert.equal(error.reason, 'verification-failed')
  assert.deepEqual(files(directory), [], 'a file that changed on disk is never published')
}

// 17. Cancelling while the file is being checked publishes nothing.
{
  const directory = scratch()
  let run: Harness
  run = harness(directory, () => ok(), { onVerifying: () => run.abort() })
  const error = await failure(downloadVerifiedInstaller(run.request))
  assert.equal(error.reason, 'download-failed')
  assert.deepEqual(files(directory), [])
}
{
  // Already cancelled: not even a verified copy that is in the folder is handed back.
  const directory = scratch()
  writeFileSync(join(directory, NAME), payload)
  const run = harness(directory, () => assert.fail('a cancelled request must not fetch'))
  run.abort()
  const error = await failure(downloadVerifiedInstaller(run.request))
  assert.equal(error.reason, 'download-failed')
  assert.equal(run.fetches(), 0)
}

// 18. Files that were already there, in either folder, are never written or removed.
{
  const directory = scratch()
  const foreign = [`${NAME}.part`, `${NAME}.${process.pid}.part`, 'manual-installer-not-a-uuid.part']
  for (const name of foreign) writeFileSync(join(directory, name), 'someone else')
  const run = harness(directory, () => new Response('down', { status: 503 }), { retryDelaysMs: [] })
  for (const name of foreign) writeFileSync(join(run.staging, name), 'someone else')
  await failure(downloadVerifiedInstaller(run.request))
  const good = harness(directory, () => ok())
  for (const name of foreign) writeFileSync(join(good.staging, name), 'someone else')
  await downloadVerifiedInstaller(good.request)
  for (const folder of [directory, run.staging, good.staging]) {
    for (const name of foreign) {
      assert.equal(readFileSync(join(folder, name), 'utf8'), 'someone else', `${name} is untouched`)
    }
  }
  for (const name of foreign) {
    rmSync(join(run.staging, name))
    rmSync(join(good.staging, name))
  }
}

// 19. A volume without hard links gets an exclusive copy that is checked again.
{
  const noLink = async (): Promise<void> => {
    throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' })
  }
  const directory = scratch()
  const run = harness(directory, () => ok(), { fileSystem: { link: noLink } })
  const result = await downloadVerifiedInstaller(run.request)
  assert.deepEqual(files(directory), [NAME])
  assert.equal(sha(readFileSync(result.path)), asset.digest)

  // The copy is exclusive too: an existing different file is kept and a new name is used.
  const taken = scratch()
  writeFileSync(join(taken, NAME), 'kept')
  const second = harness(taken, () => ok(), { fileSystem: { link: noLink } })
  const numbered = await downloadVerifiedInstaller(second.request)
  assert.equal(numbered.fileName, 'MT3K-Launcher-Setup-0.1.4-mt3k.25-x64-2.exe')
  assert.equal(readFileSync(join(taken, NAME), 'utf8'), 'kept')

  // A copy that comes out wrong, or breaks halfway, leaves no installer behind.
  for (const brokenCopy of [
    async (_from: string, to: string): Promise<void> => {
      writeFileSync(to, payload.subarray(0, 1000))
    },
    async (from: string, to: string, mode?: number): Promise<void> => {
      await copyFile(from, to, mode)
      writeFileSync(to, Buffer.alloc(payload.byteLength, 9))
    },
    async (_from: string, to: string): Promise<void> => {
      writeFileSync(to, 'half')
      throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })
    }
  ]) {
    const broken = scratch()
    const attempt = harness(broken, () => ok(), {
      fileSystem: { link: noLink, copyFile: brokenCopy as typeof copyFile }
    })
    const error = await failure(downloadVerifiedInstaller(attempt.request))
    assert.equal(error.reason, 'save-failed')
    assert.deepEqual(files(broken), [], 'a bad copy is removed')
  }
}

// 14. The Xbox Mode build (which updates from the zip) can still find the installer asset.
{
  const digest = (character: string): string => `sha256:${character.repeat(64)}`
  const releaseAsset = (name: string, value: string): Record<string, unknown> => ({
    id: 1,
    name,
    size: 120_000_000,
    state: 'uploaded',
    digest: value,
    browser_download_url: `https://github.com/MondoBoricua/mt3k-launcher/releases/download/v0.1.4-mt3k.25/${name}`
  })
  const release = {
    tag_name: 'v0.1.4-mt3k.25',
    name: 'MT3K Launcher v0.1.4-mt3k.25',
    body: 'notes',
    html_url: 'https://github.com/MondoBoricua/mt3k-launcher/releases/tag/v0.1.4-mt3k.25',
    published_at: '2026-12-12T10:00:00Z',
    draft: false,
    prerelease: false,
    assets: [
      releaseAsset(NAME, digest('a')),
      releaseAsset('MT3K-Launcher-App-0.1.4-mt3k.25-x64.zip', digest('b'))
    ]
  }
  const installer = parseCommunityAppUpdateRelease(release, 'installer')
  assert.equal(installer?.asset.name, NAME)
  assert.equal(installer?.asset.digest, 'a'.repeat(64))
  assert.equal(
    parseCommunityAppUpdateRelease({ ...release, assets: release.assets.slice(1) }, 'installer'),
    null,
    'a release without the installer offers no manual download'
  )
}

// 15. Wiring: both actions reach the service, and the prompt offers the choice.
{
  const read = (path: string): string => readFileSync(join(root, path), 'utf8')
  const ipc = read('src/shared/ipc.ts')
  const handlers = read('src/main/ipcHandlers.ts')
  const preload = read('src/preload/index.ts')
  const service = read('src/main/appUpdateService.ts')
  const prompt = read('src/renderer/src/components/AppUpdatePrompt.tsx')
  for (const channel of ['appUpdateDownloadInstaller', 'appUpdateRevealInstaller']) {
    assert.ok(ipc.includes(`${channel}: 'app:update:`), `${channel} is declared`)
    assert.ok(handlers.includes(`IPC.${channel}`), `${channel} is handled`)
    assert.ok(preload.includes(`IPC.${channel}`), `${channel} is exposed`)
  }
  assert.match(service, /app\.getPath\('downloads'\)/)
  assert.match(service, /stagingDirectory: this\.updatesDirectory/)
  assert.match(
    handlers,
    /handleExternalOpen\(IPC\.appUpdateRevealInstaller, \(\) => appUpdateService\.revealInstaller\(\)\)/,
    'the reveal result (false when nothing opened) reaches the focus guard'
  )
  assert.match(service, /revealInstaller\(\): boolean \{/)
  // An invalid release withdraws the installer that an earlier release offered.
  const check = service.slice(service.indexOf('private async performCheck('), service.indexOf('private downloadAppxUpdate('))
  const invalid = check.match(/this\.setError\('release-invalid'\)/g) ?? []
  const withdrawn = check.match(/this\.withdrawInstallerOffer\(\)\r?\n\s+this\.setError\('release-invalid'\)/g) ?? []
  assert.ok(invalid.length > 0 && invalid.length === withdrawn.length)
  // The same tag with a different asset is a different installer.
  assert.match(service, /installer\.asset\.name, installer\.asset\.size, installer\.asset\.digest/)
  assert.match(service, /resolveUrl: resolveAllowedDownloadUrl/)
  assert.match(service, /redirect: 'error'/)
  assert.match(service, /parseCommunityAppUpdateRelease\(payload, 'installer'\)/)
  assert.doesNotMatch(
    read('src/main/appUpdateInstallerDownload.ts'),
    /from 'electron'/,
    'the download stays testable without Electron'
  )
  for (const key of [
    'appUpdate.prompt.bodyChoice',
    'appUpdate.prompt.update',
    'appUpdate.action.downloadInstaller',
    'appUpdate.prompt.later'
  ]) {
    assert.ok(prompt.includes(`'${key}'`), `the prompt uses ${key}`)
  }
}

// Whatever happened above, the private staging folders end up empty.
for (const staging of stagingDirectories) {
  assert.deepEqual(files(staging), [], 'no staged download is left behind')
}

for (const directory of scratchDirectories) rmSync(directory, { recursive: true, force: true })
console.log('verify-update-installer-download: ok (20 groups)')
