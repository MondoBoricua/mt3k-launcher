import type { CaptureItem } from '../shared/capturePolicy'
import type {
  DisplayModeList,
  DisplayMode,
  LaunchProfile,
  LaunchProfileEntry,
  LaunchProfileEvent,
  LaunchProfileDiscardResult,
  PerformanceContext,
  PerformanceGameView,
  PerformanceProfile,
  PerformanceProfileEntry,
  PerformanceSystemStatus
} from '@shared/launchProfilePolicy'
import type { InGamePerformanceState } from '@shared/inGamePerformancePolicy'
import type { LibraryStatistics } from '@shared/libraryStatistics'
import { contextBridge, ipcRenderer, webFrame } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import {
  IPC,
  type AppControlAction,
  type ApplicationLaunchResult,
  type AppUpdateSnapshot,
  type ArtworkMaintenanceResult,
  type ArtworkSearchOptions,
  type CustomGameCommitInput,
  type CustomGameDraft,
  type CustomGameImportSource,
  type CustomGameLaunchArgumentsInput,
  type CustomGameSaveSource,
  type CustomApplicationCommitInput,
  type CustomApplicationDraft,
  type CustomApplicationUpdateInput,
  type DiscordChatEvent,
  type DiscordChatHistory,
  type DiscordChatInbox,
  type DiscordChatSendResult,
  type DiscordServerList,
  type EpicLoginStatus,
  type FriendsProvider,
  type FriendsSnapshot,
  type AchievementGuideResult,
  type GameCompletionTimes,
  type GameAchievementsSnapshot,
  type GameLaunchStatus,
  type GameMetadataSyncResult,
  type GameMetadataUpdateInput,
  type GameMediaLinkKind,
  type MediaLinkPasteResult,
  type MediaLinkSearchResult,
  type MetadataLookupResult,
  type MetadataSearchResult,
  type GeForceNowCatalogSnapshot,
  type XCloudCatalogSnapshot,
  type XCloudLaunchInput,
  type MoonlightStatusSnapshot,
  type HardwareControlStatus,
  type GuestModeStatus,
  type GuestModeVerifyResult,
  type NativeControllerInputSnapshot,
  type HomeWallpaperAsset,
  type ImageOrientation,
  type ImageUpdate,
  type LibrarySnapshot,
  type LibraryStats,
  type MediaKeyboardOpenPayload,
  type MediaKeyboardShortcut,
  type MediaKeyboardUpdatePayload,
  type MediaOverlayHintPayload,
  type LauncherDownloadSnapshot,
  type LauncherDownloadControlAction,
  type LauncherDownloadControlResult,
  type CustomLauncherMusic,
  type AudioCueId,
  type CustomUiAudioCue,
  type CustomUiAudioCues,
  type LocalGameBackupResult,
  type LocalGameBackupEntry,
  type LocalGameRestoreResult,
  type SaveBackupDirectoryStatus,
  type OrbitBackgroundServiceAction,
  type OrbitBackgroundServiceStatus,
  type OrbitApplicationSnapshot,
  type OrbitPlusCommercePlan,
  type OrbitPlusConnectionStatus,
  type OrbitPlusSnapshot,
  type OrbitSettings,
  type OrbitWallpaperApplyResult,
  type PlayStationAccount,
  type PlayStationLoginStatus,
  type PlayStationRemotePlayStatus,
  type ResolvedImage,
  type RetroEmulatorDownloadInput,
  type RetroEmulatorDownloadResult,
  type RetroEmulatorInstallInput,
  type RetroEmulatorInstallProgress,
  type RetroEmulatorInstallResult,
  type RetroAchievementsCredentialStatus,
  type RetroLibraryResult,
  type RetroLibraryStatus,
  type RetroGameLaunchArgumentsInput,
  type RetroSystemDirectoryResult,
  type RetroSystemId,
  type RommConnectionTestInput,
  type RommConnectionTestResult,
  type RommCredentialInput,
  type RommCredentialStatus,
  type RommDownloadProgress,
  type RommDownloadResult,
  type RommStatus,
  type SteamAccount,
  type SteamGridDbTokenStatus,
  type SteamWebApiCredentialStatus,
  type SteamLoginStatus,
  type StoreRegionId,
  type StoreSearchResponse,
  type StoreSnapshot,
  type SystemPowerAction,
  type SystemSettingsTarget,
  type SystemStatusSnapshot,
  type SystemUpdateSnapshot,
  type SystemSyncStatus,
  type XboxConnectionSnapshot,
  type XboxLoginStatus
} from '@shared/ipc'
import type {
  LosslessScalingEvent,
  LosslessScalingGameMode,
  LosslessScalingStatus
} from '@shared/losslessScalingPolicy'
import type {
  Fsr4GraphicsApi,
  Fsr4LiteEvent,
  Fsr4LiteGameView,
  Fsr4LiteStatus,
  Fsr4RenderScale
} from '@shared/fsr4LitePolicy'
import type {
  RetroArchCommandName,
  RetroArchCommandResult,
  RetroArchStatusSnapshot
} from '@shared/retroArchCommands'

