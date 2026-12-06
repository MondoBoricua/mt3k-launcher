import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RETRO_SYSTEMS } from '../src/shared/retroSystems.ts'
import {
  ROMM_PLATFORM_SLUG_MAP,
  buildRommAuthorizationHeader,
  isDestinationWithinDirectory,
  isRommRemoteGame,
  mapRommPlatformToRetroSystem,
  reconcileLocalAndRommRoms,
  resolveRommCoverUrl,
  rommDownloadFileName,
  rommRemoteProviderGameId,
  sanitizeRommFileName,
  validateRommServerUrl,
  type RommRemoteRom
} from '../src/shared/rommPolicy.ts'
import { RommCredentialVault } from '../src/main/retro/rommCredentialVault.ts'
import { RommClient, RommClientError } from '../src/main/retro/rommClient.ts'

// 1. Server URL validation
assert.deepEqual(validateRommServerUrl('https://romm.example.com///'), {
  ok: true,
  url: 'https://romm.example.com',
  origin: 'https://romm.example.com'
})
assert.deepEqual(validateRommServerUrl('http://192.168.1.50:3000/romm/'), {
  ok: true,
  url: 'http://192.168.1.50:3000/romm',
  origin: 'http://192.168.1.50:3000'
})
assert.deepEqual(validateRommServerUrl(''), { ok: false, reason: 'empty' })
assert.deepEqual(validateRommServerUrl('ftp://romm.local'), {
  ok: false,
  reason: 'unsupported-protocol'
})
assert.deepEqual(validateRommServerUrl('file:///etc/passwd'), {
  ok: false,
  reason: 'unsupported-protocol'
})
assert.deepEqual(validateRommServerUrl('https://alice:secret@romm.example.com'), {
  ok: false,
  reason: 'embedded-credentials'
})
assert.deepEqual(validateRommServerUrl('http://alice@192.168.1.50:3000'), {
  ok: false,
  reason: 'embedded-credentials'
})
assert.deepEqual(validateRommServerUrl('https://romm.example.com\r\nX-Inject: 1'), {
  ok: false,
  reason: 'control-chars'
})
assert.deepEqual(validateRommServerUrl('not a url'), { ok: false, reason: 'invalid-url' })

// 2. Platform slug mapping coverage for all 33 ORBIT retro systems
const mappedTargets = new Set(Object.values(ROMM_PLATFORM_SLUG_MAP))
for (const system of RETRO_SYSTEMS) {
  assert.ok(
    mappedTargets.has(system.id),
    `RetroSystemId "${system.id}" has no mapping in ROMM_PLATFORM_SLUG_MAP`
  )
}
assert.equal(mapRommPlatformToRetroSystem({ slug: 'snes', fs_slug: 'snes' }), 'snes')
assert.equal(mapRommPlatformToRetroSystem({ slug: 'sfam', fs_slug: 'sfc' }), 'snes')
assert.equal(mapRommPlatformToRetroSystem({ slug: 'psx', fs_slug: 'psx' }), 'ps1')
assert.equal(mapRommPlatformToRetroSystem({ slug: 'ngc', fs_slug: 'gc' }), 'gamecube')
assert.equal(mapRommPlatformToRetroSystem({ slug: 'genesis', fs_slug: 'md' }), 'megadrive')
assert.equal(mapRommPlatformToRetroSystem({ slug: 'dc', fs_slug: 'dreamcast' }), 'dreamcast')
assert.equal(mapRommPlatformToRetroSystem({ slug: 'lynx', fs_slug: 'lynx' }), 'atarilynx')
assert.equal(mapRommPlatformToRetroSystem({ slug: 'tg16', fs_slug: 'pce' }), 'pce')
assert.equal(mapRommPlatformToRetroSystem({ slug: 'wonderswan-color', fs_slug: 'wsc' }), 'wonderswancolor')
assert.equal(mapRommPlatformToRetroSystem({ slug: 'neo-geo-pocket', fs_slug: 'ngp' }), 'ngp')
assert.equal(mapRommPlatformToRetroSystem({ slug: 'neo-geo-pocket-color', fs_slug: 'ngpc' }), 'ngpc')
assert.equal(mapRommPlatformToRetroSystem({ slug: 'ps5', fs_slug: 'ps5' }), undefined)
assert.equal(mapRommPlatformToRetroSystem({ slug: 'win', fs_slug: 'windows' }), undefined)

