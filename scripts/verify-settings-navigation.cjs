// Run after npm run build: electron scripts/verify-settings-navigation.cjs
// Uses the real SettingsView with local API fixtures; never loads the main app or user data.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createRequire } = require('node:module')
const prepareOnly = process.argv.includes('--prepare-only')
const { app, BrowserWindow } = prepareOnly ? {} : require('electron')
const { build } = createRequire(require.resolve('vite'))('esbuild')

const root = path.resolve(__dirname, '..')
const communityMode = process.argv.includes('--community')
const output = path.join(root, '.codex-qa',
  communityMode ? 'settings-community' : process.argv.includes('--mt3k-theme') ? 'mt3k-theme' : 'settings-navigation')
const experienceOnly = process.argv.includes('--experience-only')
const viewsOnly = process.argv.includes('--views-only')
const textScaleMode = viewsOnly || process.argv.includes('--text-scale')
const backgroundMotionPlusMode = process.argv.includes('--background-motion-plus')
const premiumAppearanceMode = process.argv.includes('--premium-appearance')
const uninstalledColorsMode = process.argv.includes('--uninstalled-colors')
const cuadroHomeMode = process.argv.includes('--cuadro-home')
const orbitHomeMode = process.argv.includes('--orbit-home')
const pulseHomeMode = process.argv.includes('--pulse-home')
if (!prepareOnly) {
  app.setPath('userData', path.join(output, 'profile'))
  app.commandLine.appendSwitch('disable-renderer-backgrounding')
}

const fixture = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { SettingsView } from '@renderer/views/Settings/SettingsView'
import { useGamepadNavigation } from '@renderer/hooks/useGamepadNavigation'
import { usePreferencesStore } from '@renderer/state/preferencesStore'
import { useSettingsNavigationStore } from '@renderer/state/settingsNavigationStore'
import { useNavigationStore } from '@renderer/state/navigationStore'
import { focusElement, getFocusableElements, moveFocus } from '@renderer/lib/spatialNavigation'
import { pushBackHandler } from '@renderer/lib/backHandlerStack'
import { applyTextScale, readCachedTextScale, flushTextScaleSave } from '@renderer/lib/textScalePreference'
import { TopBar } from '@renderer/components/TopBar'
import { HomeView } from '@renderer/views/Home/HomeView'
import { LibraryView } from '@renderer/views/Library/LibraryView'
import { StoreView } from '@renderer/views/Store/StoreView'
import { ApplicationsView } from '@renderer/views/Applications/ApplicationsView'
import { FriendsView } from '@renderer/views/Friends/FriendsView'
import { useStoreStore } from '@renderer/state/storeStore'
import { GameDetailPanel } from '@renderer/components/GameDetailPanel'
import { NotificationCenter } from '@renderer/components/NotificationCenter'
import { useNotificationStore } from '@renderer/state/notificationStore'
import { useLibraryStore } from '@renderer/state/libraryStore'
import { useOrbitPlusStore } from '@renderer/state/orbitPlusStore'
import { OnboardingWelcome } from '@renderer/views/Onboarding/OnboardingWelcome'

const errors = []
const focusEvents = []
document.addEventListener('focusin', event => focusEvents.push(event.target))
const pad = { id: 'Xbox Controller', index: 0, connected: true, mapping: 'standard', buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })), axes: [0, 0, 0, 0] }
Object.defineProperty(navigator, 'getGamepads', { value: () => [pad] })
Object.defineProperty(document, 'hasFocus', { value: () => true })
window.addEventListener('error', (event) => errors.push(event.message))
window.addEventListener('unhandledrejection', (event) => errors.push(String(event.reason)))
const calls = []
let failTextSave = false
let pulseArtworkEnabled = false
const apiListeners = new Map()
const savedScales = []
let settings = { ...usePreferencesStore.getState(), language: 'de', storeRegion: 'de', steamGridDbApiKey: '', rawgApiKey: '', backgroundTrailers: false, gameTitleMusic: false }
const emptyLibrary = { games: [], providerGames: [], excludedGames: [], recentGameIds: [], loadedAt: 0, isLoadingMetadata: false }
const friendsSnapshot = {
  friends: [
    { id: 'steam:qa-1', provider: 'steam', providerUserId: 'qa-1', displayName: 'Player One', presence: 'online', activity: 'Adventure' },
    { id: 'discord:qa-2', provider: 'discord', providerUserId: 'qa-2', displayName: 'Player Two', presence: 'offline' }
  ],
  providers: Object.fromEntries(['steam', 'discord', 'epic', 'xbox'].map(provider => [provider, {
    provider, state: provider === 'steam' || provider === 'discord' ? 'ready' : 'not-connected',
    friendCount: provider === 'steam' || provider === 'discord' ? 1 : 0, onlineCount: provider === 'steam' ? 1 : 0
  }])),
  updatedAt: Date.now(), isRefreshing: false
}
const applicationsSnapshot = {
  applications: [
    { id: 'launcher:steam', name: 'Steam', category: 'launcher', target: 'native', available: true },
    { id: 'launcher:epic', name: 'Epic Games', category: 'launcher', target: 'native', available: true },
    { id: 'qa:media', name: 'Media', category: 'media', target: 'web', available: true },
    { id: 'qa:standard', name: 'Utilities', category: 'standard', target: 'native', available: true }
  ], scannedAt: Date.now(), platform: 'windows'
}
const responses = {
  'applications.get': applicationsSnapshot,
  'applications.refresh': applicationsSnapshot,
  'friends.get': friendsSnapshot,
  'friends.refresh': friendsSnapshot,
  'app.getVersion': '0.1.3',
  'app.getLogPath': 'C:/Users/test/AppData/Roaming/ORBIT/logs/mt3k-launcher.log',
  'app.openLogFolder': true,
  'game.resolveTrailer': null, 'game.resolveTitleMusic': null, 'game.resolveAchievements': null,
  'store.search': { products: [] },
  'downloads.get': { revision: 0, checkedAt: 0, updatedAt: 0, activities: [] },
  'system.status.get': { platform: 'windows', state: 'ready', checkedAt: 0, battery: { present: false, charging: false, powerSource: 'ac' }, network: { connected: false, type: 'unknown' }, bluetooth: { available: false, enabled: false } },
  'retroAchievements.credentials.get': { configured: false },
  'romm.getStatus': {
    enabled: false,
    state: 'disabled',
    credentialStatus: { configured: false, secureStorageAvailable: true },
    platformCount: 0,
    mappedPlatformCount: 0,
    romCount: 0,
    remoteOnlyCount: 0,
    deduplicatedCount: 0
  },
  'launchProfiles.pending': null,
  'performanceProfiles.status': {
    supported: true,
    detection: {
      context: 'handheld',
      displayMode: 'handheld',
      egpuDetected: false,
      egpuReason: 'none',
      adapters: ['AMD Radeon 890M Graphics']
    },
    rtssInstalled: false,
    rtssPath: null,
    rtssReloadSupported: false,
    powerOverlaySupported: true,
    currentPowerOverlay: 'balanced',
    powerConflict: {
      detected: false,
      managers: [],
      activeSchemeGuid: '381b4222-f694-41f0-9685-ff5bb260df2e',
      activeSchemeName: 'Balanced',
      nonBalancedPlan: false
    }
  },
  'losslessScaling.status': { supported: true, state: 'missing', source: 'none' },
  'fsr4Lite.status': { supported: true, device: { support: 'supported', gpuNames: ['AMD Radeon 890M'], egpuNote: false, primaryGpu: 'AMD Radeon 890M' }, fsrSource: 'missing', optiBuild: null },
  'xcloud.getCatalog': { enabled: false, state: 'disabled', games: [], matches: [], catalogSize: 0, locale: 'de-DE', market: 'DE' },
  'xcloud.refreshCatalog': { enabled: true, state: 'ready', games: [], matches: [], catalogSize: 0, locale: 'de-DE', market: 'DE' },
  'moonlight.getStatus': { supported: true, enabled: false, installed: false, hosts: [], appCount: 0, checkedAt: 0 },
  'moonlight.refresh': { supported: true, enabled: true, installed: false, hosts: [], appCount: 0, checkedAt: 0 },
  'settings.getSaveBackupDirectory': { configuredPath: undefined, effectivePath: 'C:\\Users\\test\\AppData\\Roaming\\ORBIT\\save-backups', isDefault: true },
  'steam.credentials.get': { configured: false },
  'playstation.refreshRemotePlayStatus': { apps: [], selectedApp: null },
  'image.getTokenStatus': { state: 'missing', checkedAt: 0 },
  'library.refresh': emptyLibrary,
  'system.checkUpdates': { platform: 'windows', state: 'ready', windowsUpdates: [], graphicsDriverUpdates: [], graphicsAdapters: [], errors: {}, checkedAt: 0 },
  'hardwareControl.getStatus': { state: 'disabled', connectedControllers: 0 },
  'backgroundService.getStatus': { state: 'running', backgroundModeAvailable: true, startWithWindows: false }
  , 'profileAvatar.getCustom': null, 'startupVideo.get': null, 'homeWallpaper.get': null,
  'launcherMusic.getCustom': null, 'uiAudio.getCustom': {},
  'image.resolve': null, 'image.hasCustom': false, 'game.resolveCompletionTimes': null,
  'performance.getState': { enabled: false, active: false, rendererPerformanceMode: false, hibernateRendererVisuals: false, releaseRendererMemoryCache: false, launchPhase: 'idle', cacheReleaseGeneration: 0 }
}
function api(parts = []) {
  return new Proxy(() => {}, {
    get: (_, key) => key === 'then' ? undefined : api([...parts, key]),
    apply: (_, __, args) => {
      const name = parts.join('.')
      if (parts.at(-1).startsWith('on')) {
        if (!apiListeners.has(name)) apiListeners.set(name, new Set())
        const listeners = apiListeners.get(name)
        listeners.add(args[0])
        return () => listeners.delete(args[0])
      }
      calls.push(name)
      if (name === 'orbitPlus.get') return Promise.reject(new Error('First snapshot unavailable'))
      if (name === 'app.openExternal') {
        window.settingsQA.externalUrl = args[0]
        return Promise.resolve()
      }
      if (name === 'app.openLegalDocument') {
        window.settingsQA.document = args[0]
        return Promise.resolve(args[0] === 'notices')
      }
      if (name === 'settings.get') return Promise.resolve(settings)
      if (name === 'image.resolve' && pulseArtworkEnabled) {
        if (String(args[0]).startsWith('local:')) return Promise.resolve(null)
        const orientation = args[1] === 'vertical' ? 'vertical' : args[1] === 'logo' ? 'logo' : 'horizontal'
        const size = orientation === 'vertical' ? [300, 450] : orientation === 'logo' ? [640, 180] : [1280, 720]
        const label = orientation === 'vertical' ? 'POSTER' : orientation === 'logo' ? 'LOGO' : 'HERO'
        const seed = Number(String(args[0]).split('-')[1] ?? 0) + 1
        const hue = 218 + seed * 24
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + size[0] + '" height="' + size[1] + '">' +
          '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
          '<stop offset="0" stop-color="hsl(' + hue + ' 42% 22%)"/>' +
          '<stop offset="1" stop-color="hsl(' + (hue + 40) + ' 55% 10%)"/>' +
          '</linearGradient></defs>' +
          '<rect width="100%" height="100%" fill="url(#g)"/>' +
          '<circle cx="' + size[0] * 0.78 + '" cy="' + size[1] * 0.24 + '" r="' + Math.min(size[0], size[1]) * 0.24 + '" fill="none" stroke="#ff2d2d" stroke-width="6" opacity="0.8"/>' +
          '<path d="M0 ' + size[1] + ' L' + size[0] * 0.55 + ' 0 L' + size[0] * 0.75 + ' 0 L' + size[0] * 0.2 + ' ' + size[1] + ' Z" fill="#171930" opacity="0.55"/>' +
          '<text x="' + size[0] / 2 + '" y="' + size[1] * 0.56 + '" font-family="Arial, sans-serif" font-size="' + Math.min(size[0], size[1]) * 0.22 + '" font-weight="bold" fill="#ffffff" text-anchor="middle" opacity="0.85">' + seed + '</text>' +
          '<text x="' + size[0] / 2 + '" y="' + size[1] * 0.72 + '" font-family="Arial, sans-serif" font-size="' + Math.min(size[0], size[1]) * 0.09 + '" fill="#ff2d2d" text-anchor="middle" letter-spacing="6">' + label + '</text>' +
          '</svg>'
        return Promise.resolve({ url: 'data:image/svg+xml;utf8,' + encodeURIComponent(svg), contain: false, revision: 1 })
      }
      if (name === 'settings.set') {
        if ('textScale' in args[0]) {
          if (failTextSave) return Promise.reject(new Error('Test save failure'))
          savedScales.push(args[0].textScale)
        }
        settings = { ...settings, ...args[0] }; return Promise.resolve(settings)
      }
      if (name === 'uiAudio.clearCustom') return Promise.resolve()
      if (name in responses) return Promise.resolve(responses[name])
      errors.push('Unexpected API call: ' + name)
      return Promise.resolve(null)
    }
  })
}
window.api = api()
usePreferencesStore.setState({ language: 'de', textScale: 100, backgroundTrailers: false, gameTitleMusic: false })
applyTextScale(100)
useNavigationStore.setState({ mainView: 'settings' })
useSettingsNavigationStore.getState().setPage('experience')
let exited = 0
pushBackHandler(() => exited++)
const sampleGame = { id: 'local:text-size', provider: 'local', providerGameId: 'text-size', name: 'The Long Adventure: A Journey Beyond the Horizon', installed: true, addedAt: Date.now(), lastPlayed: Date.now(), playtimeMinutes: 147,
  local: { executablePath: 'C:/test/game.exe' }, metadata: { genres: ['Adventure', 'Role-playing'], developers: ['Example Studio'], summary: 'Explore a vast world, discover new places and experience an unforgettable adventure with your friends.' } }
