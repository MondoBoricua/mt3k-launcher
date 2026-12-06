/**
 * Pure policy verification for Xbox Cloud Gaming (xCloud) and Moonlight streaming.
 * Runs in pure Node without Electron or network access.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import type { LibraryGame, XCloudCatalogGame } from '../src/shared/ipc.ts'
import {
  XCLOUD_SIGL_ID,
  buildXCloudDisplayCatalogUrl,
  buildXCloudSiglUrl,
  createXCloudGameUrl,
  isAllowedXCloudLaunchTarget,
  matchLibraryGamesWithXCloud,
  normalizeXCloudProductId,
  parseXCloudDisplayCatalogProducts,
  parseXCloudSiglIds,
  xCloudCatalogLocaleParams,
  xCloudGameSlug
} from '../src/shared/xcloud.ts'
import {
  MOONLIGHT_DOWNLOAD_URL,
  MOONLIGHT_OFFICIAL_URL,
  classifyMoonlightCliError,
  isMoonlightSupportedPlatform,
  isMoonlightUnknownCsvOptionError,
  isValidMoonlightAppName,
  moonlightListArguments,
  moonlightProviderGameId,
  moonlightStreamArguments,
  normalizeMoonlightHost,
  normalizeMoonlightHosts,
  parseMoonlightListOutput
} from '../src/shared/moonlight.ts'
import { gameTrackingMethodsForProvider } from '../src/shared/gameTracking.ts'
import { isLosslessScalingEligibleGame } from '../src/shared/losslessScalingPolicy.ts'
import { isFsr4LiteEligibleGame } from '../src/shared/fsr4LitePolicy.ts'

// --- 1. xCloud locale, URL construction & strict allowlist ---
assert.equal(XCLOUD_SIGL_ID, '29a81209-df6f-41fd-a528-2ae6b91f719c')

assert.deepEqual(xCloudCatalogLocaleParams('en'), {
  language: 'en',
  locale: 'en-US',
  market: 'US',
  fallbackMarket: 'US',
  languagesParam: 'en-US'
})
assert.deepEqual(xCloudCatalogLocaleParams('es'), {
  language: 'es',
  locale: 'es-ES',
  market: 'ES',
  fallbackMarket: 'US',
  languagesParam: 'es-ES,en-US'
})
assert.deepEqual(xCloudCatalogLocaleParams('de'), {
  language: 'de',
  locale: 'de-DE',
  market: 'DE',
  fallbackMarket: 'US',
  languagesParam: 'de-DE,en-US'
})
// Russian market returns 0 cloud IDs on catalog.gamepass.com, so market falls back to US while keeping ru-RU titles.
assert.deepEqual(xCloudCatalogLocaleParams('ru'), {
  language: 'ru',
  locale: 'ru-RU',
  market: 'US',
  fallbackMarket: 'US',
  languagesParam: 'ru-RU,en-US'
})

assert.equal(
  buildXCloudSiglUrl('es'),
  'https://catalog.gamepass.com/sigls/v2?id=29a81209-df6f-41fd-a528-2ae6b91f719c&language=es-es&market=ES'
)
assert.equal(
  buildXCloudDisplayCatalogUrl(['9p8lr42ptrgj', '9P8LR42PTRGJ', 'bad', '9NGLST31DG26'], 'de'),
  'https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=9P8LR42PTRGJ%2C9NGLST31DG26&market=DE&languages=de-DE%2Cen-US'
)

assert.equal(normalizeXCloudProductId(' 9p8lr42ptrgj '), '9P8LR42PTRGJ')
assert.equal(normalizeXCloudProductId('not-an-id'), undefined)
assert.equal(xCloudGameSlug('A Game About Digging A Hole™'), 'a-game-about-digging-a-hole')
assert.equal(xCloudGameSlug('Pokémon™: Café ReMix'), 'pokemon-cafe-remix')
assert.equal(xCloudGameSlug('!!!'), 'game')

const launchUrlEs = createXCloudGameUrl('9p8lr42ptrgj', '33 Immortals', 'es')
assert.equal(launchUrlEs, 'https://www.xbox.com/es-ES/play/games/33-immortals/9P8LR42PTRGJ')
assert.equal(isAllowedXCloudLaunchTarget(launchUrlEs), true)
assert.equal(
  isAllowedXCloudLaunchTarget('https://play.xbox.com/en-US/play/games/halo/9P8LR42PTRGJ'),
  true
)
assert.equal(isAllowedXCloudLaunchTarget('http://www.xbox.com/en-US/play/games/a/9P8LR42PTRGJ'), false)
assert.equal(isAllowedXCloudLaunchTarget('https://evil.example/en-US/play/games/a/9P8LR42PTRGJ'), false)
assert.equal(isAllowedXCloudLaunchTarget('https://www.xbox.com/en-US/store/9P8LR42PTRGJ'), false)
assert.equal(isAllowedXCloudLaunchTarget('javascript:alert(1)'), false)

// --- 2. xCloud SIGL & DisplayCatalog parsing ---
const siglIds = parseXCloudSiglIds([
  { siglId: XCLOUD_SIGL_ID, title: 'All games' },
  { id: '9p8lr42ptrgj' },
  { id: '9P8LR42PTRGJ' },
  { id: 'invalid' },
  { id: '9NGLST31DG26' }
])
assert.deepEqual(siglIds, ['9P8LR42PTRGJ', '9NGLST31DG26'])
assert.throws(() => parseXCloudSiglIds({ not: 'an array' }))

const parsedProducts = parseXCloudDisplayCatalogProducts(
  {
    Products: [
      {
        ProductId: '9P8LR42PTRGJ',
        Properties: { Categories: ['Action & adventure', 'Roguelike'] },
        LocalizedProperties: [
          {
            ProductTitle: '33 Immortals',
            DeveloperName: 'Thunder Lotus',
            PublisherName: 'Thunder Lotus',
            ShortDescription: 'Co-op action roguelike.',
            Images: [
              { ImagePurpose: 'BoxArt', Width: 1080, Height: 1080, Uri: '//store-images.s-microsoft.com/box.jpg' },
              { ImagePurpose: 'Poster', Width: 720, Height: 1080, Uri: '//store-images.s-microsoft.com/poster.jpg' },
              { ImagePurpose: 'SuperHeroArt', Width: 1920, Height: 1080, Uri: 'https://store-images.s-microsoft.com/hero.jpg' }
            ]
          }
        ]
      },
      {
        ProductId: '9NGLST31DG26',
        Properties: { Category: 'Simulation' },
        LocalizedProperties: [
          {
            ProductTitle: 'A Game About Digging A Hole™',
            Images: [
              { ImagePurpose: 'BoxArt', Width: 2160, Height: 2160, Uri: '//store-images.s-microsoft.com/box2.jpg' }
            ]
          }
        ]
      }
    ]
  },
  new Set(['9P8LR42PTRGJ', '9NGLST31DG26'])
)
assert.equal(parsedProducts.length, 2)
assert.equal(parsedProducts[0].boxArtUrl, 'https://store-images.s-microsoft.com/poster.jpg')
assert.equal(parsedProducts[0].heroArtUrl, 'https://store-images.s-microsoft.com/hero.jpg')
assert.deepEqual(parsedProducts[0].genres, ['Action & adventure', 'Roguelike'])
assert.equal(parsedProducts[1].boxArtUrl, 'https://store-images.s-microsoft.com/box2.jpg')

// --- 3. xCloud library matching ---
function makeGame(partial: Partial<LibraryGame> & Pick<LibraryGame, 'id' | 'provider' | 'providerGameId' | 'name'>): LibraryGame {
  return {
    metadata: {},
    metadataRevision: 0,
    installed: false,
    addedAt: 1,
    updatedAt: 1,
    ...partial
  }
}

const catalogSample: XCloudCatalogGame[] = [
  ...parsedProducts,
  { productId: '9DUPLICATE01', title: 'Duplicate Edition', slug: 'duplicate-edition' },
  { productId: '9DUPLICATE02', title: 'Duplicate Edition', slug: 'duplicate-edition' }
]
const librarySample: LibraryGame[] = [
  makeGame({ id: 'xbox:9P8LR42PTRGJ', provider: 'xbox', providerGameId: '9P8LR42PTRGJ', name: '33 Immortals (PC)' }),
  makeGame({ id: 'steam:1234', provider: 'steam', providerGameId: '1234', name: 'A Game About Digging A Hole' }),
  makeGame({ id: 'steam:5678', provider: 'steam', providerGameId: '5678', name: 'Duplicate Edition' }),
  makeGame({ id: 'moonlight:pc-33', provider: 'moonlight', providerGameId: 'pc-33', name: '33 Immortals' })
]
const matches = matchLibraryGamesWithXCloud(librarySample, catalogSample)
assert.equal(matches.length, 2, 'ProductId match + unambiguous title match; ambiguous and moonlight excluded')
assert.equal(matches[0].gameId, 'xbox:9P8LR42PTRGJ')
assert.equal(matches[0].matchReason, 'product-id')
assert.equal(matches[1].gameId, 'steam:1234')
assert.equal(matches[1].matchReason, 'title')

// --- 4. Moonlight host validation, CLI args, parsing & error classification ---
assert.equal(MOONLIGHT_OFFICIAL_URL, 'https://moonlight-stream.org/')
assert.equal(MOONLIGHT_DOWNLOAD_URL, 'https://github.com/moonlight-stream/moonlight-qt/releases')
assert.equal(isMoonlightSupportedPlatform('win32'), true)
assert.equal(isMoonlightSupportedPlatform('darwin'), false)
assert.equal(isMoonlightSupportedPlatform('linux'), false)

assert.equal(normalizeMoonlightHost(' 192.168.1.50 '), '192.168.1.50')
assert.equal(normalizeMoonlightHost('gaming-pc.local'), 'gaming-pc.local')
assert.equal(normalizeMoonlightHost('[fe80::1]:47989'), '[fe80::1]:47989')
assert.equal(normalizeMoonlightHost('--evil-flag'), undefined)
assert.equal(normalizeMoonlightHost('host with spaces'), undefined)
assert.equal(normalizeMoonlightHost('host;calc.exe'), undefined)
assert.equal(normalizeMoonlightHost(''), undefined)
assert.deepEqual(
  normalizeMoonlightHosts(['Gaming-PC', 'gaming-pc', '192.168.1.10', '--bad']),
  ['Gaming-PC', '192.168.1.10']
)

assert.equal(isValidMoonlightAppName('Steam Big Picture'), true)
assert.equal(isValidMoonlightAppName(''), false)
assert.equal(isValidMoonlightAppName('Bad\nName'), false)

assert.deepEqual(moonlightListArguments('192.168.1.50', true), ['list', '--csv', '192.168.1.50'])
assert.deepEqual(moonlightListArguments('192.168.1.50', false), ['list', '192.168.1.50'])
assert.deepEqual(
  moonlightStreamArguments('gaming-pc', 'Steam Big Picture'),
  ['stream', 'gaming-pc', 'Steam Big Picture']
)
assert.notEqual(
  moonlightProviderGameId('pc-a', 'Steam'),
  moonlightProviderGameId('pc-b', 'Steam')
)

const csvStdout = [
  'Name, ID, HDR Support, App Collection Game, Hidden, Direct Launch, Boxart URL',
  '"Desktop",1001,true,false,false,false,"file:///C:/cache/desktop.png"',
  '"Cyberpunk 2077, Phantom Liberty",2002,true,false,false,false,"https://cdn.example/cp2077.jpg"',
  '"Hidden Tool",3003,false,false,true,false,""',
  '"Steam",4004,false,true,false,false,""'
].join('\r\n')
const parsedCsv = parseMoonlightListOutput(csvStdout)
assert.equal(parsedCsv.length, 3, 'Hidden app is excluded')
assert.deepEqual(parsedCsv[0], {
  name: 'Desktop',
  appId: 1001,
  hdrSupported: true,
  hidden: false,
  boxArtUrl: undefined
})
assert.deepEqual(parsedCsv[1], {
  name: 'Cyberpunk 2077, Phantom Liberty',
  appId: 2002,
  hdrSupported: true,
  hidden: false,
  boxArtUrl: 'https://cdn.example/cp2077.jpg'
})

const plainStdout = 'Establishing connection to PC...\nLoading app list...\nDesktop\nSteam\nSteam\n'
assert.deepEqual(parseMoonlightListOutput(plainStdout), [{ name: 'Desktop' }, { name: 'Steam' }])

assert.equal(isMoonlightUnknownCsvOptionError('Unknown options: csv'), true)
assert.equal(isMoonlightUnknownCsvOptionError('Failed to connect to host'), false)
assert.equal(
  classifyMoonlightCliError('Computer PC has not been paired. Please open Moonlight to pair before retrieving games list.'),
  'not-paired'
)
assert.equal(classifyMoonlightCliError('Failed to connect to 192.168.1.50'), 'unreachable')
assert.equal(classifyMoonlightCliError('', true), 'unreachable')
assert.equal(classifyMoonlightCliError('Unexpected error'), 'cli-error')

// --- 5. Provider tracking & local-feature exclusion ---
assert.deepEqual(gameTrackingMethodsForProvider('moonlight'), ['process-tree', 'executable'])
assert.equal(isLosslessScalingEligibleGame({ provider: 'moonlight', installed: true }), false)
assert.equal(isFsr4LiteEligibleGame({ provider: 'moonlight', installed: true }), false)

// --- 6. Defaults check in settingsStore.ts ---
const settingsSource = readFileSync('src/main/settingsStore.ts', 'utf8')
assert.match(settingsSource, /xCloudEnabled:\s*false/)
assert.match(settingsSource, /moonlightEnabled:\s*false/)
assert.match(settingsSource, /moonlightHosts:\s*\[\]/)

console.log(
  'Cloud & streaming: xCloud SIGL/DisplayCatalog/URL/matching, Moonlight CLI/CSV/host validation, platform gates, provider tracking and off-by-default checks passed.'
)

execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/verify-moonlight-refresh.ts'], { stdio: 'inherit' })