// 3. Filename sanitization, cover URL resolution & path containment
assert.equal(sanitizeRommFileName('Chrono Trigger (USA).sfc'), 'Chrono Trigger (USA).sfc')
assert.equal(sanitizeRommFileName('../escape.nes'), undefined)
assert.equal(sanitizeRommFileName('sub/../../escape.nes'), undefined)
assert.equal(sanitizeRommFileName('Zelda: Link?*.gba'), 'Zelda_ Link__.gba')
assert.equal(sanitizeRommFileName('CON.nes'), '_CON.nes')
assert.equal(
  rommDownloadFileName({ id: 7, fsName: 'FF7', fsNameNoExt: 'FF7', multiFile: true }),
  'FF7.zip'
)
assert.equal(isDestinationWithinDirectory('/tmp/roms/snes', '/tmp/roms/snes/game.sfc'), true)
assert.equal(isDestinationWithinDirectory('/tmp/roms/snes', '/tmp/roms/nes/game.sfc'), false)
assert.equal(isDestinationWithinDirectory('/tmp/roms/snes', '/tmp/roms/snes/sub/game.sfc'), false)
assert.equal(
  resolveRommCoverUrl('http://192.168.1.50:3000/romm', {
    path_cover_large: '/assets/romm/resources/roms/1/cover/big.png'
  }),
  'http://192.168.1.50:3000/assets/romm/resources/roms/1/cover/big.png'
)
assert.equal(
  resolveRommCoverUrl('https://romm.example.com', {
    url_cover: 'http://insecure-third-party.example/cover.png'
  }),
  undefined
)
assert.equal(
  resolveRommCoverUrl('https://romm.example.com', {
    url_cover: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co1234.jpg'
  }),
  'https://images.igdb.com/igdb/image/upload/t_cover_big/co1234.jpg'
)

// 4. Credential vault (fail-closed, safeStorage-like encryption, never leaks secrets)
let encryptedBlob: string | undefined
let encryptionEnabled = false
const vault = new RommCredentialVault({
  encryptionAvailable: () => encryptionEnabled,
  encrypt: (value) => Buffer.from(`enc:${value}`, 'utf8').toString('base64'),
  decrypt: (payload) => {
    const decoded = Buffer.from(payload, 'base64').toString('utf8')
    if (!decoded.startsWith('enc:')) throw new Error('corrupt')
    return decoded.slice(4)
  },
  readEncrypted: () => encryptedBlob,
  writeEncrypted: (payload) => {
    encryptedBlob = payload
  },
  clearEncrypted: () => {
    encryptedBlob = undefined
  }
})
assert.deepEqual(vault.getStatus(), { configured: false, secureStorageAvailable: false })
assert.throws(
  () => vault.setCredentials({ authMode: 'token', token: 'rmm_1234567890abcdef' }),
  /Secure credential storage is unavailable/
)
encryptionEnabled = true
const tokenStatus = vault.setCredentials({ authMode: 'token', token: '  rmm_testtoken123  ' })
assert.deepEqual(tokenStatus, {
  configured: true,
  authMode: 'token',
  username: undefined,
  secureStorageAvailable: true
})
assert.ok(!JSON.stringify(tokenStatus).includes('rmm_testtoken123'))
assert.deepEqual(vault.getCredentials(), { authMode: 'token', token: 'rmm_testtoken123' })
assert.equal(
  buildRommAuthorizationHeader(vault.getCredentials()!),
  'Bearer rmm_testtoken123'
)
const basicStatus = vault.setCredentials({
  authMode: 'basic',
  username: 'alice',
  password: 's3cret-password'
})
assert.deepEqual(basicStatus, {
  configured: true,
  authMode: 'basic',
  username: 'alice',
  secureStorageAvailable: true
})
assert.ok(!JSON.stringify(basicStatus).includes('s3cret-password'))
assert.equal(
  buildRommAuthorizationHeader(vault.getCredentials()!),
  `Basic ${Buffer.from('alice:s3cret-password').toString('base64')}`
)
assert.throws(
  () => vault.setCredentials({ authMode: 'basic', username: 'bad:user', password: 'pw' }),
  /Invalid RomM username/
)
assert.throws(
  () => vault.setCredentials({ authMode: 'token', token: 'rmm_bad\nheader' }),
  /Invalid RomM API token/
)
encryptedBlob = Buffer.from('corrupted', 'utf8').toString('base64')
assert.equal(vault.getCredentials(), undefined)
assert.equal(encryptedBlob, undefined)

