import { normalizeAttractIdleMinutes } from '@shared/attractModePolicy'
import { isFsr4RenderScale } from '@shared/fsr4LitePolicy'
import { normalizeOledCareIdleMinutes, normalizeOledCareMode } from '@shared/oledCarePolicy'
import {
  IN_GAME_LIGHTWEIGHT_MODE_DEFAULT,
  normalizeInGameLightweightMode
} from '@shared/inGamePerformancePolicy'
import { validateRommServerUrl } from '@shared/rommPolicy'
import { DEFAULT_LANGUAGE, normalizeLanguage } from '@shared/language'
import Store from 'electron-store'
import { migrateMt3kTheme } from './mt3kThemeMigration'
import { normalizeGeForceNowLaunchMode } from '@shared/geforceNow'
import { isSteamDesktopModeEnabled, isSteamWarmupEnabled } from './steam/steamClientLaunchPolicy'
import { isMoonlightSupportedPlatform, normalizeMoonlightHosts } from '@shared/moonlight'
import { normalizeTextScale, TEXT_SCALE_DEFAULT } from '@shared/textScale'
import {
  DEFAULT_AUDIO_CUE_PRESETS,
  isCornerStyleId,
  isHomeLayoutId,
  isThemeId,
  type OrbitSettings
} from '@shared/ipc'
import {
  GAME_TITLE_MUSIC_ENABLED_DEFAULT,
  GAME_TITLE_MUSIC_DELAY_DEFAULT,
  GAME_TITLE_MUSIC_FADE_DEFAULT,
  GAME_TITLE_MUSIC_VOLUME_DEFAULT,
  normalizeGameTitleMusicDelay,
  normalizeGameTitleMusicFade,
  normalizeGameTitleMusicVolume
} from '@shared/gameTitleMusic'
import {
  LAUNCHER_MUSIC_ENABLED_DEFAULT,
  LAUNCHER_MUSIC_SOURCE_DEFAULT,
  LAUNCHER_MUSIC_VOLUME_DEFAULT,
  isLauncherMusicSource,
  normalizeLauncherMusicVolume
} from '@shared/launcherMusic'

const defaults: OrbitSettings = {
  attractModeEnabled: false,
  attractModeIdleMinutes: 5,
  oledCareEnabled: false,
  oledCareIdleMinutes: 3,
  oledCareMode: 'black',
  captureShelfEnabled: false,
  launchProfilesEnabled: false,
  performanceProfilesEnabled: false,
  losslessScalingEnabled: false,
  losslessScalingDefaultForGames: false,
  losslessScalingCloseOnExit: true,
  fsr4LiteEnabled: false,
  // La biblioteca de Amazon Games nace apagada: se activa en Ajustes y solo Windows.
  amazonLibraryEnabled: false,
  fsr4LiteAutoUpdate: true,
  fsr4LiteOverlayDefault: false,
  fsr4LiteRenderScaleDefault: 'game',
  backgroundModeEnabled: true,
  startWithWindows: false,
  theme: 'mt3k',
  cornerStyle: 'theme',
  profileAvatar: 'orbit',
  homeLayout: 'orbit',
  gameCardSize: 'standard',
  libraryGridColumns: 6,
  uninstalledGameColor: 'gray',
  showSteamSharedGames: true,
  mergeCrossStoreDuplicates: false,
  favoriteGameIds: [],
  customLibraries: [],
  excludedGameIds: [],
  backdropIntensity: 'balanced',
  homeBackdropMode: 'focus',
  homeBackdropMotion: 'drift',
  homeCardBubbleEffect: true,
  startupAnimationMode: 'orbit',
  dockTheme: 'standard',
  dockSize: 'standard',
  dockMotion: 'standard',
  uiDensity: 'standard',
  textScale: TEXT_SCALE_DEFAULT,
  language: DEFAULT_LANGUAGE,
  audioPreset: 'orbit',
  audioCuePresets: { ...DEFAULT_AUDIO_CUE_PRESETS },
  hasCompletedOnboarding: false,
  storeRegion: 'eu',
  showStoreTab: true,
  showFriendsHub: true,
  showHomeBanners: true,
  showAchievements: true,
  backgroundTrailers: true,
  launcherMusic: LAUNCHER_MUSIC_ENABLED_DEFAULT,
  launcherMusicVolume: LAUNCHER_MUSIC_VOLUME_DEFAULT,
  launcherMusicSource: LAUNCHER_MUSIC_SOURCE_DEFAULT,
  gameTitleMusic: GAME_TITLE_MUSIC_ENABLED_DEFAULT,
  gameTitleMusicVolume: GAME_TITLE_MUSIC_VOLUME_DEFAULT,
  gameTitleMusicDelaySeconds: GAME_TITLE_MUSIC_DELAY_DEFAULT,
  gameTitleMusicFadeSeconds: GAME_TITLE_MUSIC_FADE_DEFAULT,
  gameCardPrimaryAction: 'launch',
  geForceNowLaunchMode: 'web',
  xCloudEnabled: false,
  moonlightEnabled: false,
  moonlightHosts: [],
  closeLaunchersAfterGame: false,
  // Windows only: start Steam minimized after launch so the first Steam game skips its cold start.
  steamWarmupEnabled: true,
  // Windows only: steam.exe started by MT3K gets -nobigpicture; the user's StartupMode is untouched.
  steamDesktopModeEnabled: true,
  inGameLightweightMode: IN_GAME_LIGHTWEIGHT_MODE_DEFAULT,
  notificationsEnabled: true,
  notificationPosition: 'top-right',
  notificationMotion: 'slide',
  appUpdateAutoDownload: true,
  retroRomDirectories: [],
  retroSystemEmulators: {},
  rommEnabled: false,
  rommServerUrl: undefined,
  playstationRemotePlayPreference: 'auto',
  hardwareControlEnabled: false,
  hardwareControlButton: 'menu',
  hardwareControlHoldSeconds: 2,
  // El menú de pausa nace apagado: sin toggle no hay UDP ni cambios al cfg.
  consoleRecoveryEnabled: false,
  retroPauseMenuEnabled: false,
  // El backlog nace apagado: sin interruptor no hay vista, estados ni editor de tiempo.
  backlogEnabled: false,
  guestModeEnabled: false
}