const requestedFixture = new URLSearchParams(window.location.search).get('fixture')
if (requestedFixture === 'mt3k') {
  useLibraryStore.setState({ snapshot: { ...emptyLibrary, games: [{ ...sampleGame }] } })
  useNavigationStore.setState({ mainView: 'home' })
}
if (requestedFixture === 'cuadro') {
  sampleGame.metadata.completionTimes = {
    state: 'available', provider: 'howlongtobeat', mainStoryMinutes: 1_620,
    mainExtraMinutes: 2_460, completionistMinutes: 3_780, allStylesMinutes: 2_760,
    fetchedAt: Date.now()
  }
  responses['game.resolveAchievements'] = {
    gameId: sampleGame.id, provider: 'local', state: 'available', unlocked: 2, total: 4,
    fetchedAt: Date.now(), achievements: [
      { id: 'first-step', name: 'Der erste Schritt', unlocked: true, unlockedAt: Date.now() - 1_000 },
      { id: 'explorer', name: 'Weit gereist', unlocked: true, unlockedAt: Date.now() },
      { id: 'secret', name: 'Geheimes Kapitel', unlocked: false },
      { id: 'complete', name: 'Alles geschafft', unlocked: false }
    ]
  }
  usePreferencesStore.setState({ homeLayout: 'cuadro', showAchievements: true })
  document.documentElement.dataset.homeLayout = 'cuadro'
  useLibraryStore.setState({
    snapshot: {
      ...emptyLibrary,
      games: Array.from({ length: 8 }, (_, i) => ({ ...sampleGame, id: 'local:sample-' + i }))
    }
  })
  useNavigationStore.setState({ mainView: 'home' })
}
let renderView
function Fixture() {
  useGamepadNavigation()
  const [view, setView] = React.useState(['cuadro', 'mt3k'].includes(requestedFixture) ? 'home' : 'settings')
  renderView = setView
  const contents = <>{view !== 'onboarding' && <TopBar />}{view === 'settings' ? <SettingsView /> : view === 'home' ? <HomeView /> : view === 'library' ? <LibraryView /> : view === 'store' ? <StoreView /> : view === 'applications' ? <ApplicationsView /> : view === 'friends' ? <FriendsView /> : view === 'onboarding' ? <OnboardingWelcome onContinue={() => {}} /> : <GameDetailPanel game={sampleGame} />}<NotificationCenter /></>
  return requestedFixture === 'mt3k' ? <div className="relative h-screen w-screen overflow-hidden bg-base">{contents}</div> : contents
}
createRoot(document.getElementById('root')).render(<Fixture />)
window.settingsQA = {
  errors, calls,
  setLogFolderResult: (result) => { responses['app.openLogFolder'] = result },
  savedScales,
  setScale: (value) => usePreferencesStore.getState().setTextScale(value),
  flushScale: flushTextScaleSave,
  failTextSave: (fail) => { failTextSave = fail },
  cache: readCachedTextScale,
  hydrate: () => usePreferencesStore.getState().hydrate(),
  legacyScale: () => { delete settings.textScale },
  setCustomBackdrop: (url) => usePreferencesStore.setState({
    homeBackdropMode: url ? 'custom' : 'focus',
    customHomeWallpaper: url ? { kind: 'image', url } : undefined
  }),
  setLayout: (homeLayout) => { usePreferencesStore.setState({ homeLayout }); document.documentElement.dataset.homeLayout = homeLayout },
  setHomeBanners: (showHomeBanners) => usePreferencesStore.setState({ showHomeBanners }),
  setCardSize: (gameCardSize) => { usePreferencesStore.setState({ gameCardSize }); document.documentElement.dataset.cardSize = gameCardSize },
  setHomeInsights: () => {
    sampleGame.metadata.completionTimes = {
      state: 'available', provider: 'howlongtobeat', mainStoryMinutes: 1_620,
      mainExtraMinutes: 2_460, completionistMinutes: 3_780, allStylesMinutes: 2_760,
      fetchedAt: Date.now()
    }
    sampleGame.metadata.releaseDateText = '2024'
    sampleGame.metadata.criticScore = 88
    sampleGame.metadata.publishers = ['Example Publishing']
    responses['game.resolveAchievements'] = {
      gameId: sampleGame.id, provider: 'local', state: 'available', unlocked: 2, total: 4,
      fetchedAt: Date.now(),
      achievements: [
        { id: 'first-step', name: 'Der erste Schritt', unlocked: true, unlockedAt: Date.now() - 1_000 },
        { id: 'explorer', name: 'Weit gereist', unlocked: true, unlockedAt: Date.now() },
        { id: 'secret', name: 'Geheimes Kapitel', unlocked: false },
        { id: 'complete', name: 'Alles geschafft', unlocked: false }
      ]
    }
  },
  seedMt3kStore: () => {
    const snapshot = useStoreStore.getState().snapshot
    useStoreStore.setState({
      initialized: true,
      snapshot: {
        ...snapshot, updatedAt: Date.now(),
        products: ['Night Flight', 'Red Horizon', 'Deep Space', 'Silent Circuit'].map((name, i) => {
          const hue = 190 + i * 43
          const artwork = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="hsl(' + hue + ' 45% 18%)"/><circle cx="440" cy="130" r="106" fill="hsl(' + hue + ' 60% 45%)"/><path d="M0 360L190 160L330 315L480 220L640 360Z" fill="#111724"/></svg>')
          return {
            id: 'qa-store-' + i, name, recommendationScore: 10 - i, discoverEligible: true,
            artworkStatus: 'available', heroUrl: artwork, headerUrl: artwork,
            steamWishlisted: false, orbitWishlisted: false, offers: [], updatedAt: Date.now()
          }
        })
      }
    })
  },
  showEmptyHome: () => {
    useLibraryStore.setState({ snapshot: { ...emptyLibrary, loadedAt: Date.now() } })
    useNavigationStore.setState({ mainView: 'home' })
    renderView('home')
  },
  showView: (view) => {
    useLibraryStore.setState({ snapshot: { ...emptyLibrary, games: Array.from({ length: 8 }, (_, i) => ({ ...sampleGame, id: 'local:sample-' + i })) } })
    useNavigationStore.setState({ mainView: view === 'details' ? 'library' : view })
    renderView(view)
  },
  setPulseLibrary: (expanded = false) => {
    const pulseProviders = ['steam', 'steam', 'steam', 'epic', 'epic', 'gog', 'gog', 'local']
    if (expanded) pulseProviders.push('steam', 'epic', 'gog', 'steam', 'epic')
    useLibraryStore.setState({
      snapshot: {
        ...emptyLibrary,
        games: pulseProviders.map((provider, i) => ({
          ...sampleGame,
          id: provider + ':pulse-' + i,
          provider,
          providerGameId: 'pulse-' + i,
          name: 'Pulse Adventure ' + (i + 1) + ': ' + provider.toUpperCase() + ' Journey',
          playtimeMinutes: (i + 1) * 45,
          installed: true,
          lastPlayed: Date.now() - i * 3_600_000,
          lastPlayedTimestamp: Date.now() - i * 3_600_000
        }))
      }
    })
  },
  pulseArtworkEvent: (name, payload) => {
    for (const handler of apiListeners.get('image.' + name) ?? []) handler(payload)
  },
  setPulseArtwork: (enabled) => {
    pulseArtworkEnabled = Boolean(enabled)
  },
  showUninstalledLibrary: () => {
    useLibraryStore.setState({ snapshot: { ...emptyLibrary, games: Array.from({ length: 8 }, (_, i) => ({ ...sampleGame, id: 'local:uninstalled-' + i, installed: false })) } })
    useNavigationStore.setState({ mainView: 'library' })
    renderView('library')
  },
  setUninstalledColor: (color) => usePreferencesStore.getState().setUninstalledGameColor(color),
  notification: () => useNotificationStore.getState().push({ titleKey: 'notification.test.title', messageKey: 'notification.test.body', force: true, durationMs: 60000 }),
  clearNotifications: () => useNotificationStore.setState({ items: [] }),
  button: (index, pressed) => { pad.buttons[index] = { pressed, touched: pressed, value: pressed ? 1 : 0 } },
  setPage: (page) => useSettingsNavigationStore.getState().setPage(page),
  setLanguage: (language) => usePreferencesStore.setState({ language }),
  hasPlusFeature: (feature) => useOrbitPlusStore.getState().hasFeature(feature),
  initPlus: () => useOrbitPlusStore.getState().init(),
  showPlusCommerce: () => useOrbitPlusStore.setState({
    initialized: true,
    snapshot: {
      access: 'locked', connected: false, serviceAvailable: true,
      secureStorageAvailable: true, purchaseUrl: 'https://www.patreon.com/',
      offers: [
        { plan: 'annual', priceCents: 1999, currency: 'EUR', billing: 'yearly', testMode: false, available: true },
        { plan: 'lifetime', priceCents: 4999, currency: 'EUR', billing: 'one-time', testMode: false, available: true }
      ],
      license: { state: 'none', configured: false }
    }
  }),
  enableManualAudio: () => {
    const verifiedAt = Date.now()
    const paidThrough = verifiedAt + 86400000
    useOrbitPlusStore.setState({
      initialized: true,
      snapshot: {
        access: 'active', offlineAccessUntil: verifiedAt + 7 * 86400000,
        connected: true, serviceAvailable: true,
        secureStorageAvailable: true, purchaseUrl: 'https://www.patreon.com/',
        entitlement: { source: 'patreon', plan: 'monthly', features: ['manual-audio', 'cloud-gaming', 'background-motion', 'premium-appearance'], verifiedAt, expiresAt: paidThrough },
        membership: { state: 'active', verifiedAt, revision: 1, paidThrough }
      }
    })
    usePreferencesStore.setState({
      audioPreset: 'manual',
      customUiAudioCues: {
        navigate: { name: 'soft-navigation.wav', url: 'orbit-media://ui-audio/navigate/navigate.wav' },
        confirm: { name: 'confirm-chime.ogg', url: 'orbit-media://ui-audio/confirm/confirm.ogg' }
      }
    })
  },
  enableOfflineManualAudio: () => {
    const now = Date.now()
    const verifiedAt = now - 8 * 86400000
    const paidThrough = now - 7 * 86400000
    useOrbitPlusStore.setState({
      initialized: true,
      snapshot: {
        access: 'grace', accessUntil: now + 86400000,
        offlineAccessUntil: now + 86400000,
        connected: true, serviceAvailable: true,
        secureStorageAvailable: true, purchaseUrl: 'https://www.patreon.com/',
        issue: 'network-unavailable',
        entitlement: { source: 'patreon', plan: 'monthly', features: ['manual-audio', 'cloud-gaming', 'background-motion', 'premium-appearance'], verifiedAt, expiresAt: paidThrough },
        membership: { state: 'active', verifiedAt, revision: 1, paidThrough }
      }
    })
  },
  setBackgroundMotionAccess: (enabled) => {
    useOrbitPlusStore.setState({
      initialized: true,
      snapshot: enabled
        ? {
            access: 'active', connected: true, serviceAvailable: true,
            secureStorageAvailable: true, purchaseUrl: 'https://www.patreon.com/',
            entitlement: { source: 'patreon', plan: 'monthly', features: ['manual-audio', 'cloud-gaming', 'background-motion', 'premium-appearance'], verifiedAt: Date.now(), expiresAt: Date.now() + 86400000 }
          }
        : {
            access: 'locked', connected: false, serviceAvailable: true,
            secureStorageAvailable: true, purchaseUrl: 'https://www.patreon.com/'
          }
    })
  },
  setAppearanceAccess: (enabled) => {
    useOrbitPlusStore.setState({
      initialized: true,
      snapshot: enabled
        ? {
            access: 'active', connected: true, serviceAvailable: true,
            secureStorageAvailable: true, purchaseUrl: 'https://www.patreon.com/',
            entitlement: { source: 'patreon', plan: 'monthly', features: ['manual-audio', 'cloud-gaming', 'background-motion', 'premium-appearance'], verifiedAt: Date.now(), expiresAt: Date.now() + 86400000 }
          }
        : {
            access: 'locked', connected: false, serviceAvailable: true,
            secureStorageAvailable: true, purchaseUrl: 'https://www.patreon.com/'
          }
    })
    usePreferencesStore.getState().syncOrbitPlusAppearance()
  },
  setTheme: (theme) => usePreferencesStore.getState().setTheme(theme),
  setCornerStyle: (cornerStyle) => usePreferencesStore.getState().setCornerStyle(cornerStyle),
  focus: (selector) => {
    const target = document.querySelector(selector)
    const previous = document.activeElement
    const delivered = focusEvents.length
    focusElement(target)
    // Hidden offscreen Chromium windows can update activeElement without
    // delivering native focus events. Exercise the real React handlers too.
    if (target && focusEvents.length === delivered) {
      if (previous && previous !== target) previous.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: target }))
      target.dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: previous }))
    }
  },
  move: moveFocus,
  key: (key) => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    window.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }))
  },
  state: () => ({
    exited,
    page: useSettingsNavigationStore.getState().page,
    focused: document.activeElement?.getAttribute('data-settings-section-header'),
    focusedId: document.activeElement?.id,
    focusedGameId: document.activeElement?.getAttribute('data-game-id'),
    homeLayout: document.querySelector('[data-home-layout]')?.getAttribute('data-home-layout'),
    homeStageMode: document.querySelector('[data-home-stage-mode]')?.getAttribute('data-home-stage-mode'),
    homeBannerCount: document.querySelectorAll('.home-stage [data-focusable]').length,
    focusedHomeJumpBack: document.activeElement?.getAttribute('data-home-jump-back'),
    focusedWishlistOffer: document.activeElement?.getAttribute('data-home-wishlist-offer'),
    focusedTopNav: Boolean(document.activeElement?.closest('[data-top-nav]')),
    cuadroCards: document.querySelectorAll('[data-cuadro-card=true]').length,
    cuadroActive: document.querySelectorAll('[data-cuadro-active=true]').length,
    cuadroActiveGameId: document.querySelector('[data-cuadro-active=true]')?.getAttribute('data-game-id'),
    cuadroPanels: document.querySelectorAll('[data-cuadro-info-panel]').length,
    cuadroPanelGameId: document.querySelector('[data-cuadro-info-panel]')?.getAttribute('data-cuadro-info-game-id'),
    activeTab: document.activeElement?.getAttribute('data-settings-page'),
    headers: [...document.querySelectorAll('[data-settings-section-header]')].filter(e => !e.closest('[inert]')).map(e => e.dataset.settingsSectionHeader),
    expanded: [...document.querySelectorAll('[data-settings-section-header][aria-expanded="true"]')].filter(e => !e.closest('[inert]')).map(e => e.dataset.settingsSectionHeader),
    hiddenFocusable: getFocusableElements().filter(e => e.closest('[hidden]')).length,
    overflow: document.documentElement.scrollWidth > window.innerWidth,
    savedLanguage: settings.language
    , textScale: usePreferencesStore.getState().textScale,
    savedScale: settings.textScale,
    scaleSaveState: usePreferencesStore.getState().textScaleSaveState,
    storedBackdropMotion: usePreferencesStore.getState().homeBackdropMotion,
    savedBackdropMotion: settings.homeBackdropMotion
    , uninstalledGameColor: usePreferencesStore.getState().uninstalledGameColor,
    savedUninstalledGameColor: settings.uninstalledGameColor
    , theme: usePreferencesStore.getState().theme,
    cornerStyle: usePreferencesStore.getState().cornerStyle,
    appliedTheme: document.documentElement.dataset.theme,
    appliedCornerStyle: document.documentElement.dataset.cornerStyle
  })
}
`

async function main() {
  await fs.mkdir(output, { recursive: true })
  const assets = await fs.readdir(path.join(root, 'out/renderer/assets'))
  const rendererHtml = await fs.readFile(path.join(root, 'out/renderer/index.html'), 'utf8')
  const css = rendererHtml.match(/href="\.\/assets\/(index-[^"]+\.css)"/)?.[1]
  assert.ok(css, 'Run npm run build first')
  await build({
    stdin: { contents: fixture, resolveDir: root, loader: 'tsx' },
    bundle: true,
    outfile: path.join(output, 'fixture.js'),
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    alias: { '@renderer': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') },
    define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.png': 'file', '.webp': 'file', '.svg': 'file', '.ogg': 'file' },
    logLevel: 'warning'
  })
  const onboardingCss = assets.find(name => /^OnboardingFlow-.*\.css$/.test(name))
  await fs.writeFile(path.join(output, 'style.css'), (await fs.readFile(path.join(root, 'out/renderer/assets', css), 'utf8')) + (onboardingCss ? await fs.readFile(path.join(root, 'out/renderer/assets', onboardingCss), 'utf8') : ''))
  await fs.writeFile(path.join(output, 'index.html'), '<!doctype html><html data-theme="midnight"><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body><div id="root"></div><script src="fixture.js"></script></body></html>')
  if (prepareOnly) {
    console.log(`Prepared browser fixture at ${output}`)
    return
  }
  await app.whenReady()
  const window = new BrowserWindow({ width: 1280, height: 720, useContentSize: true, show: false, webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, contextIsolation: true } })
  window.webContents.session.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !details.url.startsWith('file:') && !details.url.startsWith('data:') })
  })
  const js = async (code) => {
    try {
      return await window.webContents.executeJavaScript(code)
    } catch (error) {
      console.error('Renderer command:', code)
      console.error(await window.webContents.executeJavaScript('window.settingsQA?.errors'))
      throw error
    }
  }
  const settle = () => js('new Promise(resolve => setTimeout(resolve, 650))')
  const state = () => js('settingsQA.state()')
  const click = async (id) => { await js(`document.querySelector('[data-settings-section-header="${id}"]').click()`); await settle() }
  const open = async (id) => {
    const expanded = await js(`document.querySelector('[data-settings-section-header="${id}"]')?.getAttribute('aria-expanded') === 'true'`)
    if (!expanded) await click(id)
  }
  const key = async (value) => { await js(`settingsQA.key(${JSON.stringify(value)})`); await settle() }
  const waitFor = async (condition) => {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (await js(condition)) return
      await js('new Promise(resolve => setTimeout(resolve, 100))')
    }
    assert.fail(`Timed out: ${condition}; ${JSON.stringify(await state())}; ${JSON.stringify(await js('settingsQA.errors'))}`)
  }
  const button = async (index) => {
    await js(`settingsQA.button(${index}, true)`)
    await js('new Promise(resolve => setTimeout(resolve, 90))')
    await js(`settingsQA.button(${index}, false)`)
    await settle()
  }
  await window.loadFile(path.join(output, 'index.html'), process.argv.includes('--mt3k-theme') ? { query: { fixture: 'mt3k' } } : undefined)
  await settle()
  if (communityMode) {
    const snapshot = await js('settingsQA.initPlus()')
    assert.equal(snapshot.issue, 'verification-failed')
    assert.equal(snapshot.communityEdition, true, 'A failed first IPC must not expose checkout')
    assert.equal(snapshot.access, 'locked', 'An IPC error does not grant features')
    for (const language of ['en', 'de', 'es', 'ru']) {
      await js(`settingsQA.setLanguage('${language}'); settingsQA.setPage("plus")`)
      await waitFor('Boolean(document.querySelector("[data-orbit-plus-community]"))')
      await settle()
      assert.equal(await js('document.querySelectorAll("[data-orbit-plus-community] button").length'), 1)
      await js('settingsQA.externalUrl = null; settingsQA.focus("[data-orbit-plus-community] button")')
      await button(0)
      assert.equal(await js('settingsQA.externalUrl'), 'https://www.patreon.com/MT3K')
      await fs.writeFile(path.join(output, `community-${language}.png`), (await window.webContents.capturePage()).toPNG())
      await js('settingsQA.setPage("system")')
      await waitFor('settingsQA.state().headers.includes("about")')
      await settle()
      await js('settingsQA.document = null; settingsQA.focus("#settings-about-header")')
      await button(0)
      await button(13)
      await button(13)
      await button(0)
      assert.equal(await js('settingsQA.document'), 'license')
      assert.ok(await js('document.querySelector("#settings-about-panel [role=alert]")?.textContent'))
      await button(15)
      await button(0)
      assert.equal(await js('settingsQA.document'), 'notices')
      assert.equal(await js('document.querySelector("#settings-about-panel [role=alert]")'), null)
      assert.ok(await js('document.querySelector("#settings-about-panel").scrollWidth <= document.querySelector("#settings-about-panel").clientWidth + 1'))
      await fs.writeFile(path.join(output, `legal-${language}.png`), (await window.webContents.capturePage()).toPNG())
      console.log(`Community ${language}: failed initial IPC, Patreon URL, controller navigation, license error and notices passed`)
    }
    assert.deepEqual(await js('settingsQA.errors'), [])
    window.destroy()
    return
  }
  if (process.argv.includes('--mt3k-theme')) {
    const screens = path.join(root, 'design/mt3k-theme/screens')
    await fs.mkdir(screens, { recursive: true })
    const wallpaper = assets.find(name => /^mt3k-wallpaper-.*\.webp$/.test(name))
    assert.ok(wallpaper, 'MT3K wallpaper is present in the renderer build')
    await fs.copyFile(path.join(root, 'out/renderer/assets', wallpaper), path.join(output, wallpaper))
    console.log('Cold Home fixture focus:', await js(`JSON.stringify({
      active: document.activeElement.tagName,
      gameCard: document.activeElement.matches('[data-game-card=true]'),
      controllerTarget: document.querySelector('[data-focused=true]')?.outerHTML.slice(0, 350)
    })`))
    await js('settingsQA.hydrate().then(() => null)')
    await js('settingsQA.setTheme("mt3k"); settingsQA.setLanguage("es"); settingsQA.showEmptyHome()')
    await settle()
    assert.equal(await js('document.documentElement.dataset.theme'), 'mt3k')
    assert.equal(await js('document.querySelectorAll("[data-home-backdrop-frame]").length'), 0)
    assert.ok(await js('getComputedStyle(document.body).backgroundImage.includes("mt3k-wallpaper")'))
    const homeShade = await js('getComputedStyle(document.documentElement).getPropertyValue("--mt3k-wallpaper-shade")')
    assert.ok(homeShade.includes('/ 0.2)'))
    const capture = async name => fs.writeFile(path.join(screens, name + '.png'), (await window.webContents.capturePage()).toPNG())
    await capture('home')
    await js('settingsQA.showView("home")')
    await settle()
    assert.ok(await js('document.querySelector("[data-home-backdrop-frame=current]")'))
    assert.ok(await js('getComputedStyle(document.body).backgroundImage.includes("mt3k-wallpaper")'))
    console.log('Home after empty-library reload:', await js('document.activeElement.tagName'))
    assert.equal(await js('getComputedStyle(document.documentElement).getPropertyValue("--mt3k-wallpaper-shade")'), homeShade)
    await capture('home-games-no-art')
    await js('settingsQA.focus("[data-home-game-row=true] [data-home-game-card=true]")')
    await settle()
    const contentShade = await js('getComputedStyle(document.documentElement).getPropertyValue("--mt3k-wallpaper-shade")')
    assert.ok(contentShade.includes('/ 0.72)'))
    console.log('Wallpaper shade: empty Home =', homeShade, '; game focus =', contentShade)
    const gameId = await js('document.querySelector("[data-home-backdrop-frame=current]").dataset.backdropGameId')
    const artUrl = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#16354d"/><stop offset="1" stop-color="#243b70"/></linearGradient></defs><rect width="1280" height="720" fill="url(#g)"/><circle cx="980" cy="260" r="160" fill="#3d7693"/><path d="M0 720L500 310L780 650L1080 390L1280 720Z" fill="#11283a"/></svg>')
    await js(`settingsQA.pulseArtworkEvent('onUpdated', {
      gameId: ${JSON.stringify(gameId)},
      orientation: 'horizontal',
      image: { url: ${JSON.stringify(artUrl)}, revision: 2, contain: false }
    })`)
    await waitFor('Boolean(document.querySelector("[data-home-backdrop-frame=current] img"))')
    await waitFor('document.querySelector("[data-home-backdrop-frame=current] img").naturalWidth === 1280')
    const coverUrl = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450"><rect width="300" height="450" fill="#16354d"/><circle cx="170" cy="130" r="110" fill="#3d7693"/><path d="M0 450L120 160L220 360L300 220L300 450Z" fill="#11283a"/></svg>')
    await js(`[...document.querySelectorAll('[data-home-game-row=true] [data-game-card=true]')].forEach(card => settingsQA.pulseArtworkEvent('onUpdated', {
      gameId: card.dataset.gameId, orientation: 'vertical',
      image: { url: ${JSON.stringify(coverUrl)}, revision: 2, contain: false }
    }))`)
    await waitFor('Boolean(document.querySelector("[data-home-game-row=true] [data-game-card=true] img")?.naturalWidth)')

    assert.equal(await js('getComputedStyle(document.body).backgroundImage'), 'none')
    assert.equal(await js('getComputedStyle(document.querySelector("#root > .bg-base")).backgroundColor'), 'rgba(0, 0, 0, 0)')
    await settle()
    await capture('home-games-with-art')
    const measureRegion = async () => (await window.webContents.capturePage({ x: 1030, y: 130, width: 80, height: 80 })).toBitmap()
    const originalPixels = await measureRegion()
    await js('document.body.style.backgroundImage = "none"')
    await settle()
    const disabledPixels = await measureRegion()
    assert.ok(originalPixels.equals(disabledPixels), 'Explicitly disabling background must not change artwork pixels')
    await js('document.body.style.backgroundImage = "linear-gradient(#ff0000,#ff0000)"')
    await settle()
    const positiveControl = await measureRegion()
    assert.ok(!originalPixels.equals(positiveControl), 'Forced red background must change the same region through the translucent backdrop')
    await js('document.body.style.removeProperty("background-image")')
    await settle()
    const restoredPixels = await measureRegion()
    assert.ok(originalPixels.equals(restoredPixels), 'Restored theme must match original artwork pixels')
    console.log('Backdrop isolation:', originalPixels.length, 'bitmap bytes identical with background disabled/restored; forced red control differs')
    const backdropState = () => js(`(() => {
      const home = document.querySelector('.home-layout')
      const layer = home.querySelector(':scope > [data-home-backdrop-layer]')
      const wallpaper = getComputedStyle(home, '::before')
      return { zone: home.dataset.homeFocusZone, art: getComputedStyle(layer).opacity,
        wallpaper: wallpaper.opacity, image: wallpaper.backgroundImage,
        transition: getComputedStyle(layer).transitionProperty,
        duration: getComputedStyle(layer).transitionDuration,
        wallpaperDuration: wallpaper.transitionDuration }
    })()`)
    await capture('home-card-focus')
    await js('settingsQA.focus("[data-dock-item][data-main-view=home]")')
    await settle()
    const dockState = await backdropState()
    console.log('Dock backdrop:', dockState)
    assert.equal(dockState.zone, 'chrome')
    assert.equal(dockState.art, '0', 'Dock must fade the entire game backdrop')
    assert.equal(dockState.wallpaper, '1')
    assert.ok(dockState.image.includes('mt3k-wallpaper'))
    assert.equal(dockState.transition, 'opacity')
    assert.equal(dockState.duration, '0.2s')
    assert.equal(dockState.wallpaperDuration, '0.2s')
    const contrast = await js(`(() => {
      const panel = document.querySelector('[data-home-wishlist-offer=empty]')
      const foreground = getComputedStyle(panel.querySelector('.text-muted')).color.match(/[\\d.]+/g).map(Number)
      const background = getComputedStyle(panel).backgroundColor.match(/[\\d.]+/g).map(Number)
      const alpha = background[3]
      // Composite the panel over white, the least favorable possible backdrop.
      const brightestBackground = background.slice(0, 3).map(channel => channel * alpha + 255 * (1 - alpha))
      const luminance = rgb => rgb.map(channel => {
        const value = channel / 255
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
      }).reduce((sum, channel, i) => sum + channel * [0.2126, 0.7152, 0.0722][i], 0)
      return (luminance(foreground) + 0.05) / (luminance(brightestBackground) + 0.05)
    })()`)
    assert.ok(contrast >= 4.5, 'Secondary text on the wishlist panel meets AA')
    console.log('Wishlist panel contrast against worst-case backdrop:', contrast.toFixed(2), ':1')
    const dockPixels = await measureRegion()
    assert.ok(!dockPixels.equals(originalPixels), 'Dock must render different backdrop pixels')
    await capture('home-dock-focus')
    await js('settingsQA.focus("[data-home-game-row=true] [data-home-game-card=true]")')
    await settle()
    const cardState = await backdropState()
    console.log('Card backdrop:', cardState)
    assert.equal(cardState.zone, 'games')
    assert.equal(cardState.art, '1')
    assert.equal(cardState.wallpaper, '0')
    assert.ok((await measureRegion()).equals(originalPixels), 'Returning to game restores the artwork pixels')
    window.webContents.debugger.attach('1.3')
    try {
      await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
      })
      assert.equal((await backdropState()).duration, '0s')
      assert.equal((await backdropState()).wallpaperDuration, '0s')
      console.log('Reduced motion: both backdrop transitions 0s')
      await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] })
    } finally {
      window.webContents.debugger.detach()
    }
    await js(`settingsQA.setCustomBackdrop(${JSON.stringify(artUrl)})`)
    await waitFor('Boolean(document.querySelector("[data-home-backdrop-frame=current][data-backdrop-source=custom] img"))')
    await js('settingsQA.focus("[data-dock-item][data-main-view=home]")')
    await settle()
    assert.equal((await backdropState()).zone, undefined)
    assert.equal((await backdropState()).art, '1')
    assert.equal(await js('getComputedStyle(document.body).backgroundImage'), 'none')
    console.log('Custom wallpaper remains visible with dock focus')
    await js('settingsQA.setCustomBackdrop(null); settingsQA.setTheme("midnight")')
    await settle()
    assert.equal((await backdropState()).zone, undefined)
    assert.equal((await backdropState()).art, '1')
    console.log('Midnight backdrop unchanged with dock focus')
    await js('settingsQA.setAppearanceAccess(true); settingsQA.setTheme("magenta")')
    await settle()
    await js('settingsQA.setAppearanceAccess(false)')
    await settle()
    assert.equal(await js('document.documentElement.dataset.theme'), 'mt3k')
    await js('settingsQA.focus("[data-dock-item][data-main-view=home]")')
    await settle()
    assert.equal((await backdropState()).art, '0')
    console.log('Fallback to MT3K also follows dock focus')
    await js('settingsQA.setTheme("mt3k"); settingsQA.setAppearanceAccess(true); settingsQA.setPulseArtwork(true)')
    for (const layout of ['orbit', 'float', 'rolling', 'xmode', 'coresense', 'cuadro', 'pulse']) {
      await js(`settingsQA.setLayout("${layout}")`)
      await waitFor(`document.querySelector(".home-layout")?.dataset.homeLayout === "${layout}"`)
      await js('settingsQA.focus(".home-layout [data-game-card=true]")')
      await settle()
      assert.equal((await backdropState()).zone, 'games', layout)
      assert.equal((await backdropState()).art, '1', layout)
      await js('settingsQA.focus("[data-dock-item][data-main-view=home]")')
      await settle()
      assert.equal((await backdropState()).zone, 'chrome', layout)
      assert.equal((await backdropState()).art, '0', layout)
      assert.equal((await backdropState()).wallpaper, '1', layout)
      console.log('Home focus layout:', layout, 'passed')
    }
    await js('settingsQA.setLayout("orbit"); settingsQA.setPulseArtwork(false)')
    await js('settingsQA.showView("library")')
    await settle()
    await capture('library')
    await js('settingsQA.seedMt3kStore()')
    for (const view of ['applications', 'friends', 'store', 'details', 'onboarding']) {
      await js(`settingsQA.showView('${view}')`)
      await settle()
      assert.equal(await js('document.documentElement.dataset.theme'), 'mt3k')
      assert.equal(await js('document.documentElement.scrollWidth > innerWidth'), false, view + ' horizontal overflow')
      assert.equal(await js('getComputedStyle(document.documentElement).getPropertyValue("--mt3k-wallpaper-shade")'), contentShade)
      if (view === 'store') assert.equal(await js('document.querySelectorAll("[data-store-product-id]").length'), 4)
      await capture(view)
      console.log('Captured MT3K ' + view)
    }
    await js('settingsQA.showView("settings"); settingsQA.setPage("appearance")')
    await settle()
    await open('theme')
    await capture('appearance')
    await open('wallpaper')
    await waitFor('Boolean(document.querySelector("#settings-wallpaper-panel img")?.naturalWidth)')
    const previewSrc = await js('document.querySelector("#settings-wallpaper-panel img").getAttribute("src")')
    assert.ok(previewSrc.endsWith('.webp'), 'Desktop preview uses optimized WebP')
    console.log('Wallpaper preview:', previewSrc)
    await js('document.getElementById("settings-wallpaper-panel").scrollIntoView({ block: "center", behavior: "instant" })')
    await settle()
    await capture('wallpaper-preview')
    await open('theme')
    for (const language of ['en', 'de', 'es', 'ru']) {
      await js(`settingsQA.setLanguage('${language}')`)
      await settle()
      assert.equal(await js('document.documentElement.scrollWidth > innerWidth'), false)
      assert.ok(await js('document.querySelector("[data-theme-option=mt3k]")'))
      console.log('MT3K appearance: ' + language + ' passed')
    }
    assert.deepEqual(await js('settingsQA.errors'), [])
    console.log('MT3K screenshots saved:', screens)
    app.quit()
    return
  }
  if (process.argv.includes('--diagnostic-log')) {
    await js('settingsQA.setPage("system")')
    await settle()
    for (const language of ['en', 'de', 'es', 'ru']) {
      await js(`settingsQA.setLanguage('${language}')`)
      await settle()
      await js('settingsQA.focus("#settings-about-header")')
      await button(0)
      await button(13)
      assert.equal(await js('document.activeElement.getAttribute("aria-describedby")'), 'diagnostic-log-path')
      const before = await js('settingsQA.calls.filter(n => n === "app.openLogFolder").length')
      await button(0)
      assert.equal(await js('settingsQA.calls.filter(n => n === "app.openLogFolder").length'), before + 1)
      assert.match(await js('document.getElementById("diagnostic-log-path").textContent'), /mt3k-launcher\.log/)
      assert.equal(await js('(() => { const e=document.getElementById("settings-about-panel"); return e.scrollWidth <= e.clientWidth + 1 })()'), true)
      await fs.writeFile(path.join(output, `diagnostic-log-${language}.png`), (await window.webContents.capturePage()).toPNG())
      await js('settingsQA.setLogFolderResult(false)')
      await button(0)
      assert.ok(await js('document.querySelector("#settings-about-panel [role=alert]")?.textContent.length > 0'))
      await js('settingsQA.setLogFolderResult(true)')
      await button(0)
      assert.equal(await js('document.querySelector("#settings-about-panel [role=alert]")'), null)
      await button(1)
      assert.equal((await state()).focused, 'about')
    }
    assert.deepEqual(await js('settingsQA.errors'), [])
    console.log('Diagnostic log Settings: four languages, controller open/down/activate/back, path and layout passed')
    window.destroy()
    return
  }
  if (orbitHomeMode) {
    await js('settingsQA.setLayout("orbit"); settingsQA.setHomeBanners(true); settingsQA.showView("home")')
    await waitFor('settingsQA.state().homeStageMode === "banners"')
    assert.equal((await state()).homeBannerCount, 2, 'ORBIT Home exposes both banner cards')

    await js('settingsQA.focus("[data-home-game-row=true] [data-home-game-card=true]")')
    await waitFor('settingsQA.state().homeStageMode === "game-focus"')
    await key('ArrowUp')
    await waitFor('settingsQA.state().homeStageMode === "banners"')
    await waitFor('settingsQA.state().focusedHomeJumpBack === "true"')
    assert.equal((await state()).homeBannerCount, 2, 'Up restores both ORBIT Home banner cards')

    await key('ArrowRight')
    await waitFor('settingsQA.state().focusedWishlistOffer === "empty"')
    assert.equal((await state()).homeStageMode, 'banners', 'Right keeps the banner stage visible')
    await key('ArrowLeft')
    await waitFor('settingsQA.state().focusedHomeJumpBack === "true"')
    await key('ArrowUp')
    await waitFor('settingsQA.state().focusedTopNav')
    assert.equal((await state()).homeStageMode, 'banners', 'Banner Up continues to the top navigation')

    const assertBannerBounds = async () => {
      const geometry = await js(`(() => {
        const cards = [...document.querySelectorAll('.home-stage [data-focusable]')]
        const rects = cards.map(card => card.getBoundingClientRect())
        return {
          count: cards.length,
          visible: rects.every(rect => rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight),
          horizontalOverflow: document.documentElement.scrollWidth > innerWidth
        }
      })()`)
      assert.deepEqual(geometry, { count: 2, visible: true, horizontalOverflow: false })
    }

    await assertBannerBounds()
    await window.webContents.capturePage().then((image) =>
      fs.writeFile(path.join(output, 'orbit-home-banners-1280x720-de.png'), image.toPNG())
    )

    window.setContentSize(1920, 1080)
    await js('settingsQA.focus("[data-home-game-row=true] [data-home-game-card=true]")')
    await waitFor('settingsQA.state().homeStageMode === "game-focus"')
    await key('ArrowUp')
    await waitFor('settingsQA.state().focusedHomeJumpBack === "true"')
    await assertBannerBounds()
    assert.deepEqual(await js('settingsQA.errors'), [])
    await window.webContents.capturePage().then((image) =>
      fs.writeFile(path.join(output, 'orbit-home-banners-1920x1080-de.png'), image.toPNG())
    )

    // Ultrawide and super-ultrawide desktops. 3413×960 is a 5120×1440 panel at
    // 150 % Windows scaling (ROG Xbox Ally docked); the others run at 100 %.
    const assertRowBounds = async (label) => {
      const geometry = await js(`(() => {
        const scroller = document.querySelector('[data-home-game-row=true]')?.parentElement
        const tiles = [...document.querySelectorAll('[data-home-game-row=true] .home-game-tile')]
        const rects = tiles.map(tile => tile.getBoundingClientRect())
        const visible = rects.filter(rect => rect.left < innerWidth)
        return {
          tiles: tiles.length,
          visibleTiles: visible.length,
          tileWidth: Math.round(rects[0]?.width ?? 0),
          tileBottom: Math.round(Math.max(0, ...visible.map(rect => rect.bottom))),
          innerHeight,
          scrollerHeight: scroller?.clientHeight ?? 0,
          scrollTop: scroller?.scrollTop ?? 0,
          rowInsideViewport: visible.every(rect => rect.top >= 0 && rect.bottom <= innerHeight),
          verticalOverflow: scroller ? scroller.scrollHeight > scroller.clientHeight + 1 : true,
          horizontalOverflow: document.documentElement.scrollWidth > innerWidth
        }
      })()`)
      assert.equal(geometry.scrollTop, 0, `${label}: the Home page is measured unscrolled (${JSON.stringify(geometry)})`)
      assert.equal(geometry.rowInsideViewport, true, `${label}: every visible Home tile stays inside the viewport (${JSON.stringify(geometry)})`)
      assert.equal(geometry.verticalOverflow, false, `${label}: the Home page does not scroll vertically (${JSON.stringify(geometry)})`)
      assert.equal(geometry.horizontalOverflow, false, `${label}: no page-level horizontal overflow`)
      assert.ok(geometry.visibleTiles >= 5, `${label}: at least five tiles are visible (${JSON.stringify(geometry)})`)
      return geometry
    }
    const ultrawide = [[3413, 960, 'ally-5120x1440-150'], [2560, 1080, '2560x1080'], [3440, 1440, '3440x1440'], [5120, 1440, '5120x1440']]
    for (const [width, height, name] of ultrawide) {
      for (const cardSize of ['standard', 'large', 'compact']) {
        window.setContentSize(width, height)
        await js(`settingsQA.setCardSize("${cardSize}")`)
        await settle()
        await js('settingsQA.focus("[data-home-game-row=true] [data-home-game-card=true]")')
        await waitFor('settingsQA.state().homeStageMode === "game-focus"')
        await key('ArrowUp')
        await waitFor('settingsQA.state().focusedHomeJumpBack === "true"')
        await assertBannerBounds()
        const geometry = await assertRowBounds(`${name} ${cardSize}`)
        console.log(`ORBIT Home ultrawide ${name} ${cardSize}: ${geometry.visibleTiles} visible tiles, ${geometry.tileWidth}px wide, row bottom ${geometry.tileBottom}/${geometry.innerHeight}px.`)
        await window.webContents.capturePage().then((image) =>
          fs.writeFile(path.join(output, `orbit-home-ultrawide-${name}-${cardSize}.png`), image.toPNG())
        )
      }
    }
    await js('settingsQA.setCardSize("standard")')
    assert.deepEqual(await js('settingsQA.errors'), [])
    console.log('ORBIT Home: stable two-card banner focus, row-to-banner jump-back, banner-to-top navigation, and 1280×720/1920×1080 and ultrawide 2560×1080/3413×960/3440×1440/5120×1440 bounds passed.')
    window.destroy()
    return
  }
  if (pulseHomeMode) {
    window.setContentSize(1280, 800)
    await js('settingsQA.setLayout("pulse"); settingsQA.setPulseArtwork(true); settingsQA.showView("home"); settingsQA.setPulseLibrary()')
    await waitFor('Boolean(document.querySelector("[data-pulse-home=true]"))')
    await waitFor('document.querySelectorAll("[data-pulse-rail-item]").length >= 5')
    assert.equal(
      (await state()).homeLayout,
      'pulse',
      'Pulse Home is applied and rendered'
    )

    const assertPulseStructure = async (label) => {
      const structure = await js(`(() => {
        const covers = [...document.querySelectorAll('[data-pulse-cover]')]
        const coverRects = covers.map(cover => cover.getBoundingClientRect())
        const rail = [...document.querySelectorAll('[data-pulse-rail-item]')]
        const railRects = rail.map(item => item.getBoundingClientRect())
        const row = document.querySelector('[data-pulse-row]')
        const playRect = document.querySelector('[data-pulse-play]').getBoundingClientRect()
        const metaRect = document.querySelector('.pulse-hero-meta').getBoundingClientRect()
        return {
          railLabels: rail.map(item => item.getAttribute('aria-label')),
          railVisible: railRects.every(rect => rect.width > 0 && rect.height > 0),
          activeRailIndex: rail.findIndex(item => item.getAttribute('data-pulse-rail-active') === 'true'),
          coverCount: covers.length,
          firstCoverRatio: covers[0] ? getComputedStyle(covers[0]).aspectRatio : '',
          coverWidth: Math.round(coverRects[0]?.width ?? 0),
          coverHeight: Math.round(coverRects[0]?.height ?? 0),
          coversInsideViewport: coverRects.filter(rect => rect.left < innerWidth - 1).every(rect => rect.top >= 0 && rect.bottom <= innerHeight),
          rowBottom: Math.round(Math.max(0, ...coverRects.map(rect => rect.bottom))),
          rowCoverage: (Math.min(row.getBoundingClientRect().right, coverRects.at(-1)?.right ?? 0) - row.getBoundingClientRect().left) / row.getBoundingClientRect().width,
          visibleCovers: coverRects.filter(rect => rect.left >= row.getBoundingClientRect().left - 1 && rect.right <= row.getBoundingClientRect().right + 1).length,
          heroPlayOffsetX: Math.round(playRect.left - metaRect.left),
          heroPlayGapY: Math.round(playRect.top - metaRect.bottom),
          play: Boolean(document.querySelector('[data-pulse-play]')),
          heroBackdropGameId: document.querySelector('[data-pulse-home] [data-backdrop-game-id]')?.getAttribute('data-backdrop-game-id') ?? null,
          selectedCovers: document.querySelectorAll('[data-pulse-selected=true]').length,
          horizontalOverflow: document.documentElement.scrollWidth > innerWidth
        }
      })()`)
      assert.equal(structure.horizontalOverflow, false, `${label}: no page-level horizontal overflow`)
      assert.ok(structure.railLabels.length >= 2, `${label}: the rail exposes the library plus provider collections (${JSON.stringify(structure.railLabels)})`)
      assert.ok(structure.railVisible, `${label}: every rail entry is visible`)
      assert.equal(structure.activeRailIndex, 0, `${label}: the full library starts active`)
      assert.equal(structure.firstCoverRatio, '2 / 3', `${label}: covers keep the 2:3 poster proportion (${structure.firstCoverRatio})`)
      assert.ok(structure.coverCount >= 5, `${label}: at least five covers render (${structure.coverCount})`)
      assert.equal(structure.coversInsideViewport, true, `${label}: covers stay inside the viewport (row bottom ${structure.rowBottom}/${structure.coverHeight})`)
      assert.equal(structure.selectedCovers, 1, `${label}: exactly one cover is selected`)
      assert.ok(structure.play, `${label}: the hero exposes a play action`)
      assert.ok(structure.heroBackdropGameId, `${label}: the hero shows the selected game's artwork`)
      return structure
    }

    const structure = await assertPulseStructure('Pulse 1280x800')
    console.log(`Pulse Home rail: ${structure.railLabels.join(' | ')}`)
    console.log(`Pulse Home covers: ${structure.coverCount} posters at ${structure.coverWidth}x${structure.coverHeight}px, ratio ${structure.firstCoverRatio}.`)

    // Regression checks run independently so both former failures are visible.
    const regressionFailures = []
    const regression = async (name, test) => {
      try { await test(); console.log(name + ': passed') }
      catch (error) { regressionFailures.push(name); console.error(name + ': ' + error.message) }
    }
    await regression('Rail vertical navigation', async () => {
      await js(`settingsQA.focus('[data-pulse-rail-index="0"]')`)
      await key('ArrowDown')
      assert.equal(await js('document.activeElement.dataset.pulseRailIndex'), '1')
      await key('ArrowUp')
      assert.equal(await js('document.activeElement.dataset.pulseRailIndex'), '0')
    })
    await regression('Play focus across collection changes', async () => {
      await js('settingsQA.focus("[data-pulse-play]")')
      await key('e')
      await settle()
      assert.equal(await js('document.activeElement.dataset.pulsePlay'), 'true')
      await key('q')
      await settle()
      assert.equal(await js('document.activeElement.dataset.pulsePlay'), 'true')
      assert.equal(await js('document.querySelector("[data-pulse-home]").dataset.pulseCollection'), 'all')
      await button(5)
      assert.equal(await js('document.querySelector("[data-pulse-home]").dataset.pulseCollection'), 'steam')
      assert.equal(await js('document.activeElement.dataset.pulsePlay'), 'true')
      await button(4)
      assert.equal(await js('document.querySelector("[data-pulse-home]").dataset.pulseCollection'), 'all')
      assert.equal(await js('document.activeElement.dataset.pulsePlay'), 'true')
    })
    assert.deepEqual(regressionFailures, [])

    // D-pad contract: top navigation → rail → play → cover row and back up.
    // The offscreen harness window does not deliver native focus events for
    // programmatic focus(), so this chain asserts the moveFocus/findPulseTarget
    // contract through document.activeElement (real DOM focus), while the
    // React-side selection assertions use settingsQA.focus below, which also
    // exercises the real focusin handlers.
    await js('settingsQA.focus("[data-top-nav] [data-main-view=home]")')
    await key('ArrowDown')
    await waitFor('Boolean(document.activeElement?.matches("[data-pulse-rail-item]"))')
    await key('ArrowRight')
    await waitFor('Boolean(document.activeElement?.matches("[data-pulse-play]"))')
    await key('ArrowDown')
    await waitFor('Boolean(document.activeElement?.matches("[data-pulse-cover]"))')
    await key('ArrowRight')
    await waitFor('document.activeElement?.getAttribute("data-pulse-cover-index") === "1"')
    await key('ArrowLeft')
    await waitFor('document.activeElement?.getAttribute("data-pulse-cover-index") === "0"')
    await key('ArrowLeft')
    assert.equal(await js('document.activeElement.dataset.pulseCoverIndex'), '0')
    await key('ArrowUp')
    await waitFor('Boolean(document.activeElement?.matches("[data-pulse-play]"))')
    await key('ArrowRight')
    assert.equal(await js('document.activeElement.dataset.pulsePlay'), 'true')
    await key('ArrowLeft')
    await waitFor(`Boolean(document.activeElement?.matches('[data-pulse-rail-item][data-pulse-rail-active=true]'))`)
    await key('ArrowUp')
    await waitFor('Boolean(document.activeElement?.closest("[data-top-nav]"))')
    assert.deepEqual(await js('settingsQA.errors'), [])
    console.log('Pulse Home navigation: top nav → rail → play → covers → play → rail → top nav passed.')

    // Focusing a cover selects it for the hero stage: backdrop, logo and play
    // action follow the focused game.
    await js(`settingsQA.focus('[data-pulse-cover-index="1"]')`)
    await waitFor('Boolean(document.activeElement?.matches("[data-pulse-cover]"))')
    await waitFor('document.querySelector(\'[data-pulse-cover-index="1"]\')?.getAttribute("data-pulse-selected") === "true"')
    const focusFollows = await js(`(() => {
      const cover = document.querySelector('[data-pulse-cover-index="1"]')
      return cover?.getAttribute('data-game-id') ?? null
    })()`)
    await waitFor(`Boolean(document.querySelector('[data-backdrop-game-id="${focusFollows}"]'))`)
    assert.deepEqual(await js('settingsQA.errors'), [])
    console.log('Pulse Home selection: the focused cover drives the hero stage and backdrop.')

    // LB/RB (and Q/E) switch collections while Pulse owns focus; the row hands
    // focus to the new collection's first cover.
    await js(`settingsQA.focus('[data-pulse-cover-index="0"]')`)
    await waitFor('Boolean(document.activeElement?.matches("[data-pulse-cover]"))')
    await key('e')
    await waitFor('document.querySelector("[data-pulse-home]").getAttribute("data-pulse-collection") === "steam"')
    await waitFor(`Boolean(document.activeElement?.matches('[data-pulse-cover][data-pulse-cover-index="0"]'))`)
    const switched = await js(`(() => {
      const rail = [...document.querySelectorAll('[data-pulse-rail-item]')]
      const covers = [...document.querySelectorAll('[data-pulse-cover]')]
      return {
        activeRail: rail.findIndex(item => item.getAttribute('data-pulse-rail-active') === 'true'),
        coverProviders: [...new Set(covers.map(cover => cover.getAttribute('data-game-id').split(':')[0]))],
        playLabel: document.querySelector('[data-pulse-play]')?.getAttribute('aria-label') ?? ''
      }
    })()`)
    assert.equal(switched.activeRail, 1, 'RB highlights the next rail entry')
    assert.deepEqual(switched.coverProviders, ['steam'], 'The row shows only the new collection')
    assert.ok(switched.playLabel.toLowerCase().includes('steam'), 'The hero follows the switched collection')
    await key('q')
    await waitFor('document.querySelector("[data-pulse-home]").getAttribute("data-pulse-collection") === "all"')
    assert.deepEqual(await js('settingsQA.errors'), [])
    console.log('Pulse Home collections: LB/RB and Q/E switch collections and the hero follows.')
    await settle()
    await assertPulseStructure('Pulse after collection round-trip')

    // Both the named fallback and hero metadata use the translated provider.
    for (const [language, provider] of [['de', 'Eigene'], ['en', 'Custom'], ['es', 'Personalizados'], ['ru', 'Свои']]) {
      await js(`settingsQA.setLanguage("${language}"); settingsQA.focus('[data-pulse-cover-index="7"]')`)
      await settle()
      assert.ok(await js(`document.querySelector('.pulse-hero-meta').textContent.includes(${JSON.stringify(provider)})`))
      assert.ok(await js(`document.querySelector('[data-pulse-cover-index="7"] .pulse-cover-name').textContent.includes(${JSON.stringify(provider)})`))
    }
    await js('settingsQA.setLanguage("de")')
    await js(`settingsQA.pulseArtworkEvent('onUpdated', { gameId: 'local:pulse-7', orientation: 'vertical', image: { url: 'data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%3E%3C/svg%3E', revision: 2, contain: false } })`)
    await waitFor(`Boolean(document.querySelector('[data-pulse-cover-index="7"] img'))`)
    await js("settingsQA.pulseArtworkEvent('onCacheInvalidated')")
    await waitFor(`Boolean(document.querySelector('[data-pulse-cover-index="7"] .pulse-cover-name'))`)
    console.log('Pulse Home: translated provider in all four languages and artwork update/invalidation passed.')

    // Window sizes from the ROG Ally to a super-ultrawide desktop.
    const pulseSizes = [
      [1280, 800, '1280x800-ally'],
      [1920, 1080, '1920x1080'],
      [5120, 1440, 'ultrawide-5120x1440']
    ]
    for (const [width, height, name] of pulseSizes) {
      window.setContentSize(width, height)
      await settle()
      await js('settingsQA.focus("[data-top-nav] [data-main-view=home]")')
      await key('ArrowDown')
      await key('ArrowRight')
      await key('ArrowDown')
      await waitFor('Boolean(document.activeElement?.matches("[data-pulse-cover]"))')
      // Offscreen Electron does not reliably deliver native focusin for key
      // navigation. Sync the real React focus handler before visual capture.
      await js(`settingsQA.focus('[data-pulse-cover-index="0"]')`)
      await waitFor(`document.querySelector('[data-pulse-cover-index="0"]')?.dataset.pulseSelected === "true"`)
      const firstGame = await js('document.activeElement.dataset.gameId')
      await waitFor(`document.querySelector('[data-pulse-play]')?.dataset.gameId === "${firstGame}"`)
      await settle()
      const geometry = await assertPulseStructure(`Pulse ${name}`)
      if (width === 5120) {
        assert.ok(geometry.rowCoverage >= 0.75, 'Sparse ultrawide row occupies at least 75% of its shelf')
      }
      assert.ok(Math.abs(geometry.heroPlayOffsetX) <= 1 && geometry.heroPlayGapY >= 0,
        `${name}: Play must align left below metadata (offsetX=${geometry.heroPlayOffsetX}px, gapY=${geometry.heroPlayGapY}px)`)
      console.log(`Pulse ${name} hero play: offsetX=${geometry.heroPlayOffsetX}px, gapY=${geometry.heroPlayGapY}px.`)
      console.log(`Pulse Home ${name}: ${geometry.coverCount} covers at ${geometry.coverWidth}x${geometry.coverHeight}px, row bottom ${geometry.rowBottom}px, rail ${structure.railLabels.length} collections, shelf occupied ${Math.round(geometry.rowCoverage * 100)}%, ${geometry.visibleCovers} fully visible.`)
      await window.webContents.capturePage().then((image) =>
        fs.writeFile(path.join(output, `pulse-home-${name}-de.png`), image.toPNG())
      )
    }
    assert.deepEqual(await js('settingsQA.errors'), [])
    await js('settingsQA.setPulseLibrary(true)')
    await settle()
    const wideLibrary = await assertPulseStructure('Pulse expanded ultrawide library')
    assert.ok(wideLibrary.visibleCovers >= 10, 'Ultrawide shelf shows at least ten complete covers in a larger library')
    console.log(`Pulse expanded ultrawide: ${wideLibrary.visibleCovers} fully visible of ${wideLibrary.coverCount} covers.`)
    console.log('Pulse Home: structure, D-pad contract, LB/RB collections and 1280×800/1920×1080/5120×1440 bounds passed.')
    window.destroy()
    return
  }
  if (cuadroHomeMode) {
    await js('settingsQA.setAppearanceAccess(false); settingsQA.setLayout("cuadro"); settingsQA.showView("home")')
    await waitFor('Boolean(document.querySelector(".home-layout[data-home-layout]"))')
    assert.equal(
      await js('document.querySelector(".home-layout[data-home-layout]")?.dataset.homeLayout'),
      'orbit',
      'A saved Cuadro layout falls back to ORBIT without premium appearance access'
    )
    await js('settingsQA.setAppearanceAccess(true); settingsQA.setHomeInsights(); settingsQA.setLayout("cuadro"); settingsQA.showView("home")')
    await waitFor('Boolean(document.querySelector(".cuadro-home[data-home-layout=cuadro]"))')
    await js('document.activeElement?.blur(); settingsQA.focus("[data-cuadro-card=true]")')
    await waitFor('Boolean(document.querySelector("[data-cuadro-info-panel]"))')
    const cuadroLoadingPanelHeight = await js(
      'document.querySelector("[data-cuadro-info-panel]").getBoundingClientRect().height'
    )
    await waitFor('Boolean(document.querySelector("[data-cuadro-achievements] .cuadro-achievement-track"))')
    await settle()
    const cuadroLoadedPanelHeight = await js(
      'document.querySelector("[data-cuadro-info-panel]").getBoundingClientRect().height'
    )
    assert.ok(
      Math.abs(cuadroLoadedPanelHeight - cuadroLoadingPanelHeight) <= 1,
      `Cuadro detail panel must not resize when insights finish loading: ${cuadroLoadingPanelHeight} -> ${cuadroLoadedPanelHeight}`
    )

    const cuadroGeometry = await js(`(() => {
      const cards = [...document.querySelectorAll('[data-cuadro-card=true]')]
      const slots = [...document.querySelectorAll('[data-cuadro-slot=true]')]
      const rects = slots.map(slot => slot.getBoundingClientRect())
      const panelElement = document.querySelector('[data-cuadro-info-panel]')
      const anchorElement = document.querySelector('[data-cuadro-info-anchor]')
      const panel = panelElement.getBoundingClientRect()
      const anchor = anchorElement.getBoundingClientRect()
      const focusedCard = cards[0].getBoundingClientRect()
      const grid = document.querySelector('.cuadro-grid')
      const backdrop = document.querySelector('.cuadro-backdrop-art')
      const backdropFrame = backdrop.querySelector('.home-backdrop-frame')
      const previousAnchorPointerEvents = anchorElement.style.pointerEvents
      const previousPanelPointerEvents = panelElement.style.pointerEvents
      anchorElement.style.pointerEvents = 'auto'
      panelElement.style.pointerEvents = 'auto'
      const panelProbeTarget = document.elementFromPoint(
        panel.right - Math.min(12, panel.width * 0.1),
        panel.top + panel.height / 2
      )
      const panelPaintedAboveCard = panelElement === panelProbeTarget || panelElement.contains(panelProbeTarget)
      anchorElement.style.pointerEvents = previousAnchorPointerEvents
      panelElement.style.pointerEvents = previousPanelPointerEvents
      return {
        count: cards.length,
        columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        firstRowAligned: rects.slice(0, 5).every(rect => Math.abs(rect.top - rects[0].top) <= 1),
        secondRowBelow: rects[5].top > rects[0].bottom,
        leftEdge: rects[0].left,
        rightEdge: innerWidth - rects[4].right,
        panelInside: panel.left >= 0 && panel.right <= innerWidth,
        panelAlignedWithAnchor:
          panel.left >= anchor.left - 1 &&
          panel.right <= anchor.right + 1 &&
          Math.abs(panel.bottom - anchor.bottom) <= 1,
        panelPaintedAboveCard,
        panelRect: { left: panel.left, right: panel.right, bottom: panel.bottom },
        anchorRect: {
          left: anchor.left,
          right: anchor.right,
          top: anchor.top,
          bottom: anchor.bottom,
          height: anchor.height
        },
        slotRect: {
          top: rects[0].top,
          bottom: rects[0].bottom,
          height: rects[0].height
        },
        focusedCardRect: {
          top: focusedCard.top,
          left: focusedCard.left,
          right: focusedCard.right,
          bottom: focusedCard.bottom
        },
        panelPlacement: document.querySelector('[data-cuadro-info-panel]').dataset.cuadroInfoPlacement,
        focusTilts: cards.slice(0, 5).map(card => Number(card.dataset.cuadroFocusTilt)),
        focusedTransform: getComputedStyle(cards[0]).transform,
        backdropContainerFilter: getComputedStyle(backdrop).filter,
        backdropFilter: getComputedStyle(backdropFrame).filter,
        horizontalOverflow: document.documentElement.scrollWidth > innerWidth
      }
    })()`)
    assert.equal(cuadroGeometry.count, 8)
    assert.equal(cuadroGeometry.columns, 5)
    assert.equal(cuadroGeometry.firstRowAligned, true)
    assert.equal(cuadroGeometry.secondRowBelow, true)
    assert.ok(cuadroGeometry.leftEdge >= 32 && cuadroGeometry.rightEdge >= 32)
    assert.equal(cuadroGeometry.panelInside, true)
    assert.equal(cuadroGeometry.panelAlignedWithAnchor, true, JSON.stringify(cuadroGeometry))
    assert.equal(cuadroGeometry.panelPaintedAboveCard, true, JSON.stringify(cuadroGeometry))
    assert.equal(cuadroGeometry.panelPlacement, 'bottom')
    assert.deepEqual(cuadroGeometry.focusTilts, [-4, -4, 0, 4, 4])
    assert.notEqual(cuadroGeometry.focusedTransform, 'none')
    assert.equal(cuadroGeometry.backdropContainerFilter, 'none')
    assert.match(cuadroGeometry.backdropFilter, /blur\(/)
    assert.equal(cuadroGeometry.horizontalOverflow, false)
    assert.equal(await js('Boolean(document.querySelector("[data-cuadro-hltb] strong"))'), true)
    assert.equal(await js('document.querySelector("[data-cuadro-info-panel]").dataset.cuadroInfoGameId'), 'local:sample-0')

    // Warm both neighbouring card composites before measuring sustained focus
    // navigation. Offscreen Chromium's first GPU-layer allocation is startup work,
    // while this gate protects the repeated controller path users actually feel.
    await key('ArrowRight')
    await waitFor('document.activeElement?.dataset.gridIndex === "1"')
    await key('ArrowLeft')
    await waitFor('document.activeElement?.dataset.gridIndex === "0"')

    const cuadroPerformance = await js(`new Promise((resolve) => {
      const frameIntervals = []
      const inputDelays = []
      const longTasks = []
      const backdropRoot = document.querySelector('.cuadro-backdrop-art')
      let backdropMutations = 0
      const benchmarkStartedAt = performance.now()
      let previousFrame
      let animationFrame
      let moves = 0
      let nextInputAt = performance.now() + 42
      const percentile = (values, fraction) => {
        if (values.length === 0) return 0
        const sorted = [...values].sort((left, right) => left - right)
        return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]
      }
      const sampleFrame = (now) => {
        if (previousFrame !== undefined) frameIntervals.push(now - previousFrame)
        previousFrame = now
        animationFrame = requestAnimationFrame(sampleFrame)
      }
      let observer
      if (typeof PerformanceObserver !== 'undefined') {
        observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            longTasks.push({
              duration: entry.duration,
              startedAfterMs: entry.startTime - benchmarkStartedAt
            })
          }
        })
        try { observer.observe({ entryTypes: ['longtask'] }) } catch {}
      }
      const backdropObserver = new MutationObserver((records) => {
        backdropMutations += records.length
      })
      backdropObserver.observe(backdropRoot, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['data-backdrop-transition-active', 'data-backdrop-game-id']
      })
      animationFrame = requestAnimationFrame(sampleFrame)
      const interval = setInterval(() => {
        const now = performance.now()
        inputDelays.push(Math.max(0, now - nextInputAt))
        nextInputAt = now + 42
        settingsQA.key(moves % 2 === 0 ? 'ArrowRight' : 'ArrowLeft')
        moves++
        if (moves < 30) return
        clearInterval(interval)
        setTimeout(() => {
          cancelAnimationFrame(animationFrame)
          observer?.disconnect()
          backdropObserver.disconnect()
          resolve({
            frames: frameIntervals.length,
            frameP95Ms: percentile(frameIntervals, 0.95),
            frameMaxMs: Math.max(0, ...frameIntervals),
            inputDelayP95Ms: percentile(inputDelays, 0.95),
            longTaskMaxMs: Math.max(0, ...longTasks.map((entry) => entry.duration)),
            longestTaskStartedAfterMs:
              [...longTasks].sort((left, right) => right.duration - left.duration)[0]?.startedAfterMs ?? 0,
            backdropMutations
          })
        }, 450)
      }, 42)
    })`)
    assert.ok(cuadroPerformance.frames >= 45, JSON.stringify(cuadroPerformance))
    assert.ok(cuadroPerformance.frameP95Ms <= 34, JSON.stringify(cuadroPerformance))
    assert.ok(cuadroPerformance.frameMaxMs <= 100, JSON.stringify(cuadroPerformance))
    assert.ok(cuadroPerformance.longTaskMaxMs <= 80, JSON.stringify(cuadroPerformance))
    assert.ok(cuadroPerformance.backdropMutations <= 2, JSON.stringify(cuadroPerformance))

    await key('ArrowRight')
    await waitFor('document.activeElement?.dataset.gridIndex === "1"')
    await waitFor('document.querySelector("[data-cuadro-info-panel]")?.dataset.cuadroInfoGameId === "local:sample-1"')
    await key('ArrowDown')
    await waitFor('document.activeElement?.dataset.gridIndex === "6"')
    assert.equal(
      await js('document.querySelector("[data-cuadro-info-panel]")?.dataset.cuadroInfoGameId'),
      'local:sample-6'
    )
    await window.webContents.capturePage().then((image) =>
      fs.writeFile(path.join(output, 'cuadro-home-1280x720-de.png'), image.toPNG())
    )

    window.setContentSize(1920, 1080)
    await js('document.activeElement?.blur(); settingsQA.focus("[data-cuadro-card=true]")')
    await settle()
    const cuadroFullHd = await js(`(() => {
      const slots = [...document.querySelectorAll('[data-cuadro-slot=true]')].slice(0, 5)
      const rects = slots.map(slot => slot.getBoundingClientRect())
      return {
        aligned: rects.every(rect => Math.abs(rect.top - rects[0].top) <= 1),
        visible: rects.every(rect => rect.left >= 0 && rect.right <= innerWidth),
        horizontalOverflow: document.documentElement.scrollWidth > innerWidth
      }
    })()`)
    assert.deepEqual(cuadroFullHd, { aligned: true, visible: true, horizontalOverflow: false })
    assert.deepEqual(await js('settingsQA.errors'), [])
    await window.webContents.capturePage().then((image) =>
      fs.writeFile(path.join(output, 'cuadro-home-1920x1080-de.png'), image.toPNG())
    )
    await js('settingsQA.setAppearanceAccess(false)')
    await waitFor('document.querySelector(".home-layout[data-home-layout]")?.dataset.homeLayout === "orbit"')
    console.log(`Cuadro Home: fixed five-column rows, generous edges, centre-facing cover tilt, undistorted bottom-drawer HLTB/achievement panel, vertical controller navigation, colour backdrop, warmed focus stress ${cuadroPerformance.frameP95Ms.toFixed(1)} ms p95 / ${cuadroPerformance.frameMaxMs.toFixed(1)} ms max / ${cuadroPerformance.longTaskMaxMs.toFixed(1)} ms longest task / ${cuadroPerformance.backdropMutations} backdrop mutations, and 1280×720/1920×1080 bounds passed.`)
    window.destroy()
    return
  }
  if (uninstalledColorsMode) {
    await js('settingsQA.setPage("appearance")')
    await waitFor('settingsQA.state().headers.includes("presentation")')
    await open('presentation')
    await waitFor('document.querySelectorAll("[data-uninstalled-game-color]").length === 8')

    assert.equal(
      await js('document.querySelector("button[data-uninstalled-game-color=gray]").getAttribute("aria-pressed")'),
      'true',
      'Full gray remains the default presentation'
    )
    await js('settingsQA.focus("[data-uninstalled-game-color=gray]")')
    await key('ArrowRight')
    assert.equal(
      await js('document.activeElement?.dataset.uninstalledGameColor'),
      'soft-gray',
      'Keyboard/controller navigation reaches the soft-gray option'
    )
    await button(0)
    assert.equal(
      await js('document.querySelector("button[data-uninstalled-game-color=soft-gray]").getAttribute("aria-pressed")'),
      'true',
      'Controller activation selects soft gray'
    )
    assert.equal((await state()).savedUninstalledGameColor, 'soft-gray', 'Soft gray persists')
    assert.equal(await js('document.documentElement.dataset.uninstalledGameColor'), 'soft-gray')
    assert.equal((await state()).overflow, false)
    await window.webContents.capturePage().then((image) =>
      fs.writeFile(path.join(output, 'uninstalled-colors-1280-de.png'), image.toPNG())
    )

    await js('settingsQA.showUninstalledLibrary()')
    await waitFor('Boolean(document.querySelector("[data-game-unavailable-locally=true]"))')
    const softGrayPresentation = await js(`(() => {
      const card = document.querySelector('[data-game-unavailable-locally=true]')
      return {
        filter: getComputedStyle(card.querySelector('.game-card-artwork')).filter,
        tintOpacity: getComputedStyle(card.querySelector('[data-uninstalled-game-tint]')).opacity,
        dimOpacity: getComputedStyle(card.querySelector('[data-uninstalled-game-dim]')).opacity,
        badgeDisplay: getComputedStyle(card.querySelector('[data-uninstalled-game-badge]')).display
      }
    })()`)
    assert.match(softGrayPresentation.filter, /grayscale\(0\.48\)/)
    assert.equal(softGrayPresentation.tintOpacity, '0')
    assert.equal(softGrayPresentation.dimOpacity, '0.45')
    assert.notEqual(softGrayPresentation.badgeDisplay, 'none')

    await js('settingsQA.setUninstalledColor("none")')
    await settle()
    const originalPresentation = await js(`(() => {
      const card = document.querySelector('[data-game-unavailable-locally=true]')
      return {
        filter: getComputedStyle(card.querySelector('.game-card-artwork')).filter,
        tintOpacity: getComputedStyle(card.querySelector('[data-uninstalled-game-tint]')).opacity,
        dimOpacity: getComputedStyle(card.querySelector('[data-uninstalled-game-dim]')).opacity,
        badgeDisplay: getComputedStyle(card.querySelector('[data-uninstalled-game-badge]')).display,
        installed: card.dataset.gameInstalled,
        label: card.getAttribute('aria-label')
      }
    })()`)
    assert.equal(originalPresentation.filter, 'none')
    assert.equal(originalPresentation.tintOpacity, '0')
    assert.equal(originalPresentation.dimOpacity, '0')
    assert.equal(originalPresentation.badgeDisplay, 'none')
    assert.equal(originalPresentation.installed, 'false', 'Original presentation does not change installation state')
    assert.match(originalPresentation.label, /Nicht installiert/)
    assert.equal((await state()).savedUninstalledGameColor, 'none', 'Original presentation persists')

    window.setContentSize(1920, 1080)
    await settle()
    assert.equal((await state()).overflow, false)
    await window.webContents.capturePage().then((image) =>
      fs.writeFile(path.join(output, 'uninstalled-original-1920-de.png'), image.toPNG())
    )
    assert.deepEqual(await js('settingsQA.errors'), [])
    console.log('Uninstalled game presentation: eight focusable choices, soft gray, original artwork, persistence, unchanged install state, and 1280×720/1920×1080 layout passed.')
    window.destroy()
    return
  }
  if (premiumAppearanceMode) {
    await js('settingsQA.setPage("appearance")')
    await waitFor('settingsQA.state().headers.includes("theme")')
    await click('theme')
    await waitFor('Boolean(document.querySelector(\'[data-theme-option="cobalt"]\'))')

    assert.equal(await js('document.querySelector(\'[data-theme-option="midnight"]\').disabled'), false)
    assert.equal(await js('document.querySelector(\'[data-theme-option="cobalt"]\').disabled'), true)
    assert.equal(await js('document.querySelectorAll(\'[data-theme-option][disabled]\').length'), 6)
    assert.equal(await js('document.querySelector(\'[data-corner-style-choice="theme"]\').disabled'), false)
    assert.equal(await js('document.querySelector(\'[data-corner-style-choice="square"]\').disabled'), true)
    await js('document.querySelector(\'[data-settings-section="theme"]\').scrollIntoView({ block: "start" })')
    await settle()
    assert.equal((await state()).overflow, false)
    await window.webContents.capturePage().then((image) =>
      fs.writeFile(path.join(output, 'premium-appearance-locked-1280-de.png'), image.toPNG())
    )

    await click('home-layout')
    await waitFor('Boolean(document.querySelector(\'[data-home-style-option="cuadro"]\'))')
    assert.equal(
      await js('document.querySelector(\'[data-home-style-option="cuadro"]\').getAttribute("aria-disabled")'),
      'true'
    )
    assert.equal(await js('document.querySelectorAll(\'[data-home-style-option]\').length'), 7)
    await click('theme')
    await waitFor('Boolean(document.querySelector(\'[data-theme-option="cobalt"]\'))')

    await js('settingsQA.setAppearanceAccess(true)')
    await settle()
    assert.equal(await js('document.querySelector(\'[data-theme-option="cobalt"]\').disabled'), false)
    await js('settingsQA.setTheme("cobalt")')
    await js('settingsQA.setCornerStyle("square")')
    await settle()
    assert.deepEqual(
      await js('[settingsQA.state().theme, settingsQA.state().cornerStyle, settingsQA.state().appliedTheme, settingsQA.state().appliedCornerStyle]'),
      ['cobalt', 'square', 'cobalt', 'square']
    )
    await window.webContents.capturePage().then((image) =>
      fs.writeFile(path.join(output, 'premium-appearance-cobalt-square-1280-de.png'), image.toPNG())
    )

    await js('settingsQA.setTheme("magenta")')
    await js('settingsQA.setCornerStyle("round")')
    window.setContentSize(1920, 1080)
    await settle()
    assert.equal((await state()).overflow, false)
    await window.webContents.capturePage().then((image) =>
      fs.writeFile(path.join(output, 'premium-appearance-magenta-round-1920-de.png'), image.toPNG())
    )

    await js('settingsQA.setAppearanceAccess(false)')
    await settle()
    assert.deepEqual(
      await js('[settingsQA.state().theme, settingsQA.state().cornerStyle, settingsQA.state().appliedTheme, settingsQA.state().appliedCornerStyle]'),
      ['magenta', 'round', 'mt3k', 'theme'],
      'Locked access preserves the preference while applying free appearance values'
    )
    await js('settingsQA.setAppearanceAccess(true)')
    await settle()
    assert.deepEqual(
      await js('[settingsQA.state().appliedTheme, settingsQA.state().appliedCornerStyle]'),
      ['magenta', 'round'],
      'Restored access reapplies the preserved appearance'
    )

    assert.deepEqual(await js('settingsQA.errors'), [])
    console.log('Premium appearance: six locked colours, Cuadro gating, four corner styles, square/round rendering, persistence, live entitlement fallback/restoration, and 1280×720/1920×1080 layout passed.')
    window.destroy()
    return
  }
  if (backgroundMotionPlusMode) {
    const stillSelector = '[data-setting-option="home-backdrop-motion:still"]'
    const driftSelector = '[data-setting-option="home-backdrop-motion:drift"]'
    const cinematicSelector = '[data-setting-option="home-backdrop-motion:cinematic"]'
    const openPresentation = async () => {
      await waitFor('settingsQA.state().headers.includes("presentation")')
      const expanded = await js(
        'document.querySelector(\'[data-settings-section-header="presentation"]\')?.getAttribute("aria-expanded") === "true"'
      )
      if (!expanded) await click('presentation')
      await waitFor(`Boolean(document.querySelector(${JSON.stringify(stillSelector)}))`)
    }

    await js('settingsQA.setPage("appearance")')
    await openPresentation()
    assert.equal(await js(`document.querySelector(${JSON.stringify(stillSelector)}).getAttribute('aria-pressed')`), 'true')
    assert.equal(await js(`document.querySelector(${JSON.stringify(driftSelector)}).dataset.premiumLocked`), 'true')
    assert.equal(await js(`document.querySelector(${JSON.stringify(cinematicSelector)}).dataset.premiumLocked`), 'true')
    await js(
      `document.querySelector(${JSON.stringify(driftSelector)}).scrollIntoView({ block: 'center' })`
    )
    await settle()
    await window.webContents.capturePage().then((image) =>
      fs.writeFile(path.join(output, 'background-motion-plus-locked-1280-de.png'), image.toPNG())
    )

    await js(`settingsQA.focus(${JSON.stringify(driftSelector)})`)
    await button(0)
    assert.equal((await state()).page, 'plus', 'Controller activation opens the ORBIT Plus page')

    await js('settingsQA.setPage("appearance")')
    await openPresentation()
    await js('settingsQA.setBackgroundMotionAccess(true)')
    await settle()
    assert.equal(await js(`document.querySelector(${JSON.stringify(driftSelector)}).dataset.premiumLocked`), undefined)
    await js(`document.querySelector(${JSON.stringify(cinematicSelector)}).click()`)
    await settle()
    assert.equal((await state()).storedBackdropMotion, 'cinematic')
    assert.equal((await state()).savedBackdropMotion, 'cinematic')

    await js('settingsQA.showView("home")')
    await waitFor('Boolean(document.querySelector(".home-backdrop-frame"))')
    assert.equal(
      await js('document.querySelector(".home-backdrop-frame")?.dataset.backdropMotion'),
      'cinematic',
      'An active Plus grant applies the saved background motion'
    )
    await js('settingsQA.setBackgroundMotionAccess(false)')
    await settle()
    assert.equal(
      await js('document.querySelector(".home-backdrop-frame")?.dataset.backdropMotion'),
      'still',
      'Losing Plus access stops background motion immediately'
    )
    assert.equal((await state()).storedBackdropMotion, 'cinematic', 'The premium preference is preserved')
    await js('settingsQA.setBackgroundMotionAccess(true)')
    await settle()
    assert.equal(
      await js('document.querySelector(".home-backdrop-frame")?.dataset.backdropMotion'),
      'cinematic',
      'Restored access reapplies the preserved preference'
    )

    window.setContentSize(1920, 1080)
    await settle()
    assert.equal((await state()).overflow, false)
    await window.webContents.capturePage().then((image) =>
      fs.writeFile(path.join(output, 'background-motion-plus-active-home-1920-de.png'), image.toPNG())
    )
    assert.deepEqual(await js('settingsQA.errors'), [])
    console.log('Background motion Plus gate: locked discovery, controller upgrade path, persistence, live entitlement loss/restoration, and 1280×720/1920×1080 layout passed.')
    window.destroy()
    return
  }
  if (textScaleMode) {
    await js('settingsQA.setPage("appearance")')
    await waitFor('settingsQA.state().headers.includes("text-size")')
    await click('text-size')
    assert.equal((await state()).textScale, 100)
    await js('settingsQA.focus("#settings-text-scale")')
    await button(15)
    assert.equal((await state()).textScale, 101, 'D-pad right adjusts the range without moving focus')
    assert.equal((await state()).focusedId, 'settings-text-scale')
    await key('ArrowLeft')
    assert.equal((await state()).textScale, 100)
    await button(14)
    assert.equal((await state()).textScale, 100, 'Minimum is clamped')
    await button(0)
    assert.equal(await js('Boolean(document.querySelector("[data-gamepad-keyboard]"))'), false)
    await key('ArrowDown')
    assert.notEqual((await state()).focusedId, 'settings-text-scale', 'Down leaves the range')

    const beforeBurst = await js('settingsQA.savedScales.length')
    await js('Promise.all(Array.from({ length: 50 }, (_, i) => settingsQA.setScale(101 + i)))')
    assert.equal((await state()).savedScale, 150)
    assert.equal(await js('settingsQA.savedScales.length'), beforeBurst + 1, 'Continuous changes produce one durable save')
    assert.equal(await js('settingsQA.cache()'), 150)
    await js('settingsQA.hydrate().then(() => null)')
    assert.equal((await state()).textScale, 150, 'Persisted scale survives hydration')
    await js('settingsQA.failTextSave(true); settingsQA.setScale(137).catch(() => {})')
    await settle()
    assert.equal((await state()).scaleSaveState, 'error')
    assert.equal((await state()).textScale, 137, 'Failed save retains the preview and offers retry')
    await js('settingsQA.failTextSave(false); document.querySelector("[data-text-scale-retry]").click()')
    await settle()
    assert.equal((await state()).savedScale, 137)
    await js('document.querySelector("[data-text-scale-reset]").click()')
    await settle()
    assert.equal((await state()).textScale, 100)
    await js('settingsQA.legacyScale(); settingsQA.hydrate().then(() => null)')
    assert.equal((await state()).textScale, 100, 'Legacy settings retain the existing text size')

    await js(`(() => {
      const probe = document.createElement('div'); probe.id = 'font-probe';
      probe.style.cssText = 'position:absolute;left:-2000px;top:0;width:32rem';
      probe.innerHTML = '<span class="text-[10px]">Small</span><p class="text-sm">Body</p><div class="text-base"><span class="text-[0.85em]">Relative</span></div>';
      document.body.append(probe);
    })()`)
    const measure = () => js(`(() => { const root = document.querySelector('#font-probe'); return { width: root.getBoundingClientRect().width, fonts: [...root.querySelectorAll('span,p,div')].map(e => parseFloat(getComputedStyle(e).fontSize)), lineHeight: parseFloat(getComputedStyle(root.querySelector('p')).lineHeight), root: parseFloat(getComputedStyle(document.documentElement).fontSize) } })()`)
    const baseline = await measure()
    assert.deepEqual(baseline.fonts.map(x => Math.round(x * 10) / 10), [10, 14, 16, 13.6])
    for (const scale of [125, 150]) {
      await js(`settingsQA.setScale(${scale})`)
      const enlarged = await measure()
      baseline.fonts.forEach((size, i) => assert.ok(Math.abs(enlarged.fonts[i] - size * scale / 100) < 0.02, 'Every font scales exactly once'))
      assert.equal(enlarged.width, baseline.width, 'Layout rem dimensions remain stable')
      assert.equal(enlarged.root, baseline.root, 'Root font size remains stable')
      assert.equal(enlarged.lineHeight, baseline.lineHeight * scale / 100)
    }
    await js('document.querySelector("#font-probe").remove()')
    await key('Escape')
    for (const [width, height, language, density, theme] of [[1280, 720, 'de', 'standard', 'midnight'], [1920, 1080, 'en', 'compact', 'monochrome']]) {
      window.setContentSize(width, height)
      await js(`settingsQA.setLanguage('${language}'); document.documentElement.dataset.density = '${density}'; document.documentElement.dataset.theme = '${theme}'`)
      for (const page of viewsOnly ? [] : ['appearance', 'experience', 'plus', 'libraries', 'hardware', 'updates', 'system']) {
        console.log(`Text 150%: ${page}, ${width} × ${height}, ${language}`)
        await js(`settingsQA.setPage('${page}')`)
        await waitFor('settingsQA.state().headers.length > 0')
        await settle()
        const navFits = await js('[...document.querySelectorAll("[data-settings-page]")].every(e => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth })')
        assert.equal(navFits, true, 'All categories fit with enlarged text')
        for (const id of (await state()).headers) {
          await open(id)
          assert.deepEqual((await state()).expanded, [id])
          assert.equal(await js(`(() => { const el = document.getElementById('settings-${id}-panel'); return el.scrollWidth <= el.clientWidth + 1 })()`), true, `${page}/${id} fits at 150% and ${width}`)
          if (id === 'text-size') {
            await js('settingsQA.focus("#settings-text-scale")')
            await settle()
            assert.equal(await js('(() => { const r = document.activeElement.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight })()'), true, 'The focused slider remains visible')
            await window.webContents.capturePage().then(image => fs.writeFile(path.join(output, `text-size-${width}-${language}.png`), image.toPNG()))
          }
          await key('Escape')
          assert.equal((await state()).focused, id)
        }
      }
      for (const view of ['home', 'library', 'store', 'details', 'onboarding']) {
        console.log(`Text 150%: ${view}, ${width} × ${height}, ${language}`)
        await js(`settingsQA.showView('${view}')`)
        await settle()
        assert.deepEqual(await js('settingsQA.errors'), [])
        assert.equal((await state()).overflow, false, `${view} has no horizontal overflow`)
        if (view === 'home') assert.equal(await js('document.querySelector(".home-backdrop-art")?.textContent.trim()'), '', 'Decorative artwork has no overlapping fallback title')
        await window.webContents.capturePage().then(image => fs.writeFile(path.join(output, `text-size-${view}-${width}.png`), image.toPNG()))
        if (view === 'home') {
          for (const layout of ['rolling', 'float', 'coresense', 'xmode']) {
            await js(`settingsQA.setLayout('${layout}')`)
            await settle()
            assert.deepEqual(await js('settingsQA.errors'), [])
            await window.webContents.capturePage().then(image => fs.writeFile(path.join(output, `text-size-home-${layout}-${width}.png`), image.toPNG()))
          }
          await js('settingsQA.setLayout("orbit")')
        }
      }
      await js('settingsQA.showView("settings"); settingsQA.notification()')
      await settle()
      await window.webContents.capturePage().then(image => fs.writeFile(path.join(output, `text-size-notification-${width}.png`), image.toPNG()))
      await js('settingsQA.clearNotifications()')
    }
    assert.deepEqual(await js('settingsQA.errors'), [])
    console.log(`Text scale: live typography, keyboard/controller slider, bounds, batched saving, save error/retry, reset, cache/hydration, legacy defaults, ${viewsOnly ? 'representative main views' : 'all settings and representative main views'} at 150% passed.`)
    window.destroy()
    return
  }
  assert.deepEqual((await state()).expanded, [])
  assert.equal((await state()).headers.length, 12, `experience headers: ${(await state()).headers.join(", ")}`)
  await key('ArrowDown')
  assert.equal((await state()).focused, 'attract-mode', 'Down enters the first topic from the category')
  await key('ArrowDown')
  assert.equal((await state()).focused, 'captures')
  await key('ArrowDown')
  assert.equal((await state()).focused, 'visibility')
  await key('ArrowDown')
  assert.equal((await state()).focused, 'sound')
  await key('Enter')
  assert.deepEqual((await state()).expanded, ['sound'])
  await key('ArrowDown')
  assert.equal(await js('document.activeElement.closest("[data-settings-section]").dataset.settingsSection'), 'sound')
  assert.equal((await state()).focused, null, 'Down enters sound controls')
  await key('ArrowUp')
  assert.equal((await state()).focused, 'sound', 'Up returns from the first control to its topic')
  await js('settingsQA.focus("#settings-sound-panel [data-setting-toggle=gameTitleMusic]")')
  await key('ArrowDown')
  assert.equal((await state()).focused, 'notifications', 'Down from the last setting reaches the next topic')
  await key('Escape')
  assert.deepEqual((await state()).expanded, [])
  assert.equal((await state()).focused, 'sound', 'Back restores the section header')
  assert.equal((await state()).exited, 0)
  await window.webContents.capturePage().then((image) => fs.writeFile(path.join(output, 'experience-1280-de.png'), image.toPNG()))
  await click('sound')
  await click('notifications')
  assert.deepEqual((await state()).expanded, ['notifications'], 'Only one topic is open')
  assert.equal((await state()).hiddenFocusable, 0)
  await click('language')
  await js('settingsQA.focus("#settings-language-panel [data-focusable]")')
  await key('Enter')
  assert.equal((await state()).savedLanguage, 'en', 'The existing setting is saved from the open panel')
  await key('Escape')
  await js('settingsQA.showPlusCommerce()')
  await key(']')
  await waitFor('settingsQA.state().headers.includes("plus")')
  assert.equal((await state()).page, 'plus', 'Trigger-equivalent input still changes category')
  assert.equal((await state()).activeTab, 'plus', JSON.stringify({ state: await state(), active: await js('document.activeElement?.outerHTML'), errors: await js('settingsQA.errors') }))
  assert.deepEqual((await state()).expanded, ['plus'], 'The sole ORBIT Plus topic opens automatically')
  assert.equal(await js('document.querySelectorAll("[data-orbit-plus-feature]").length'), 9, 'All nine Plus benefits are listed individually')
  assert.equal(await js('document.querySelectorAll("[data-orbit-plus-member-benefit]").length'), 4, 'Membership extras remain visibly separated')
  assert.match(await js('document.body.textContent'), /Cuadro TV Launcher/, 'The premium TV layout is advertised')
  assert.match(await js('document.body.textContent'), /Custom launcher music/, 'Custom launcher music is advertised')
  assert.match(await js('document.body.textContent'), /€19\.99/, 'The live annual price is visible')
  assert.match(await js('document.body.textContent'), /€49\.99/, 'The live lifetime price is visible')
  await window.webContents.capturePage().then((image) => fs.writeFile(path.join(output, 'orbit-plus-overview-1280-en.png'), image.toPNG()))
  await js('document.querySelector("[data-orbit-plus-feature]")?.scrollIntoView({ block: "center" })')
  await settle()
  await window.webContents.capturePage().then((image) => fs.writeFile(path.join(output, 'orbit-plus-features-1280-en.png'), image.toPNG()))
  await js('settingsQA.enableManualAudio()')
  await settle()
  assert.match(await js('document.body.textContent'), /Monthly plan/, 'The active Patreon grant is identified as a monthly plan')
  assert.match(await js('document.body.textContent'), /paid through .*offline protected until/, 'Billing end and the longer offline protection are shown separately')
  await js('settingsQA.enableOfflineManualAudio()')
  await settle()
  assert.match(await js('document.body.textContent'), /Grace period/, 'A failed offline recheck is shown as grace instead of revocation')
  assert.equal(await js('settingsQA.hasPlusFeature("manual-audio")'), true, 'Manual audio remains available during offline grace')

  for (const [width, height, language, density] of [[1280, 720, 'de', 'standard'], [1920, 1080, 'en', 'compact']]) {
    window.setContentSize(width, height)
    await js(`settingsQA.setLanguage('${language}'); document.documentElement.dataset.density = '${density}'`)
    for (const page of experienceOnly ? ['experience'] : ['appearance', 'experience', 'plus', 'libraries', 'hardware', 'updates', 'system']) {
      console.log(`Checking ${page} at ${width} × ${height} (${language}, ${density})`)
      await js(`settingsQA.setPage('${page}')`)
      await settle()
      await waitFor('settingsQA.state().headers.length > 0')
      assert.equal((await state()).headers.length, { appearance: 8, experience: 12, plus: 1, libraries: 9, hardware: 4, updates: 3, system: 4 }[page], `${page} headers: ${(await state()).headers.join(", ")}`)
      assert.equal((await state()).overflow, false, `${page} has no horizontal overflow`)
      for (const id of (await state()).headers) {
        await open(id)
        assert.deepEqual((await state()).expanded, [id])
        assert.equal((await state()).hiddenFocusable, 0)
        const panelFits = await js(`(() => { const el = document.getElementById('settings-${id}-panel'); return el.scrollWidth <= el.clientWidth + 1 })()`)
        assert.equal(panelFits, true, `${page}/${id} fits at ${width}`)
        await key('Escape')
        assert.equal((await state()).focused, id)
      }
    }
  }
  // Switching topics must preserve a draft; closing a topic must remove its inputs from navigation.
  await js('settingsQA.setPage("libraries")')
  await settle()
  await waitFor('settingsQA.state().headers.includes("retro-achievements")')
  await click('retro-achievements')
  await js(`(() => { const input = document.querySelector('#settings-retro-achievements-panel input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Draft player'); input.dispatchEvent(new Event('input', { bubbles: true })); })()`)
  await click('store-region')
  await click('retro-achievements')
  assert.equal(await js('document.querySelector("#settings-retro-achievements-panel input").value'), 'Draft player')
  // xCloud and Moonlight: both off by default; enabling reveals their options/not-installed notice.
  await js('settingsQA.setLanguage("en")')
  await settle()
  await click('xcloud')
  assert.equal(await js('document.querySelector("[data-setting-toggle=xCloudEnabled]").getAttribute("aria-pressed")'), 'false', 'xCloud is off by default')
  assert.equal(await js('document.querySelector("[data-xcloud-options]") === null'), true, 'xCloud options stay hidden while off')
  await js('document.querySelector("[data-setting-toggle=xCloudEnabled]").click()')
  await settle()
  assert.equal(await js('document.querySelector("[data-xcloud-options]") !== null'), true, 'Turning xCloud on reveals catalog controls')
  await js('document.querySelector("[data-setting-toggle=xCloudEnabled]").click()')
  await settle()
  assert.equal(await js('document.querySelector("[data-xcloud-options]") === null'), true, 'Turning xCloud off hides options again')
  await click('moonlight')
  assert.equal(await js('document.querySelector("[data-setting-toggle=moonlightEnabled]").getAttribute("aria-pressed")'), 'false', 'Moonlight is off by default')
  assert.equal(await js('document.querySelector("[data-moonlight-options]") === null'), true, 'Moonlight options stay hidden while off')
  await js('document.querySelector("[data-setting-toggle=moonlightEnabled]").click()')
  await settle()
  assert.equal(await js('document.querySelector("[data-moonlight-missing]") !== null'), true, 'Missing Moonlight shows install instructions')
  assert.match(await js('document.getElementById("settings-moonlight-panel").textContent'), /moonlight-qt/)
  await js('document.querySelector("[data-setting-toggle=moonlightEnabled]").click()')
  await settle()
  assert.equal(await js('document.querySelector("[data-moonlight-options]") === null'), true, 'Turning Moonlight off hides options again')
  // Lossless Scaling: only the switch while off; defaults, close option and detection once on.
  await js('settingsQA.setPage("experience"); settingsQA.setLanguage("en")')
  await settle()
  await waitFor('settingsQA.state().headers.includes("lossless-scaling")')
  // Steam client options live with the other launch-behavior switches.
  await click('launch-behavior')
  const launchToggles = await js('[...document.querySelectorAll("#settings-launch-behavior-panel [data-setting-toggle]")].map(e => e.dataset.settingToggle)')
  assert.deepEqual(launchToggles.slice(-2), ['steamWarmupEnabled', 'steamDesktopModeEnabled'], 'Steam warm-up and desktop mode follow the launcher switches')
  assert.match(await js('document.getElementById("settings-launch-behavior-panel").textContent'), /Warm up Steam in the background/)
  assert.match(await js('document.getElementById("settings-launch-behavior-panel").textContent'), /Open Steam in desktop mode/)
  await key('Escape')
  await click('lossless-scaling')
  const losslessToggles = () => js('[...document.querySelectorAll("#settings-lossless-scaling-panel [data-setting-toggle]")].map(e => e.dataset.settingToggle)')
  assert.deepEqual(await losslessToggles(), ['losslessScalingEnabled'], 'Only the main switch while Lossless Scaling is off')
  assert.match(await js('document.getElementById("settings-lossless-scaling-panel").textContent'), /paid Steam app/, 'The ownership hint is visible')
  await js('document.querySelector("[data-setting-toggle=losslessScalingEnabled]").click()')
  await settle()
  assert.deepEqual(await losslessToggles(), ['losslessScalingEnabled', 'losslessScalingDefaultForGames', 'losslessScalingCloseOnExit'])
  assert.equal(await js('document.querySelector("[data-setting-toggle=losslessScalingDefaultForGames]").getAttribute("aria-pressed")'), 'false', 'New games stay off by default')
  assert.equal(await js('document.querySelector("[data-setting-toggle=losslessScalingCloseOnExit]").getAttribute("aria-pressed")'), 'true', 'Closing what the launcher started is on by default')
  assert.match(await js('document.getElementById("settings-lossless-scaling-panel").textContent'), /LosslessScaling\.exe was not found/)
  assert.equal((await state()).hiddenFocusable, 0)
  await js('document.getElementById("settings-lossless-scaling-panel").scrollIntoView({ block: "center" })')
  await settle()
  await window.webContents.capturePage().then((image) => fs.writeFile(path.join(output, 'lossless-scaling-1920-en.png'), image.toPNG()))
  await js('document.querySelector("[data-setting-toggle=losslessScalingEnabled]").click()')
  await settle()
  assert.deepEqual(await losslessToggles(), ['losslessScalingEnabled'], 'Turning it off hides the options again')
  await key('Escape')
  // FSR 4.1 Lite: solo el interruptor apagado; al encenderlo salen las opciones.
  await click('fsr4-lite')
  const fsrToggles = () => js('[...document.querySelectorAll("#settings-fsr4-lite-panel [data-setting-toggle]")].map(e => e.dataset.settingToggle)')
  assert.deepEqual(await fsrToggles(), ['fsr4LiteEnabled'], 'Only the main switch while FSR 4.1 Lite is off')
  assert.match(await js('document.getElementById("settings-fsr4-lite-panel").textContent'), /single-player/)
  await js('document.querySelector("[data-setting-toggle=fsr4LiteEnabled]").click()')
  await settle()
  assert.deepEqual(await fsrToggles(), ['fsr4LiteEnabled', 'fsr4LiteAutoUpdate', 'fsr4LiteOverlayDefault'])
  assert.equal(await js('document.querySelector("[data-setting-toggle=fsr4LiteAutoUpdate]").getAttribute("aria-pressed")'), 'true', 'OptiScaler updates stay on by default')
  assert.equal(await js('document.querySelector("[data-setting-toggle=fsr4LiteOverlayDefault]").getAttribute("aria-pressed")'), 'false', 'The FPS overlay stays off by default')
  const fsrPanel = 'document.getElementById("settings-fsr4-lite-panel").textContent'
  assert.match(await js(fsrPanel), /ROG Ally Life/)
  assert.match(await js(fsrPanel), /GPL-3\.0/)
  assert.match(await js(fsrPanel), /Game Pass/)
  assert.equal(await js('(() => { const el = document.getElementById("settings-fsr4-lite-panel"); return el.scrollWidth <= el.clientWidth + 1 })()'), true, 'FSR 4.1 Lite panel fits when on')
  await js('document.querySelector("[data-setting-toggle=fsr4LiteEnabled]").click()')
  await settle()
  assert.deepEqual(await fsrToggles(), ['fsr4LiteEnabled'], 'Turning FSR 4.1 Lite off hides the options again')
  // OLED care: only the switch while off; idle time and mode once on.
  await waitFor('settingsQA.state().headers.includes("oled-care")')
  await click('oled-care')
  const oledToggles = () => js('[...document.querySelectorAll("#settings-oled-care-panel [data-setting-toggle]")].map(e => e.dataset.settingToggle)')
  assert.deepEqual(await oledToggles(), ['oledCareEnabled'], 'Only the main switch while OLED care is off')
  assert.equal(await js(`document.querySelector('[data-oled-care-options]') === null`), true, 'Idle time and mode stay hidden while off')
  assert.equal(await js('document.querySelector("[data-setting-toggle=oledCareEnabled]").getAttribute("aria-pressed")'), 'false', 'OLED care is off by default')
  await js('document.querySelector("[data-setting-toggle=oledCareEnabled]").click()')
  await settle()
  assert.equal(await js(`document.querySelector('[data-oled-care-idle]') !== null && document.querySelector('[data-oled-care-mode]') !== null`), true, 'Turning OLED care on shows idle time and mode')
  assert.equal(await js(`document.querySelector('[data-oled-care-minutes="3"]').getAttribute('aria-pressed')`), 'true', 'Three minutes is the default idle time')
  assert.equal(await js(`document.querySelector('[data-oled-care-mode-value="black"]').getAttribute('aria-pressed')`), 'true', 'Full black is the default mode')
  assert.match(await js('document.getElementById("settings-oled-care-panel").textContent'), /Games are left alone/)
  assert.equal((await state()).hiddenFocusable, 0)
  await js('document.querySelector("[data-setting-toggle=oledCareEnabled]").click()')
  await settle()
  assert.equal(await js(`document.querySelector('[data-oled-care-options]') === null`), true, 'Turning OLED care off hides the options again')
  await key('Escape')
  await js('settingsQA.setPage("experience"); settingsQA.setLanguage("de")')
  await settle()
  await waitFor('settingsQA.state().headers.includes("sound")')
  await click('sound')
  await window.webContents.capturePage().then((image) => fs.writeFile(path.join(output, 'sound-1920-de.png'), image.toPNG()))
  await js('settingsQA.focus("[data-ui-audio-remove=navigate]"); document.querySelector("[data-ui-audio-remove=navigate]").click()')
  await settle()
  assert.equal(await js('document.activeElement?.dataset.uiAudioSelect'), 'navigate', 'Removing a custom sound restores focus to its file picker')
  await key('Escape')
  await button(7)
  assert.equal((await state()).page, 'plus', 'RT changes category')
  await waitFor('settingsQA.state().headers.includes("plus")')
  await button(6)
  assert.equal((await state()).page, 'experience', 'LT changes category')
  await waitFor('settingsQA.state().headers.includes("sound")')
  await button(13)
  assert.equal((await state()).focused, 'attract-mode', 'D-pad enters topic list')
  await button(0)
  assert.deepEqual((await state()).expanded, ['attract-mode'], 'A opens topic')
  await button(1)
  assert.deepEqual((await state()).expanded, [], 'B closes topic')
  assert.equal((await state()).focused, 'attract-mode')
  await key('Escape')
  assert.equal((await state()).exited, 1, 'Back exits normally once the topic is closed')
  assert.deepEqual(await js('settingsQA.errors'), [])
  console.log(`Settings: ${experienceOnly ? 'Experience topics' : 'all 33 topics'}, exclusive expansion, saving, draft retention, hidden focus, keyboard/controller/category/back navigation, and 720p/1080p layout passed.`)
  window.destroy()
}

main()
  .then(() => {
    if (app) app.quit()
  })
  .catch((error) => {
    console.error(error)
    if (app) app.exit(1)
    else process.exitCode = 1
  })