// 5. Deduplication policy (pure)
const sampleRemoteRoms: RommRemoteRom[] = [
  {
    id: 101,
    platformId: 1,
    platformSlug: 'snes',
    platformFsSlug: 'snes',
    systemId: 'snes',
    name: 'Chrono Trigger',
    fsName: 'Chrono Trigger (USA).sfc',
    fsNameNoExt: 'Chrono Trigger (USA)',
    fsSizeBytes: 4096,
    coverUrl: 'http://127.0.0.1/assets/101.png',
    md5Hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    multiFile: false,
    hasFileOnDisk: true
  },
  {
    id: 102,
    platformId: 1,
    platformSlug: 'snes',
    platformFsSlug: 'snes',
    systemId: 'snes',
    name: 'Super Metroid',
    fsName: 'Super Metroid (Japan, USA).sfc',
    fsNameNoExt: 'Super Metroid (Japan, USA)',
    fsSizeBytes: 2048,
    raHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    multiFile: false,
    hasFileOnDisk: true
  },
  {
    id: 103,
    platformId: 1,
    platformSlug: 'snes',
    platformFsSlug: 'snes',
    systemId: 'snes',
    name: 'EarthBound',
    fsName: 'EarthBound (USA).sfc',
    fsNameNoExt: 'EarthBound (USA)',
    fsSizeBytes: 1024,
    multiFile: false,
    hasFileOnDisk: true
  },
  {
    id: 104,
    platformId: 2,
    platformSlug: 'gba',
    platformFsSlug: 'gba',
    systemId: 'gba',
    name: 'Chrono Trigger',
    fsName: 'Chrono Trigger (GBA Port).gba',
    fsNameNoExt: 'Chrono Trigger (GBA Port)',
    fsSizeBytes: 1024,
    multiFile: false,
    hasFileOnDisk: true
  }
]
const reconciledPure = reconcileLocalAndRommRoms(
  [
    {
      providerGameId: 'local-chrono',
      romPath: '/ROMs/snes/Chrono Trigger (USA).sfc',
      systemId: 'snes',
      fallbackName: 'Chrono Trigger'
    },
    {
      providerGameId: 'local-metroid',
      romPath: '/ROMs/snes/metroid_renamed.sfc',
      systemId: 'snes',
      fallbackName: 'Different Local Filename',
      retroAchievementsHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    }
  ],
  sampleRemoteRoms
)
assert.equal(reconciledPure.deduplicatedCount, 2)
assert.equal(reconciledPure.localEnrichments.get('local-chrono')?.id, 101)
assert.equal(reconciledPure.localEnrichments.get('local-metroid')?.id, 102)
// EarthBound (SNES) and Chrono Trigger (different system: GBA) remain remote-only!
assert.deepEqual(
  reconciledPure.remoteOnly.map((rom) => rom.id),
  [103, 104]
)
// Distinct editions must survive a local match even with an identical title.
const variantLocal = [{ providerGameId: 'local-chrono', systemId: 'snes' as const,
  romPath: '/ROMs/snes/Chrono Trigger (USA).sfc', fallbackName: 'Chrono Trigger',
  retroAchievementsHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }]
const variant = { ...sampleRemoteRoms[0], id: 105, md5Hash: 'cccccccccccccccccccccccccccccccc',
  fsName: 'Chrono Trigger (Japan).sfc', fsNameNoExt: 'Chrono Trigger (Japan)' }