export const settingsStore = new Store<OrbitSettings>({
  name: 'orbit-settings',
  defaults,
  watch: true
})

const LEGACY_RETRO_ACHIEVEMENTS_API_KEY = 'retroAchievementsWebApiKey'
const LEGACY_STEAM_GRID_DB_TOKEN = 'steamGridDbApiKey'
const LEGACY_STEAM_WEB_API_KEY = 'steamWebApiKey'
const GUEST_MODE_PIN_HASH = 'guestModePinHash'
const GUEST_MODE_LOCKOUT = 'guestModeLockout'
const legacySettingsStore = settingsStore as unknown as Store<Record<string, unknown>>

const migratedTheme = migrateMt3kTheme(
  legacySettingsStore.get('theme'),
  legacySettingsStore.get('mt3kThemeMigration')
)
if (
  legacySettingsStore.get('theme') !== migratedTheme.theme ||
  legacySettingsStore.get('mt3kThemeMigration') !== migratedTheme.mt3kThemeMigration
) {
  legacySettingsStore.set(migratedTheme)
}

const storedHomeLayout = legacySettingsStore.get('homeLayout')
if (!isHomeLayoutId(storedHomeLayout)) {
  legacySettingsStore.set('homeLayout', 'orbit')
}

/**
 * Renderer-facing settings must never inherit credentials left by an older
 * ORBIT build. The vault migrates this legacy value once OS encryption is
 * available; until then it remains main-process-only.
 */