const orbitApi = {
  attract: {
    artwork: (): Promise<Record<string, string>> => ipcRenderer.invoke(IPC.attractArtwork)
  },
  captures: {
    list: (): Promise<CaptureItem[]> => ipcRenderer.invoke(IPC.capturesList),
    open: (path: string): Promise<void> => ipcRenderer.invoke(IPC.capturesOpen, path),
    openFolder: (): Promise<void> => ipcRenderer.invoke(IPC.capturesOpenFolder)
  },
  display: {
    listModes: (): Promise<DisplayModeList> => ipcRenderer.invoke(IPC.displayListModes)
  },
  launchProfiles: {
    get: (gameId: string): Promise<LaunchProfileEntry> => ipcRenderer.invoke(IPC.launchProfilesGet, gameId),
    save: (gameId: string, mode: DisplayMode, profile: LaunchProfile | null): Promise<LaunchProfileEntry> => ipcRenderer.invoke(IPC.launchProfilesSave, gameId, mode, profile),
    confirm: (token: string): Promise<boolean> => ipcRenderer.invoke(IPC.launchProfilesConfirm, token),
    revert: (): Promise<void> => ipcRenderer.invoke(IPC.launchProfilesRevert),
    pending: (): Promise<boolean> => ipcRenderer.invoke(IPC.launchProfilesPending),
    discard: (): Promise<LaunchProfileDiscardResult> => ipcRenderer.invoke(IPC.launchProfilesDiscard),
    takeError: (): Promise<LaunchProfileEvent | null> => ipcRenderer.invoke(IPC.launchProfilesError),
    onEvent: (callback: (event: LaunchProfileEvent) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, event: LaunchProfileEvent): void => callback(event)
      ipcRenderer.on(IPC.launchProfilesEvent, listener)
      return () => ipcRenderer.removeListener(IPC.launchProfilesEvent, listener)
    }
  },
  performanceProfiles: {
    status: (forceRefresh = false): Promise<PerformanceSystemStatus> =>
      ipcRenderer.invoke(IPC.performanceProfilesStatus, forceRefresh),
    get: (gameId: string, forceRefresh = false): Promise<PerformanceGameView> =>
      ipcRenderer.invoke(IPC.performanceProfilesGet, gameId, forceRefresh),
    save: (
      gameId: string,
      context: PerformanceContext,
      profile: PerformanceProfile | null
    ): Promise<PerformanceProfileEntry> =>
      ipcRenderer.invoke(IPC.performanceProfilesSave, gameId, context, profile)
  },
  losslessScaling: {
    status: (): Promise<LosslessScalingStatus> => ipcRenderer.invoke(IPC.losslessScalingStatus),
    choosePath: (): Promise<LosslessScalingStatus | null> => ipcRenderer.invoke(IPC.losslessScalingChoosePath),
    clearPath: (): Promise<LosslessScalingStatus> => ipcRenderer.invoke(IPC.losslessScalingClearPath),
    getGameMode: (gameId: string): Promise<LosslessScalingGameMode> => ipcRenderer.invoke(IPC.losslessScalingGameGet, gameId),
    setGameMode: (gameId: string, mode: LosslessScalingGameMode): Promise<LosslessScalingGameMode> =>
      ipcRenderer.invoke(IPC.losslessScalingGameSet, gameId, mode),
    onEvent: (callback: (event: LosslessScalingEvent) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, event: LosslessScalingEvent): void => callback(event)
      ipcRenderer.on(IPC.losslessScalingEvent, listener)
      return () => ipcRenderer.removeListener(IPC.losslessScalingEvent, listener)
    }
  },
  fsr4Lite: {
    status: (): Promise<Fsr4LiteStatus> => ipcRenderer.invoke(IPC.fsr4LiteStatus),
    importFiles: (): Promise<Fsr4LiteStatus> => ipcRenderer.invoke(IPC.fsr4LiteImport),
    gameGet: (gameId: string): Promise<Fsr4LiteGameView> => ipcRenderer.invoke(IPC.fsr4LiteGameGet, gameId),
    setOptions: (gameId: string, value: { renderScale: Fsr4RenderScale, overlay: boolean, graphicsApi: Fsr4GraphicsApi }): Promise<Fsr4LiteGameView> =>
      ipcRenderer.invoke(IPC.fsr4LiteGameSetOptions, gameId, value),
    install: (gameId: string): Promise<Fsr4LiteGameView> => ipcRenderer.invoke(IPC.fsr4LiteInstall, gameId),
    uninstall: (gameId: string): Promise<Fsr4LiteGameView> => ipcRenderer.invoke(IPC.fsr4LiteUninstall, gameId),
    openGameBar: (): Promise<void> => ipcRenderer.invoke(IPC.fsr4LiteOpenGameBar),
    onEvent: (callback: (event: Fsr4LiteEvent) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, event: Fsr4LiteEvent): void => callback(event)
      ipcRenderer.on(IPC.fsr4LiteEvent, listener)
      return () => ipcRenderer.removeListener(IPC.fsr4LiteEvent, listener)
    }
  },
  settings: {
    get: (): Promise<OrbitSettings> => ipcRenderer.invoke(IPC.settingsGet),
    set: (partial: Partial<OrbitSettings>): Promise<OrbitSettings> =>
      ipcRenderer.invoke(IPC.settingsSet, partial),
    getSaveBackupDirectory: (): Promise<SaveBackupDirectoryStatus> =>
      ipcRenderer.invoke(IPC.settingsSaveBackupDirectoryGet),
    chooseSaveBackupDirectory: (): Promise<SaveBackupDirectoryStatus | null> =>
      ipcRenderer.invoke(IPC.settingsSaveBackupDirectoryChoose),
    useDefaultSaveBackupDirectory: (): Promise<SaveBackupDirectoryStatus> =>
      ipcRenderer.invoke(IPC.settingsSaveBackupDirectoryUseDefault)
  },
  orbitPlus: {
    get: (): Promise<OrbitPlusSnapshot> => ipcRenderer.invoke(IPC.orbitPlusGet),
    refresh: (force = false): Promise<OrbitPlusSnapshot> =>
      ipcRenderer.invoke(IPC.orbitPlusRefresh, force),
    connectPatreon: (): Promise<OrbitPlusSnapshot> =>
      ipcRenderer.invoke(IPC.orbitPlusPatreonConnect),
    cancelPatreon: (): Promise<OrbitPlusSnapshot> =>
      ipcRenderer.invoke(IPC.orbitPlusPatreonCancel),
    openCheckout: (plan: OrbitPlusCommercePlan): Promise<void> =>
      ipcRenderer.invoke(IPC.orbitPlusCheckoutOpen, plan),
    activateLicense: (key: string): Promise<OrbitPlusSnapshot> =>
      ipcRenderer.invoke(IPC.orbitPlusLicenseActivate, key),
    deactivateLicense: (): Promise<OrbitPlusSnapshot> =>
      ipcRenderer.invoke(IPC.orbitPlusLicenseDeactivate),
    setOwnerTestAccess: (enabled: boolean): Promise<OrbitPlusSnapshot> =>
      ipcRenderer.invoke(IPC.orbitPlusOwnerTestSet, enabled),
    disconnect: (): Promise<OrbitPlusSnapshot> => ipcRenderer.invoke(IPC.orbitPlusDisconnect),
    onStatus: (callback: (status: OrbitPlusConnectionStatus) => void): (() => void) => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        status: OrbitPlusConnectionStatus
      ): void => callback(status)
      ipcRenderer.on(IPC.orbitPlusStatus, listener)
      return () => ipcRenderer.removeListener(IPC.orbitPlusStatus, listener)
    }
  },
  profileAvatar: {
    getCustom: (): Promise<string | null> => ipcRenderer.invoke(IPC.profileAvatarGetCustom),
    selectCustom: (): Promise<string | null> => ipcRenderer.invoke(IPC.profileAvatarSelectCustom)
  },
  homeWallpaper: {
    get: (): Promise<HomeWallpaperAsset | null> => ipcRenderer.invoke(IPC.homeWallpaperGet),
    select: (): Promise<HomeWallpaperAsset | null> => ipcRenderer.invoke(IPC.homeWallpaperSelect),
    clear: (): Promise<void> => ipcRenderer.invoke(IPC.homeWallpaperClear)
  },
  launcherMusic: {
    getCustom: (): Promise<CustomLauncherMusic | null> =>
      ipcRenderer.invoke(IPC.launcherMusicGetCustom),
    selectCustom: (): Promise<CustomLauncherMusic | null> =>
      ipcRenderer.invoke(IPC.launcherMusicSelectCustom),
    clearCustom: (): Promise<void> => ipcRenderer.invoke(IPC.launcherMusicClearCustom)
  },
  uiAudio: {
    getCustom: (): Promise<CustomUiAudioCues> => ipcRenderer.invoke(IPC.uiAudioGetCustom),
    selectCustom: (cueId: AudioCueId): Promise<CustomUiAudioCue | null> =>
      ipcRenderer.invoke(IPC.uiAudioSelectCustom, cueId),
    clearCustom: (cueId: AudioCueId): Promise<void> =>
      ipcRenderer.invoke(IPC.uiAudioClearCustom, cueId)
  },
  retroAchievements: {
    credentials: {
      get: (): Promise<RetroAchievementsCredentialStatus> =>
        ipcRenderer.invoke(IPC.retroAchievementsCredentialGet),
      set: (apiKey: string): Promise<RetroAchievementsCredentialStatus> =>
        ipcRenderer.invoke(IPC.retroAchievementsCredentialSet, apiKey),
      clear: (): Promise<RetroAchievementsCredentialStatus> =>
        ipcRenderer.invoke(IPC.retroAchievementsCredentialClear)
    }
  },
  romm: {
    getStatus: (): Promise<RommStatus> => ipcRenderer.invoke(IPC.rommStatusGet),
    credentials: {
      get: (): Promise<RommCredentialStatus> => ipcRenderer.invoke(IPC.rommCredentialsGet),
      set: (input: RommCredentialInput): Promise<RommCredentialStatus> =>
        ipcRenderer.invoke(IPC.rommCredentialsSet, input),
      clear: (): Promise<RommCredentialStatus> => ipcRenderer.invoke(IPC.rommCredentialsClear)
    },
    testConnection: (input?: RommConnectionTestInput): Promise<RommConnectionTestResult> =>
      ipcRenderer.invoke(IPC.rommTestConnection, input),
    downloadRom: (gameId: string): Promise<RommDownloadResult> =>
      ipcRenderer.invoke(IPC.rommDownloadRom, gameId),
    cancelDownload: (gameId: string): Promise<boolean> =>
      ipcRenderer.invoke(IPC.rommDownloadCancel, gameId),
    onDownloadProgress: (listener: (progress: RommDownloadProgress) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, progress: RommDownloadProgress): void =>
        listener(progress)
      ipcRenderer.on(IPC.rommDownloadProgress, wrapped)
      return () => ipcRenderer.removeListener(IPC.rommDownloadProgress, wrapped)
    }
  },
  startupVideo: {
    get: (): Promise<string | null> => ipcRenderer.invoke(IPC.startupVideoGet),
    select: (): Promise<string | null> => ipcRenderer.invoke(IPC.startupVideoSelect)
  },
  applications: {
    get: (): Promise<OrbitApplicationSnapshot> => ipcRenderer.invoke(IPC.applicationsGet),
    refresh: (): Promise<OrbitApplicationSnapshot> =>
      ipcRenderer.invoke(IPC.applicationsRefresh),
    launch: (applicationId: string): Promise<ApplicationLaunchResult> =>
      ipcRenderer.invoke(IPC.applicationsLaunch, applicationId),
    custom: {
      select: (): Promise<CustomApplicationDraft | null> =>
        ipcRenderer.invoke(IPC.customApplicationSelect),
      commit: (input: CustomApplicationCommitInput): Promise<OrbitApplicationSnapshot> =>
        ipcRenderer.invoke(IPC.customApplicationCommit, input),
      update: (input: CustomApplicationUpdateInput): Promise<OrbitApplicationSnapshot> =>
        ipcRenderer.invoke(IPC.customApplicationUpdate, input),
      remove: (applicationId: string): Promise<OrbitApplicationSnapshot> =>
        ipcRenderer.invoke(IPC.customApplicationRemove, applicationId),
      cancel: (draftId: string): Promise<void> =>
        ipcRenderer.invoke(IPC.customApplicationCancel, draftId)
    }
  },
  mediaKeyboard: {
    onOpen: (callback: (payload: MediaKeyboardOpenPayload) => void): (() => void) => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        payload: MediaKeyboardOpenPayload
      ): void => callback(payload)
      ipcRenderer.on(IPC.mediaKeyboardOpen, listener)
      return () => ipcRenderer.removeListener(IPC.mediaKeyboardOpen, listener)
    },
    onShortcut: (callback: (shortcut: MediaKeyboardShortcut) => void): (() => void) => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        shortcut: MediaKeyboardShortcut
      ): void => callback(shortcut)
      ipcRenderer.on(IPC.mediaKeyboardShortcut, listener)
      return () => ipcRenderer.removeListener(IPC.mediaKeyboardShortcut, listener)
    },
    onHintOpen: (callback: (payload: MediaOverlayHintPayload) => void): (() => void) => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        payload: MediaOverlayHintPayload
      ): void => callback(payload)
      ipcRenderer.on(IPC.mediaOverlayHintOpen, listener)
      return () => ipcRenderer.removeListener(IPC.mediaOverlayHintOpen, listener)
    },
    onHintDismiss: (callback: (hintId: string) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, hintId: string): void => callback(hintId)
      ipcRenderer.on(IPC.mediaOverlayHintDismiss, listener)
      return () => ipcRenderer.removeListener(IPC.mediaOverlayHintDismiss, listener)
    },
    update: (payload: MediaKeyboardUpdatePayload): void =>
      ipcRenderer.send(IPC.mediaKeyboardUpdate, payload),
    complete: (payload: MediaKeyboardUpdatePayload): void =>
      ipcRenderer.send(IPC.mediaKeyboardComplete, payload),
    close: (requestId: string): void => ipcRenderer.send(IPC.mediaKeyboardClose, requestId)
  },
  backgroundService: {
    getStatus: (): Promise<OrbitBackgroundServiceStatus> =>
      ipcRenderer.invoke(IPC.backgroundServiceGetStatus),
    control: (action: OrbitBackgroundServiceAction): Promise<OrbitBackgroundServiceStatus> =>
      ipcRenderer.invoke(IPC.backgroundServiceControl, action),
    onStatus: (callback: (status: OrbitBackgroundServiceStatus) => void): (() => void) => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        status: OrbitBackgroundServiceStatus
      ): void => callback(status)
      ipcRenderer.on(IPC.backgroundServiceStatus, listener)
      return () => ipcRenderer.removeListener(IPC.backgroundServiceStatus, listener)
    }
  },
  hardwareControl: {
    getStatus: (): Promise<HardwareControlStatus> =>
      ipcRenderer.invoke(IPC.hardwareControlGetStatus),
    onStatus: (callback: (status: HardwareControlStatus) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, status: HardwareControlStatus): void =>
        callback(status)
      ipcRenderer.on(IPC.hardwareControlStatus, listener)
      return () => ipcRenderer.removeListener(IPC.hardwareControlStatus, listener)
    }
  },
  guestMode: {
    status: (): Promise<GuestModeStatus> => ipcRenderer.invoke(IPC.guestModeStatus),
    setup: (pin: string, currentPin?: string): Promise<GuestModeVerifyResult> =>
      ipcRenderer.invoke(IPC.guestModeSetup, pin, currentPin),
    verify: (pin: string): Promise<GuestModeVerifyResult> =>
      ipcRenderer.invoke(IPC.guestModeVerify, pin),
    enable: (pin: string): Promise<GuestModeVerifyResult> =>
      ipcRenderer.invoke(IPC.guestModeEnable, pin),
    disable: (pin: string): Promise<GuestModeVerifyResult> =>
      ipcRenderer.invoke(IPC.guestModeDisable, pin),
    setAllowedCollection: (
      collectionId: string | null,
      pin?: string
    ): Promise<GuestModeVerifyResult> =>
      ipcRenderer.invoke(IPC.guestModeSetAllowedCollection, collectionId, pin),
    lockSettings: (): Promise<GuestModeStatus> => ipcRenderer.invoke(IPC.guestModeLockSettings),
    onStatus: (callback: (status: GuestModeStatus) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, status: GuestModeStatus): void =>
        callback(status)
      ipcRenderer.on(IPC.guestModeStatusUpdated, listener)
      return () => ipcRenderer.removeListener(IPC.guestModeStatusUpdated, listener)
    }
  },
  controllerInput: {
    onState: (callback: (snapshot: NativeControllerInputSnapshot) => void): (() => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        snapshot: NativeControllerInputSnapshot
      ): void => callback(snapshot)
      ipcRenderer.on(IPC.controllerInputState, listener)
      return () => ipcRenderer.removeListener(IPC.controllerInputState, listener)
    }
  },
  steam: {
    getAccount: () => ipcRenderer.invoke(IPC.steamGetAccount),
    startLogin: (): Promise<void> => ipcRenderer.invoke(IPC.steamLoginStart),
    cancelLogin: (): Promise<void> => ipcRenderer.invoke(IPC.steamLoginCancel),
    logout: (): Promise<void> => ipcRenderer.invoke(IPC.steamLogout),
    credentials: {
      get: (): Promise<SteamWebApiCredentialStatus> =>
        ipcRenderer.invoke(IPC.steamWebApiCredentialGet),
      set: (apiKey: string): Promise<SteamWebApiCredentialStatus> =>
        ipcRenderer.invoke(IPC.steamWebApiCredentialSet, apiKey),
      clear: (): Promise<SteamWebApiCredentialStatus> =>
        ipcRenderer.invoke(IPC.steamWebApiCredentialClear)
    },
    onStatus: (callback: (status: SteamLoginStatus) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, status: SteamLoginStatus): void =>
        callback(status)
      ipcRenderer.on(IPC.steamLoginStatus, listener)
      return () => ipcRenderer.removeListener(IPC.steamLoginStatus, listener)
    },
    onAccountUpdated: (callback: (account: SteamAccount) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, account: SteamAccount): void =>
        callback(account)
      ipcRenderer.on(IPC.steamAccountUpdated, listener)
      return () => ipcRenderer.removeListener(IPC.steamAccountUpdated, listener)
    }
  },
  epic: {
    getAccount: () => ipcRenderer.invoke(IPC.epicGetAccount),
    startLogin: (): Promise<void> => ipcRenderer.invoke(IPC.epicLoginStart),
    cancelLogin: (): Promise<void> => ipcRenderer.invoke(IPC.epicLoginCancel),
    logout: (): Promise<void> => ipcRenderer.invoke(IPC.epicLogout),
    onStatus: (callback: (status: EpicLoginStatus) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, status: EpicLoginStatus): void =>
        callback(status)
      ipcRenderer.on(IPC.epicLoginStatus, listener)
      return () => ipcRenderer.removeListener(IPC.epicLoginStatus, listener)
    }
  },
  playstation: {
    getAccount: (): Promise<PlayStationAccount | null> =>
      ipcRenderer.invoke(IPC.playstationGetAccount),
    startLogin: (): Promise<void> => ipcRenderer.invoke(IPC.playstationLoginStart),
    cancelLogin: (): Promise<void> => ipcRenderer.invoke(IPC.playstationLoginCancel),
    logout: (): Promise<void> => ipcRenderer.invoke(IPC.playstationLogout),
    getRemotePlayStatus: (): Promise<PlayStationRemotePlayStatus> =>
      ipcRenderer.invoke(IPC.playstationRemotePlayGet),
    refreshRemotePlayStatus: (): Promise<PlayStationRemotePlayStatus> =>
      ipcRenderer.invoke(IPC.playstationRemotePlayRefresh),
    onStatus: (callback: (status: PlayStationLoginStatus) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, status: PlayStationLoginStatus): void =>
        callback(status)
      ipcRenderer.on(IPC.playstationLoginStatus, listener)
      return () => ipcRenderer.removeListener(IPC.playstationLoginStatus, listener)
    }
  },
  xbox: {
    getConnection: (): Promise<XboxConnectionSnapshot> =>
      ipcRenderer.invoke(IPC.xboxGetConnection),
    startLogin: (): Promise<void> => ipcRenderer.invoke(IPC.xboxLoginStart),
    cancelLogin: (): Promise<void> => ipcRenderer.invoke(IPC.xboxLoginCancel),
    logout: (): Promise<void> => ipcRenderer.invoke(IPC.xboxLogout),
    onStatus: (callback: (status: XboxLoginStatus) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, status: XboxLoginStatus): void =>
        callback(status)
      ipcRenderer.on(IPC.xboxLoginStatus, listener)
      return () => ipcRenderer.removeListener(IPC.xboxLoginStatus, listener)
    }
  },
  friends: {
    get: (): Promise<FriendsSnapshot> => ipcRenderer.invoke(IPC.friendsGet),
    refresh: (): Promise<FriendsSnapshot> => ipcRenderer.invoke(IPC.friendsRefresh),
    connect: (provider: FriendsProvider): Promise<FriendsSnapshot> =>
      ipcRenderer.invoke(IPC.friendsConnect, provider),
    disconnect: (provider: FriendsProvider): Promise<FriendsSnapshot> =>
      ipcRenderer.invoke(IPC.friendsDisconnect, provider),
    openProvider: (provider: FriendsProvider): Promise<void> =>
      ipcRenderer.invoke(IPC.friendsOpenProvider, provider),
    onUpdated: (callback: (snapshot: FriendsSnapshot) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, snapshot: FriendsSnapshot): void =>
        callback(snapshot)
      ipcRenderer.on(IPC.friendsUpdated, listener)
      return () => ipcRenderer.removeListener(IPC.friendsUpdated, listener)
    }
  },
  discordChat: {
    inbox: (): Promise<DiscordChatInbox> => ipcRenderer.invoke(IPC.discordChatInbox),
    history: (userId: string, limit = 50): Promise<DiscordChatHistory> =>
      ipcRenderer.invoke(IPC.discordChatHistory, userId, limit),
    send: (userId: string, content: string): Promise<DiscordChatSendResult> =>
      ipcRenderer.invoke(IPC.discordChatSend, userId, content),
    setVisible: (showing: boolean): Promise<void> =>
      ipcRenderer.invoke(IPC.discordChatSetVisible, showing),
    onMessage: (callback: (event: DiscordChatEvent) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, event: DiscordChatEvent): void =>
        callback(event)
      ipcRenderer.on(IPC.discordChatMessage, listener)
      return () => ipcRenderer.removeListener(IPC.discordChatMessage, listener)
    }
  },
  discordServers: {
    list: (): Promise<DiscordServerList> => ipcRenderer.invoke(IPC.discordServersList),
    open: (serverId: string): Promise<void> =>
      ipcRenderer.invoke(IPC.discordServerOpen, serverId)
  },
  library: {
    get: (): Promise<LibrarySnapshot> => ipcRenderer.invoke(IPC.libraryGet),
    stats: (): Promise<LibraryStats> => ipcRenderer.invoke(IPC.libraryStatsGet),
    statistics: (): Promise<LibraryStatistics> => ipcRenderer.invoke(IPC.libraryStatisticsGet),
    refreshStartup: (): Promise<LibrarySnapshot> =>
      ipcRenderer.invoke(IPC.libraryStartupRefresh),
    refresh: (): Promise<LibrarySnapshot> => ipcRenderer.invoke(IPC.libraryRefresh),
    exclude: (gameId: string): Promise<LibrarySnapshot> =>
      ipcRenderer.invoke(IPC.libraryGameExclude, gameId),
    restore: (gameId: string): Promise<LibrarySnapshot> =>
      ipcRenderer.invoke(IPC.libraryGameRestore, gameId),
    metadata: {
      update: (input: GameMetadataUpdateInput): Promise<LibrarySnapshot> =>
        ipcRenderer.invoke(IPC.libraryGameMetadataUpdate, input),
      sync: (gameId: string): Promise<GameMetadataSyncResult> =>
        ipcRenderer.invoke(IPC.libraryGameMetadataSync, gameId),
      searchMedia: (
        gameId: string,
        kind: GameMediaLinkKind,
        query: string
      ): Promise<MediaLinkSearchResult> =>
        ipcRenderer.invoke(IPC.libraryGameMetadataMediaSearch, gameId, kind, query),
      pasteMediaLink: (kind: GameMediaLinkKind): Promise<MediaLinkPasteResult> =>
        ipcRenderer.invoke(IPC.libraryGameMetadataMediaPaste, kind),
      searchStore: (gameId: string, query: string): Promise<MetadataSearchResult> =>
        ipcRenderer.invoke(IPC.libraryGameMetadataStoreSearch, gameId, query),
      lookupStore: (gameId: string, appId: number): Promise<MetadataLookupResult> =>
        ipcRenderer.invoke(IPC.libraryGameMetadataStoreLookup, gameId, appId)
    },
    custom: {
      beginImport: (source: CustomGameImportSource): Promise<CustomGameDraft | null> =>
        ipcRenderer.invoke(IPC.customGameBeginImport, source),
      selectArtwork: (draftId: string): Promise<CustomGameDraft | null> =>
        ipcRenderer.invoke(IPC.customGameSelectArtwork, draftId),
      selectSave: (
        draftId: string,
        source: CustomGameSaveSource
      ): Promise<CustomGameDraft | null> =>
        ipcRenderer.invoke(IPC.customGameSelectSave, draftId, source),
      clearSave: (draftId: string): Promise<CustomGameDraft> =>
        ipcRenderer.invoke(IPC.customGameClearSave, draftId),
      commit: (input: CustomGameCommitInput): Promise<LibrarySnapshot> =>
        ipcRenderer.invoke(IPC.customGameCommit, input),
      setLaunchArguments: (input: CustomGameLaunchArgumentsInput): Promise<LibrarySnapshot> =>
        ipcRenderer.invoke(IPC.customGameSetLaunchArguments, input),
      cancel: (draftId: string): Promise<void> =>
        ipcRenderer.invoke(IPC.customGameCancel, draftId),
      remove: (gameId: string): Promise<LibrarySnapshot> =>
        ipcRenderer.invoke(IPC.customGameRemove, gameId),
      backup: (gameId: string): Promise<LocalGameBackupResult> =>
        ipcRenderer.invoke(IPC.customGameBackup, gameId),
      openBackups: (gameId: string): Promise<void> =>
        ipcRenderer.invoke(IPC.customGameOpenBackups, gameId),
      listBackups: (gameId: string): Promise<LocalGameBackupEntry[]> =>
        ipcRenderer.invoke(IPC.customGameListBackups, gameId),
      restoreBackup: (gameId: string, backupId: string): Promise<LocalGameRestoreResult> =>
        ipcRenderer.invoke(IPC.customGameRestoreBackup, gameId, backupId)
    },
    retro: {
      getStatus: (): Promise<RetroLibraryStatus> =>
        ipcRenderer.invoke(IPC.retroLibraryStatusGet),
      refresh: (): Promise<RetroLibraryResult> =>
        ipcRenderer.invoke(IPC.retroLibraryRefresh),
      addDirectory: (): Promise<RetroLibraryResult | null> =>
        ipcRenderer.invoke(IPC.retroLibraryDirectoryAdd),
      removeDirectory: (directory: string): Promise<RetroLibraryResult> =>
        ipcRenderer.invoke(IPC.retroLibraryDirectoryRemove, directory),
      ensureSystemDirectory: (systemId: RetroSystemId): Promise<RetroSystemDirectoryResult> =>
        ipcRenderer.invoke(IPC.retroSystemDirectoryEnsure, systemId),
      openSystemDirectory: (systemId: RetroSystemId): Promise<RetroSystemDirectoryResult> =>
        ipcRenderer.invoke(IPC.retroSystemDirectoryOpen, systemId),
      openEmulatorDownload: (
        input: RetroEmulatorDownloadInput
      ): Promise<RetroEmulatorDownloadResult> =>
        ipcRenderer.invoke(IPC.retroEmulatorDownloadOpen, input),
      installEmulator: (input: RetroEmulatorInstallInput): Promise<RetroEmulatorInstallResult> =>
        ipcRenderer.invoke(IPC.retroEmulatorInstall, input),
      cancelEmulatorInstall: (): Promise<boolean> =>
        ipcRenderer.invoke(IPC.retroEmulatorInstallCancel),
      onInstallProgress: (
        callback: (progress: RetroEmulatorInstallProgress) => void
      ): (() => void) => {
        const listener = (
          _e: Electron.IpcRendererEvent,
          progress: RetroEmulatorInstallProgress
        ): void => callback(progress)
        ipcRenderer.on(IPC.retroEmulatorInstallProgress, listener)
        return () => ipcRenderer.removeListener(IPC.retroEmulatorInstallProgress, listener)
      },
      setLaunchArguments: (input: RetroGameLaunchArgumentsInput): Promise<LibrarySnapshot> =>
        ipcRenderer.invoke(IPC.retroGameSetLaunchArguments, input)
    },
    onUpdated: (callback: (snapshot: LibrarySnapshot) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, snapshot: LibrarySnapshot): void =>
        callback(snapshot)
      ipcRenderer.on(IPC.libraryUpdated, listener)
      return () => ipcRenderer.removeListener(IPC.libraryUpdated, listener)
    }
  },
  geforceNow: {
    isNativeAvailable: (): Promise<boolean> => ipcRenderer.invoke(IPC.geforceNowNativeAvailable),
    getCatalog: (): Promise<GeForceNowCatalogSnapshot> =>
      ipcRenderer.invoke(IPC.geforceNowCatalogGet),
    refreshCatalog: (): Promise<GeForceNowCatalogSnapshot> =>
      ipcRenderer.invoke(IPC.geforceNowCatalogRefresh),
    launchGame: (gameId: string): Promise<void> =>
      ipcRenderer.invoke(IPC.geforceNowGameLaunch, gameId),
    openInBrowser: (): Promise<void> => ipcRenderer.invoke(IPC.geforceNowOpenBrowser),
    onCatalogUpdated: (
      callback: (snapshot: GeForceNowCatalogSnapshot) => void
    ): (() => void) => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        snapshot: GeForceNowCatalogSnapshot
      ): void => callback(snapshot)
      ipcRenderer.on(IPC.geforceNowCatalogUpdated, listener)
      return () => ipcRenderer.removeListener(IPC.geforceNowCatalogUpdated, listener)
    }
  },
  xcloud: {
    isWebAvailable: (): Promise<boolean> => ipcRenderer.invoke(IPC.xcloudWebAvailable),
    getCatalog: (): Promise<XCloudCatalogSnapshot> => ipcRenderer.invoke(IPC.xcloudCatalogGet),
    refreshCatalog: (): Promise<XCloudCatalogSnapshot> =>
      ipcRenderer.invoke(IPC.xcloudCatalogRefresh),
    launchGame: (input: XCloudLaunchInput): Promise<void> =>
      ipcRenderer.invoke(IPC.xcloudGameLaunch, input),
    onCatalogUpdated: (callback: (snapshot: XCloudCatalogSnapshot) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, snapshot: XCloudCatalogSnapshot): void =>
        callback(snapshot)
      ipcRenderer.on(IPC.xcloudCatalogUpdated, listener)
      return () => ipcRenderer.removeListener(IPC.xcloudCatalogUpdated, listener)
    }
  },
  moonlight: {
    getStatus: (): Promise<MoonlightStatusSnapshot> => ipcRenderer.invoke(IPC.moonlightStatusGet),
    refresh: (): Promise<MoonlightStatusSnapshot> =>
      ipcRenderer.invoke(IPC.moonlightStatusRefresh),
    addHost: (host: string): Promise<MoonlightStatusSnapshot> =>
      ipcRenderer.invoke(IPC.moonlightHostAdd, host),
    removeHost: (host: string): Promise<MoonlightStatusSnapshot> =>
      ipcRenderer.invoke(IPC.moonlightHostRemove, host),
    openDownload: (): Promise<void> => ipcRenderer.invoke(IPC.moonlightOpenDownload),
    onStatusUpdated: (callback: (snapshot: MoonlightStatusSnapshot) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, snapshot: MoonlightStatusSnapshot): void =>
        callback(snapshot)
      ipcRenderer.on(IPC.moonlightStatusUpdated, listener)
      return () => ipcRenderer.removeListener(IPC.moonlightStatusUpdated, listener)
    }
  },
  downloads: {
    get: (): Promise<LauncherDownloadSnapshot> => ipcRenderer.invoke(IPC.launcherDownloadsGet),
    control: (
      activityId: string,
      action: LauncherDownloadControlAction
    ): Promise<LauncherDownloadControlResult> =>
      ipcRenderer.invoke(IPC.launcherDownloadsControl, activityId, action),
    onUpdated: (callback: (snapshot: LauncherDownloadSnapshot) => void): (() => void) => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        snapshot: LauncherDownloadSnapshot
      ): void => callback(snapshot)
      ipcRenderer.on(IPC.launcherDownloadsUpdated, listener)
      return () => ipcRenderer.removeListener(IPC.launcherDownloadsUpdated, listener)
    }
  },
  game: {
    launch: (gameId: string): Promise<void> => ipcRenderer.invoke(IPC.gameLaunch, gameId),
    install: (gameId: string): Promise<void> => ipcRenderer.invoke(IPC.gameInstall, gameId),
    uninstall: (gameId: string): Promise<LibrarySnapshot> =>
      ipcRenderer.invoke(IPC.gameUninstall, gameId),
    cancelLaunch: (): Promise<boolean> => ipcRenderer.invoke(IPC.gameLaunchCancel),
    closeSession: (id: number): Promise<boolean> => ipcRenderer.invoke(IPC.gameSessionClose, id),
    resumeSession: (): Promise<boolean> => ipcRenderer.invoke(IPC.gameSessionResume),
    launcherKeyboard: (): Promise<boolean> => ipcRenderer.invoke(IPC.gameLauncherKeyboard),
    stopTracking: (): Promise<boolean> => ipcRenderer.invoke(IPC.gameTrackingStop),
    getLaunchStatus: (): Promise<GameLaunchStatus> => ipcRenderer.invoke(IPC.gameLaunchGet),
    revealLauncher: (): Promise<boolean> => ipcRenderer.invoke(IPC.gameLaunchRevealLauncher),
    onLaunchStatus: (callback: (status: GameLaunchStatus) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, status: GameLaunchStatus): void =>
        callback(status)
      ipcRenderer.on(IPC.gameLaunchStatus, listener)
      return () => ipcRenderer.removeListener(IPC.gameLaunchStatus, listener)
    },
    resolveTrailer: (gameId: string): Promise<import('../shared/gameTrailer').GameTrailer | null> =>
      ipcRenderer.invoke(IPC.gameTrailerResolve, gameId),
    resolveTitleMusic: (gameId: string): Promise<import('../shared/gameTitleMusic').GameTitleMusic | null> =>
      ipcRenderer.invoke(IPC.gameTitleMusicResolve, gameId),
    resolveCompletionTimes: (gameId: string): Promise<GameCompletionTimes | null> =>
      ipcRenderer.invoke(IPC.gameCompletionTimesResolve, gameId),
    resolveAchievements: (
      gameId: string,
      force = false
    ): Promise<GameAchievementsSnapshot | null> =>
      ipcRenderer.invoke(IPC.gameAchievementsResolve, gameId, force),
    resolveAchievementGuide: (
      gameId: string,
      achievementId: string
    ): Promise<AchievementGuideResult> =>
      ipcRenderer.invoke(IPC.gameAchievementGuideResolve, gameId, achievementId),
    syncAchievements: (): Promise<void> => ipcRenderer.invoke(IPC.gameAchievementsSync)
  },
  retroArch: {
    status: (): Promise<RetroArchStatusSnapshot> => ipcRenderer.invoke(IPC.retroArchStatus),
    command: (name: RetroArchCommandName): Promise<RetroArchCommandResult> =>
      ipcRenderer.invoke(IPC.retroArchCommand, name),
    returnToGame: (): Promise<boolean> => ipcRenderer.invoke(IPC.retroArchReturn),
    onPauseRequested: (callback: () => void): (() => void) => {
      const listener = (): void => callback()
      ipcRenderer.on(IPC.retroArchPauseRequested, listener)
      return () => ipcRenderer.removeListener(IPC.retroArchPauseRequested, listener)
    }
  },
  image: {
    getTokenStatus: (): Promise<SteamGridDbTokenStatus> =>
      ipcRenderer.invoke(IPC.imageTokenStatusGet),
    setToken: (token: string): Promise<SteamGridDbTokenStatus> =>
      ipcRenderer.invoke(IPC.imageTokenSet, token),
    clearToken: (): Promise<SteamGridDbTokenStatus> =>
      ipcRenderer.invoke(IPC.imageTokenClear),
    clearCache: (): Promise<ArtworkMaintenanceResult> =>
      ipcRenderer.invoke(IPC.imageCacheClear),
    reloadAll: (): Promise<ArtworkMaintenanceResult> =>
      ipcRenderer.invoke(IPC.imageArtworkReload),
    resolve: (gameId: string, orientation: ImageOrientation): Promise<ResolvedImage | null> =>
      ipcRenderer.invoke(IPC.imageResolve, gameId, orientation),
    searchArtwork: (
      gameId: string,
      orientation: Exclude<ImageOrientation, 'icon'>,
      query?: string
    ): Promise<ArtworkSearchOptions> =>
      ipcRenderer.invoke(IPC.imageArtworkSearchList, gameId, orientation, query),
    applySearchedArtwork: (
      gameId: string,
      artworkId: string,
      orientation: Exclude<ImageOrientation, 'icon'>,
      query?: string
    ): Promise<boolean> =>
      ipcRenderer.invoke(IPC.imageArtworkSearchApply, gameId, artworkId, orientation, query),
    selectCustom: (
      gameId: string,
      orientation: ImageOrientation
    ): Promise<boolean> => ipcRenderer.invoke(IPC.imageSelectCustom, gameId, orientation),
    pasteCustom: (
      gameId: string,
      orientation: ImageOrientation
    ): Promise<boolean> => ipcRenderer.invoke(IPC.imagePasteCustom, gameId, orientation),
    resetCustom: (
      gameId: string,
      orientation: ImageOrientation
    ): Promise<boolean> => ipcRenderer.invoke(IPC.imageResetCustom, gameId, orientation),
    hasCustom: (
      gameId: string,
      orientation: ImageOrientation
    ): Promise<boolean> => ipcRenderer.invoke(IPC.imageHasCustom, gameId, orientation),
    reportFailure: (
      gameId: string,
      orientation: ImageOrientation,
      revision: number
    ): Promise<void> =>
      ipcRenderer.invoke(IPC.imageReportFailure, gameId, orientation, revision),
    onUpdated: (callback: (update: ImageUpdate) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, update: ImageUpdate): void => callback(update)
      ipcRenderer.on(IPC.imageUpdated, listener)
      return () => ipcRenderer.removeListener(IPC.imageUpdated, listener)
    },
    onCacheInvalidated: (callback: () => void): (() => void) => {
      const listener = (): void => callback()
      ipcRenderer.on(IPC.imageCacheInvalidated, listener)
      return () => ipcRenderer.removeListener(IPC.imageCacheInvalidated, listener)
    }
  },
  store: {
    get: (): Promise<StoreSnapshot> => ipcRenderer.invoke(IPC.storeGet),
    refresh: (): Promise<StoreSnapshot> => ipcRenderer.invoke(IPC.storeRefresh),
    compareProduct: (productId: string): Promise<StoreSnapshot> =>
      ipcRenderer.invoke(IPC.storeCompareProduct, productId),
    search: (query: string): Promise<StoreSearchResponse> =>
      ipcRenderer.invoke(IPC.storeSearch, query),
    toggleWishlist: (productId: string): Promise<StoreSnapshot> =>
      ipcRenderer.invoke(IPC.storeToggleWishlist, productId),
    setPriceAlert: (productId: string, targetPriceMinor: number): Promise<StoreSnapshot> =>
      ipcRenderer.invoke(IPC.storeSetPriceAlert, productId, targetPriceMinor),
    removePriceAlert: (productId: string): Promise<StoreSnapshot> =>
      ipcRenderer.invoke(IPC.storeRemovePriceAlert, productId),
    setRegion: (region: StoreRegionId): Promise<StoreSnapshot> =>
      ipcRenderer.invoke(IPC.storeSetRegion, region),
    onUpdated: (callback: (snapshot: StoreSnapshot) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, snapshot: StoreSnapshot): void =>
        callback(snapshot)
      ipcRenderer.on(IPC.storeUpdated, listener)
      return () => ipcRenderer.removeListener(IPC.storeUpdated, listener)
    }
  },
  sync: {
    get: (): Promise<SystemSyncStatus> => ipcRenderer.invoke(IPC.syncGet),
    onUpdated: (callback: (status: SystemSyncStatus) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, status: SystemSyncStatus): void => callback(status)
      ipcRenderer.on(IPC.syncUpdated, listener)
      return () => ipcRenderer.removeListener(IPC.syncUpdated, listener)
    }
  },
  performance: {
    reportFailure: (operation: 'get-state' | 'clear-cache'): void => {
      ipcRenderer.send(IPC.performanceDiagnostic, operation)
    },
    getState: (): Promise<InGamePerformanceState> => ipcRenderer.invoke(IPC.performanceModeGet),
    onStateChanged: (callback: (state: InGamePerformanceState) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, state: InGamePerformanceState): void =>
        callback(state)
      ipcRenderer.on(IPC.performanceModeUpdated, listener)
      return () => ipcRenderer.removeListener(IPC.performanceModeUpdated, listener)
    },
    clearRendererMemoryCache: (): { clearedBytes: number; remainingBytes: number } => {
      const before = webFrame.getResourceUsage().images.size
      // Clears only Blink's in-memory decoded image/resource cache; never touches HTTP/disk cache.
      webFrame.clearCache()
      const after = webFrame.getResourceUsage().images.size
      return { clearedBytes: Math.max(0, before - after), remainingBytes: after }
    },
    getRendererImageCacheStats: (): { count: number; size: number; liveSize: number } => {
      const images = webFrame.getResourceUsage().images
      return { count: images.count, size: images.size, liveSize: images.liveSize }
    }
  },
  system: {
    wallpaper: {
      applyOrbit: (): Promise<OrbitWallpaperApplyResult> =>
        ipcRenderer.invoke(IPC.systemWallpaperApply)
    },
    keyboard: {
      show: (): Promise<boolean> => ipcRenderer.invoke(IPC.systemKeyboardShow)
    },
    status: {
      get: (): Promise<SystemStatusSnapshot> => ipcRenderer.invoke(IPC.systemStatusGet),
      refresh: (): Promise<SystemStatusSnapshot> => ipcRenderer.invoke(IPC.systemStatusRefresh),
      openSettings: (target: SystemSettingsTarget): Promise<void> =>
        ipcRenderer.invoke(IPC.systemOpenSettings, target),
      onUpdated: (callback: (snapshot: SystemStatusSnapshot) => void): (() => void) => {
        const listener = (
          _e: Electron.IpcRendererEvent,
          snapshot: SystemStatusSnapshot
        ): void => callback(snapshot)
        ipcRenderer.on(IPC.systemStatusUpdated, listener)
        return () => ipcRenderer.removeListener(IPC.systemStatusUpdated, listener)
      }
    },
    checkUpdates: (): Promise<SystemUpdateSnapshot> =>
      ipcRenderer.invoke(IPC.systemUpdatesCheck),
    openUpdateSettings: (): Promise<void> =>
      ipcRenderer.invoke(IPC.systemOpenUpdateSettings),
    power: (action: SystemPowerAction): Promise<void> =>
      ipcRenderer.invoke(IPC.systemPower, action)
  },
  app: {
    getLogPath: (): Promise<string> => ipcRenderer.invoke(IPC.appLogPath),
    openLegalDocument: (document: 'license' | 'notices'): Promise<boolean> =>
      ipcRenderer.invoke(IPC.appOpenLegalDocument, document),
    openLogFolder: (): Promise<boolean> => ipcRenderer.invoke(IPC.appOpenLogFolder),
    getVersion: (): Promise<string> => ipcRenderer.invoke(IPC.appVersion),
    updates: {
      get: (): Promise<AppUpdateSnapshot> => ipcRenderer.invoke(IPC.appUpdateGet),
      check: (): Promise<AppUpdateSnapshot> => ipcRenderer.invoke(IPC.appUpdateCheck),
      download: (): Promise<AppUpdateSnapshot> => ipcRenderer.invoke(IPC.appUpdateDownload),
      install: (): Promise<AppUpdateSnapshot> => ipcRenderer.invoke(IPC.appUpdateInstall),
      defer: (): Promise<AppUpdateSnapshot> => ipcRenderer.invoke(IPC.appUpdateDefer),
      downloadInstaller: (): Promise<AppUpdateSnapshot> =>
        ipcRenderer.invoke(IPC.appUpdateDownloadInstaller),
      /** Resolves false when there was nothing to show; the new state arrives through onStatus. */
      revealInstaller: (): Promise<boolean> => ipcRenderer.invoke(IPC.appUpdateRevealInstaller),
      onStatus: (callback: (snapshot: AppUpdateSnapshot) => void): (() => void) => {
        const listener = (
          _e: Electron.IpcRendererEvent,
          snapshot: AppUpdateSnapshot
        ): void => callback(snapshot)
        ipcRenderer.on(IPC.appUpdateStatus, listener)
        return () => ipcRenderer.removeListener(IPC.appUpdateStatus, listener)
      }
    },
    control: (action: AppControlAction): Promise<void> => ipcRenderer.invoke(IPC.appControl, action),
    openExternal: (url: string): Promise<void> => ipcRenderer.invoke(IPC.openExternal, url)
  }
}

export type OrbitApi = typeof orbitApi

contextBridge.exposeInMainWorld('electron', electronAPI)
contextBridge.exposeInMainWorld('api', orbitApi)