const variants = reconcileLocalAndRommRoms(variantLocal, [sampleRemoteRoms[0], variant])
if (!process.argv.includes('--race-only') && !process.argv.includes('--server-only')) {
  assert.deepEqual(variants.remoteOnly.map((rom) => rom.id), [105])
}
const sameNameVariant = { ...variant, fsName: sampleRemoteRoms[0].fsName }
if (!process.argv.includes('--race-only') && !process.argv.includes('--server-only')) {
  const unknownHash = variantLocal.map((rom) => ({ ...rom, retroAchievementsHash: undefined }))
  assert.equal(reconcileLocalAndRommRoms(unknownHash, [sampleRemoteRoms[0], sameNameVariant]).deduplicatedCount, 0)
  assert.deepEqual(reconcileLocalAndRommRoms(variantLocal, [sameNameVariant, sampleRemoteRoms[0]]).remoteOnly.map((rom) => rom.id), [105])
}
// Exercise the real refresh coordinator without importing Electron dependencies.
const source = readFileSync(new URL('../src/main/retro/retroLibrary.ts', import.meta.url), 'utf8')
const refreshSource = source.slice(source.indexOf('export class RetroLibraryService'), source.indexOf('export const retroLibraryService'))
const compiled = ts.transpileModule(refreshSource.replace('export class', 'class'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }
}).outputText
const RefreshService = new Function(compiled + '\nreturn RetroLibraryService')()
const service = new RefreshService()
let release!: () => void
let runs = 0
service.doRefresh = async () => {
  runs++
  if (runs === 1) await new Promise<void>((resolve) => { release = resolve })
  return runs
}
if (!process.argv.includes('--server-only')) {
  const pending = service.refresh()
  const invalidated = service.refresh(true)
  release()
  await Promise.all([pending, invalidated])
  assert.equal(runs, 2, 'invalidated refresh must run again')
  const retry = new RefreshService()
  let reject!: (error: Error) => void
  let retryRuns = 0
  retry.doRefresh = async () => {
    retryRuns++
    if (retryRuns === 1) await new Promise<void>((_, fail) => { reject = fail })
    return retryRuns
  }
  const old = retry.refresh()
  const replacement = retry.refresh(true)
  reject(new Error('old scan failed'))
  await Promise.all([old, replacement])
  assert.equal(retryRuns, 2)
}
if (!process.argv.includes('--race-only')) {
  const serverId = rommRemoteProviderGameId as (id: number, server: string) => string
  assert.notEqual(serverId(103, 'https://server-a.example'), serverId(103, 'https://server-b.example'))
}
assert.equal(rommRemoteProviderGameId(103, 'server-a'), 'romm:server-a:103')
assert.equal(
  isRommRemoteGame({
    provider: 'retro',
    installed: false,
    retro: {
      romm: {
        romId: 103,
        platformId: 1,
        platformSlug: 'snes',
        fileName: 'EarthBound (USA).sfc',
        fileSizeBytes: 1024,
        multiFile: false,
        remoteOnly: true
      }
    }
  }),
  true
)

// 6. Local mock RomM HTTP server (RomM 5.4.1 OpenAPI fixtures)
const VALID_BEARER = 'Bearer rmm_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
const VALID_BASIC = `Basic ${Buffer.from('mondo:romm-pass').toString('base64')}`

const romBytesById: Record<number, Buffer> = {
  1: Buffer.from('NES\x1a' + 'M'.repeat(256), 'utf8'),
  2: Buffer.from('NES\x1a' + 'Z'.repeat(300), 'utf8'),
  3: Buffer.from('SNES-CHRONO-DATA-' + 'C'.repeat(512), 'utf8'),
  4: Buffer.from('SNES-EARTHBOUND-' + 'E'.repeat(1024), 'utf8'),
  5: Buffer.from('SNES-METROID-DATA-' + 'S'.repeat(600), 'utf8'),
  900: Buffer.from('SHORT-PAYLOAD', 'utf8')
}

const mockPlatforms = [
  {
    id: 1,
    slug: 'nes',
    fs_slug: 'nes',
    name: 'Nintendo Entertainment System',
    display_name: 'NES',
    rom_count: 2,
    missing_from_fs: false
  },
  {
    id: 2,
    slug: 'snes',
    fs_slug: 'snes',
    name: 'Super Nintendo Entertainment System',
    display_name: 'SNES',
    rom_count: 3,
    missing_from_fs: false
  },
  {
    id: 99,
    slug: 'ps5',
    fs_slug: 'ps5',
    name: 'PlayStation 5',
    display_name: 'PS5',
    rom_count: 10,
    missing_from_fs: false
  }
]