export function publicSettingsSnapshot(): OrbitSettings {
  const snapshot = { ...legacySettingsStore.store }
  delete snapshot.mt3kThemeMigration
  snapshot.theme = isThemeId(snapshot.theme) ? snapshot.theme : 'mt3k'
  snapshot.cornerStyle = isCornerStyleId(snapshot.cornerStyle) ? snapshot.cornerStyle : 'theme'
  snapshot.homeLayout = isHomeLayoutId(snapshot.homeLayout) ? snapshot.homeLayout : 'orbit'
  snapshot.attractModeEnabled = snapshot.attractModeEnabled === true
  snapshot.oledCareEnabled = snapshot.oledCareEnabled === true
  snapshot.oledCareIdleMinutes = normalizeOledCareIdleMinutes(snapshot.oledCareIdleMinutes)
  snapshot.oledCareMode = normalizeOledCareMode(snapshot.oledCareMode)
  snapshot.captureShelfEnabled = snapshot.captureShelfEnabled === true
  // Per-game performance profiles are Windows-only: elsewhere the toggle reads as off.
  snapshot.performanceProfilesEnabled =
    process.platform === 'win32' && snapshot.performanceProfilesEnabled === true
  snapshot.inGameLightweightMode = normalizeInGameLightweightMode(snapshot.inGameLightweightMode)
  // El backlog es solo una función local de biblioteca: nace apagada y no
  // depende de la plataforma.
  snapshot.backlogEnabled = snapshot.backlogEnabled === true
  snapshot.rommEnabled = snapshot.rommEnabled === true
  const validatedRommUrl = validateRommServerUrl(snapshot.rommServerUrl)
  snapshot.rommServerUrl = validatedRommUrl.ok ? validatedRommUrl.url : undefined
  // Lossless Scaling is Windows-only: elsewhere the feature reads as off everywhere.
  snapshot.losslessScalingEnabled =
    process.platform === 'win32' && snapshot.losslessScalingEnabled === true
  snapshot.losslessScalingDefaultForGames = snapshot.losslessScalingDefaultForGames === true
  snapshot.losslessScalingCloseOnExit = snapshot.losslessScalingCloseOnExit !== false
  // FSR 4.1 Lite es solo Windows: en otro sistema el interruptor se lee apagado.
  snapshot.consoleRecoveryEnabled = process.platform === 'win32' && snapshot.consoleRecoveryEnabled === true
  snapshot.fsr4LiteEnabled = process.platform === 'win32' && snapshot.fsr4LiteEnabled === true
  // La biblioteca de Amazon Games también: solo lectura de una base local de Windows.
  snapshot.amazonLibraryEnabled =
    process.platform === 'win32' && snapshot.amazonLibraryEnabled === true
  snapshot.fsr4LiteAutoUpdate = snapshot.fsr4LiteAutoUpdate !== false
  snapshot.steamWarmupEnabled = isSteamWarmupEnabled(process.platform, snapshot.steamWarmupEnabled)
  snapshot.steamDesktopModeEnabled = isSteamDesktopModeEnabled(process.platform, snapshot.steamDesktopModeEnabled)
  snapshot.fsr4LiteOverlayDefault = snapshot.fsr4LiteOverlayDefault === true
  snapshot.fsr4LiteRenderScaleDefault = isFsr4RenderScale(snapshot.fsr4LiteRenderScaleDefault)
    ? snapshot.fsr4LiteRenderScaleDefault
    : 'game'
  snapshot.attractModeIdleMinutes = normalizeAttractIdleMinutes(snapshot.attractModeIdleMinutes)
  snapshot.language = normalizeLanguage(snapshot.language)
  snapshot.textScale = normalizeTextScale(snapshot.textScale)
  snapshot.geForceNowLaunchMode = normalizeGeForceNowLaunchMode(snapshot.geForceNowLaunchMode)
  snapshot.xCloudEnabled = snapshot.xCloudEnabled === true
  // Moonlight streaming is Windows-only: elsewhere it always reads as off.
  snapshot.moonlightEnabled =
    isMoonlightSupportedPlatform(process.platform) && snapshot.moonlightEnabled === true
  snapshot.moonlightHosts = normalizeMoonlightHosts(snapshot.moonlightHosts)
  snapshot.launcherMusic = snapshot.launcherMusic ?? LAUNCHER_MUSIC_ENABLED_DEFAULT
  snapshot.launcherMusicVolume = normalizeLauncherMusicVolume(snapshot.launcherMusicVolume)
  snapshot.launcherMusicSource = isLauncherMusicSource(snapshot.launcherMusicSource)
    ? snapshot.launcherMusicSource
    : LAUNCHER_MUSIC_SOURCE_DEFAULT
  snapshot.gameTitleMusicVolume = normalizeGameTitleMusicVolume(
    snapshot.gameTitleMusicVolume
  )
  snapshot.gameTitleMusicDelaySeconds = normalizeGameTitleMusicDelay(
    snapshot.gameTitleMusicDelaySeconds
  )
  snapshot.gameTitleMusicFadeSeconds = normalizeGameTitleMusicFade(
    snapshot.gameTitleMusicFadeSeconds
  )
  delete snapshot[LEGACY_RETRO_ACHIEVEMENTS_API_KEY]
  delete snapshot[LEGACY_STEAM_GRID_DB_TOKEN]
  delete snapshot[LEGACY_STEAM_WEB_API_KEY]
  delete snapshot['rommToken']
  delete snapshot['rommPassword']
  delete snapshot['rommApiToken']
  // The guest PIN hash and lockout are owned by the main process only.
  delete snapshot[GUEST_MODE_PIN_HASH]
  delete snapshot[GUEST_MODE_LOCKOUT]
  return snapshot as unknown as OrbitSettings
}

export function readGuestModeLockout(): unknown {
  return legacySettingsStore.get(GUEST_MODE_LOCKOUT)
}

export function writeGuestModeLockout(state: { failedAttempts: number; lockedUntil: number | null }): void {
  legacySettingsStore.set(GUEST_MODE_LOCKOUT, { ...state })
}

export function readGuestModePinHash(): unknown {
  return legacySettingsStore.get(GUEST_MODE_PIN_HASH)
}

export function writeGuestModePinHash(hash: string): void {
  legacySettingsStore.set(GUEST_MODE_PIN_HASH, hash)
}

export function readLegacyRetroAchievementsApiKey(): unknown {
  return legacySettingsStore.get(LEGACY_RETRO_ACHIEVEMENTS_API_KEY)
}

export function clearLegacyRetroAchievementsApiKey(): void {
  legacySettingsStore.delete(LEGACY_RETRO_ACHIEVEMENTS_API_KEY)
}

export function readLegacySteamGridDbToken(): unknown {
  return legacySettingsStore.get(LEGACY_STEAM_GRID_DB_TOKEN)
}

export function clearLegacySteamGridDbToken(): void {
  legacySettingsStore.delete(LEGACY_STEAM_GRID_DB_TOKEN)
}

export function readLegacySteamWebApiKey(): unknown {
  return legacySettingsStore.get(LEGACY_STEAM_WEB_API_KEY)
}

export function clearLegacySteamWebApiKey(): void {
  legacySettingsStore.delete(LEGACY_STEAM_WEB_API_KEY)
}