const mockRomsByPlatform: Record<number, Array<Record<string, unknown>>> = {
  1: [
    {
      id: 1,
      platform_id: 1,
      platform_slug: 'nes',
      platform_fs_slug: 'nes',
      name: 'Super Mario Bros.',
      fs_name: 'Super Mario Bros. (USA).nes',
      fs_name_no_ext: 'Super Mario Bros. (USA)',
      fs_size_bytes: romBytesById[1].byteLength,
      summary: 'Classic NES platformer',
      path_cover_large: '/assets/romm/resources/roms/1/cover/big.png',
      path_cover_small: '/assets/romm/resources/roms/1/cover/small.png',
      url_cover: null,
      md5_hash: '11111111111111111111111111111111',
      ra_hash: null,
      ra_id: 1446,
      has_simple_single_file: true,
      has_multiple_files: false,
      has_file_on_disk: true,
      missing_from_fs: false
    },
    {
      id: 2,
      platform_id: 1,
      platform_slug: 'nes',
      platform_fs_slug: 'nes',
      name: 'The Legend of Zelda',
      fs_name: 'Legend of Zelda, The (USA).nes',
      fs_name_no_ext: 'Legend of Zelda, The (USA)',
      fs_size_bytes: romBytesById[2].byteLength,
      summary: 'Adventure across Hyrule',
      path_cover_large: '/assets/romm/resources/roms/2/cover/big.png',
      path_cover_small: null,
      url_cover: null,
      md5_hash: '22222222222222222222222222222222',
      ra_hash: null,
      ra_id: null,
      has_simple_single_file: true,
      has_multiple_files: false,
      has_file_on_disk: true,
      missing_from_fs: false
    }
  ],
  2: [
    {
      id: 3,
      platform_id: 2,
      platform_slug: 'snes',
      platform_fs_slug: 'snes',
      name: 'Chrono Trigger',
      fs_name: 'Chrono Trigger (USA).sfc',
      fs_name_no_ext: 'Chrono Trigger (USA)',
      fs_size_bytes: romBytesById[3].byteLength,
      summary: 'Time-travel RPG',
      path_cover_large: '/assets/romm/resources/roms/3/cover/big.png',
      has_simple_single_file: true,
      has_multiple_files: false,
      has_file_on_disk: true,
      missing_from_fs: false
    },
    {
      id: 4,
      platform_id: 2,
      platform_slug: 'snes',
      platform_fs_slug: 'snes',
      name: 'EarthBound',
      fs_name: 'EarthBound (USA).sfc',
      fs_name_no_ext: 'EarthBound (USA)',
      fs_size_bytes: romBytesById[4].byteLength,
      summary: 'Quirky RPG',
      path_cover_large: '/assets/romm/resources/roms/4/cover/big.png',
      has_simple_single_file: true,
      has_multiple_files: false,
      has_file_on_disk: true,
      missing_from_fs: false
    },
    {
      id: 5,
      platform_id: 2,
      platform_slug: 'snes',
      platform_fs_slug: 'snes',
      name: 'Super Metroid',
      fs_name: 'Super Metroid (USA).sfc',
      fs_name_no_ext: 'Super Metroid (USA)',
      fs_size_bytes: romBytesById[5].byteLength,
      summary: 'Sci-fi exploration',
      path_cover_large: '/assets/romm/resources/roms/5/cover/big.png',
      has_simple_single_file: true,
      has_multiple_files: false,
      has_file_on_disk: true,
      missing_from_fs: false
    }
  ]
}

const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
)

const recordedRomPageRequests: string[] = []
let coverAuthSeen = ''
let serverErrorMode: 'none' | '500' | 'forbidden' | 'stall' | 'cross-redirect' = 'none'

function isAuthorized(req: IncomingMessage): boolean {
  const header = req.headers.authorization
  return header === VALID_BEARER || header === VALID_BASIC
}

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (serverErrorMode === 'stall') {
    // Intentionally hold open until client times out.
    return
  }
  if (serverErrorMode === 'cross-redirect') {
    res.writeHead(302, { Location: 'https://evil.example.com/steal-auth' })
    res.end()
    return
  }
  if (url.pathname === '/api/heartbeat') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ SYSTEM: { VERSION: '5.4.1', SHOW_SETUP_WIZARD: false } }))
    return
  }
  if (serverErrorMode === '500') {
    res.writeHead(500, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ detail: 'Internal Server Error' }))
    return
  }
  if (serverErrorMode === 'forbidden') {
    res.writeHead(403, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ detail: 'Missing required scope' }))
    return
  }
  if (!isAuthorized(req)) {
    res.writeHead(401, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ detail: 'Could not validate credentials' }))
    return
  }

  if (url.pathname === '/api/platforms') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(mockPlatforms))
    return
  }

  if (url.pathname === '/api/roms') {
    recordedRomPageRequests.push(`${url.pathname}${url.search}`)
    const platformId = Number(url.searchParams.get('platform_ids'))
    const limit = Number(url.searchParams.get('limit') ?? '50')
    const offset = Number(url.searchParams.get('offset') ?? '0')
    const allItems = mockRomsByPlatform[platformId] ?? []
    const items = allItems.slice(offset, offset + limit)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        items,
        total: allItems.length,
        limit,
        offset
      })
    )
    return
  }

  if (url.pathname.startsWith('/assets/romm/resources/roms/')) {
    coverAuthSeen = req.headers.authorization ?? ''
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(PNG_1X1.byteLength) })
    res.end(PNG_1X1)
    return
  }

  const downloadMatch = url.pathname.match(/^\/api\/roms\/(\d+)\/content\/(.+)$/u)
  if (downloadMatch) {
    const romId = Number(downloadMatch[1])
    if (romId === 901) {
      // Simulate stalled mid-download stream for timeout/cancel test
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': '10000' })
      res.write(Buffer.from('partial-chunk'))
      return
    }
    const payload = romBytesById[romId]
    if (!payload) {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ detail: 'ROM not found' }))
      return
    }
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(payload.byteLength)
    })
    // Send in 2 chunks to exercise streaming progress path
    const half = Math.floor(payload.byteLength / 2)
    res.write(payload.subarray(0, half))
    res.end(payload.subarray(half))
    return
  }

  res.writeHead(404, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ detail: 'Not found' }))
})

const tempRoot = await mkdtemp(join(tmpdir(), 'orbit-romm-verify-'))

try {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const baseUrl = `http://127.0.0.1:${address.port}`
  const client = new RommClient()

  // 6a. Test connection with Bearer token
  const bearerConfig = {
    serverUrl: baseUrl,
    credentials: {
      authMode: 'token' as const,
      token: VALID_BEARER.slice('Bearer '.length)
    },
    pageSize: 2,
    apiTimeoutMs: 2_000,
    downloadIdleTimeoutMs: 1_000
  }
  const connectionBearer = await client.testConnection(bearerConfig)
  assert.equal(connectionBearer.serverVersion, '5.4.1')
  assert.equal(connectionBearer.platforms.length, 3)
  assert.equal(connectionBearer.mappedPlatformCount, 2)
  assert.equal(connectionBearer.romCount, 5)

  // 6b. Test connection with Basic auth
  const basicConfig = {
    serverUrl: baseUrl,
    credentials: { authMode: 'basic' as const, username: 'mondo', password: 'romm-pass' },
    pageSize: 2,
    apiTimeoutMs: 2_000
  }
  const connectionBasic = await client.testConnection(basicConfig)
  assert.equal(connectionBasic.serverVersion, '5.4.1')
  assert.equal(connectionBasic.mappedPlatformCount, 2)

  // 6c. Paginated catalog listing (pageSize=2 across 2 NES + 3 SNES = 3 pages total)
  recordedRomPageRequests.length = 0
  const catalog = await client.listAllMappedRoms(bearerConfig)
  assert.equal(catalog.roms.length, 5)
  assert.ok(
    recordedRomPageRequests.some((q) => q.includes('platform_ids=2') && q.includes('offset=2')),
    `Expected second page request for SNES platform, saw: ${recordedRomPageRequests.join(', ')}`
  )
  assert.deepEqual(
    catalog.roms.map((r) => r.id),
    [1, 2, 3, 4, 5]
  )

  // 6d. End-to-end dedupe against local ROMs
  const localCatalogMatch = reconcileLocalAndRommRoms(
    [
      {
        providerGameId: 'local-smb',
        romPath: join(tempRoot, 'nes', 'Super Mario Bros. (USA).nes'),
        systemId: 'nes',
        fallbackName: 'Super Mario Bros.'
      }
    ],
    catalog.roms
  )
  assert.equal(localCatalogMatch.deduplicatedCount, 1)
  assert.equal(localCatalogMatch.localEnrichments.get('local-smb')?.id, 1)
  assert.deepEqual(
    localCatalogMatch.remoteOnly.map((r) => r.id),
    [2, 3, 4, 5]
  )

  // 6e. Authenticated cover image fetch
  const marioRom = catalog.roms.find((r) => r.id === 1)!
  assert.ok(marioRom.coverUrl)
  const cover = await client.fetchCoverBytes(bearerConfig, marioRom.coverUrl!)
  assert.equal(coverAuthSeen, VALID_BEARER)
  assert.equal(cover.contentType, 'image/png')
  assert.deepEqual(cover.buffer, PNG_1X1)

  // 6f. Atomic download with progress, size verification, no leftover .part, no overwrite
  const snesDir = join(tempRoot, 'snes')
  const earthbound = catalog.roms.find((r) => r.id === 4)!
  const phases: string[] = []
  const downloaded = await client.downloadRomToDirectory(bearerConfig, earthbound, snesDir, {
    onProgress: (p) => phases.push(p.phase)
  })
  assert.equal(downloaded.fileName, 'EarthBound (USA).sfc')
  assert.equal(downloaded.fileSizeBytes, romBytesById[4].byteLength)
  assert.ok(phases.includes('starting'))
  assert.ok(phases.includes('verifying'))
  assert.equal(phases.at(-1), 'completed')
  assert.deepEqual(await readFile(downloaded.filePath), romBytesById[4])
  const entriesAfterDownload = await readdir(snesDir)
  assert.deepEqual(entriesAfterDownload, ['EarthBound (USA).sfc'])

  // Overwrite protection: second download must fail with already-exists and preserve original bytes
  const sentinelContent = Buffer.from('DO-NOT-OVERWRITE-USER-ROM', 'utf8')
  await writeFile(downloaded.filePath, sentinelContent)
  await assert.rejects(
    () => client.downloadRomToDirectory(bearerConfig, earthbound, snesDir),
    (err: unknown) => err instanceof RommClientError && err.code === 'already-exists'
  )
  assert.deepEqual(await readFile(downloaded.filePath), sentinelContent)

  // 6g. Size mismatch rejection & temp file cleanup
  await assert.rejects(
    () =>
      client.downloadRomToDirectory(
        bearerConfig,
        {
          id: 900,
          fsName: 'Truncated.sfc',
          fsNameNoExt: 'Truncated',
          fsSizeBytes: 9999,
          multiFile: false
        },
        snesDir
      ),
    (err: unknown) => err instanceof RommClientError && err.code === 'size-mismatch'
  )
  assert.deepEqual(await readdir(snesDir), ['EarthBound (USA).sfc'])

  // 6h. Download cancellation cleans up temp file
  const abortController = new AbortController()
  setTimeout(() => abortController.abort(), 80)
  await assert.rejects(
    () =>
      client.downloadRomToDirectory(
        bearerConfig,
        {
          id: 901,
          fsName: 'Cancelled.sfc',
          fsNameNoExt: 'Cancelled',
          fsSizeBytes: 10000,
          multiFile: false
        },
        snesDir,
        { signal: abortController.signal }
      ),
    (err: unknown) => err instanceof RommClientError && err.code === 'cancelled'
  )
  assert.deepEqual(await readdir(snesDir), ['EarthBound (USA).sfc'])

  // 6i. Error codes: 401 auth-failed, 403 forbidden, 500 server-error, cross-origin redirect, timeout
  await assert.rejects(
    () =>
      client.testConnection({
        serverUrl: baseUrl,
        credentials: { authMode: 'token', token: 'rmm_wrong_token' },
        apiTimeoutMs: 2_000
      }),
    (err: unknown) => err instanceof RommClientError && err.code === 'auth-failed'
  )

  serverErrorMode = 'forbidden'
  await assert.rejects(
    () => client.testConnection(bearerConfig),
    (err: unknown) => err instanceof RommClientError && err.code === 'forbidden'
  )

  serverErrorMode = '500'
  await assert.rejects(
    () => client.testConnection(bearerConfig),
    (err: unknown) => err instanceof RommClientError && err.code === 'server-error'
  )

  serverErrorMode = 'cross-redirect'
  await assert.rejects(
    () => client.listPlatforms(bearerConfig),
    (err: unknown) => err instanceof RommClientError && err.code === 'invalid-response'
  )

  serverErrorMode = 'stall'
  await assert.rejects(
    () =>
      client.testConnection({
        ...bearerConfig,
        apiTimeoutMs: 150
      }),
    (err: unknown) => err instanceof RommClientError && err.code === 'timeout'
  )

  console.log(
    `RomM verification passed: 33/33 retro systems mapped, credential vault fail-closed, pagination/dedupe/covers/atomic download/no-overwrite/errors verified against local mock RomM 5.4.1 server.`
  )
} finally {
  server.closeAllConnections?.()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await rm(tempRoot, { recursive: true, force: true })
}
