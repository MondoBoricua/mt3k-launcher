export type DisplayMode = 'handheld' | 'docked'
export type PerformanceContext = 'handheld' | 'dock' | 'egpu'
export const PERFORMANCE_CONTEXTS: readonly PerformanceContext[] = ['handheld', 'dock', 'egpu']

export type PowerModePreset = 'unchanged' | 'efficiency' | 'balanced' | 'performance'
export const POWER_MODE_PRESETS: readonly PowerModePreset[] = [
  'unchanged',
  'efficiency',
  'balanced',
  'performance'
]

/**
 * Windows performance power slider overlay scheme GUIDs documented by Microsoft:
 * https://learn.microsoft.com/en-us/windows-hardware/customize/desktop/customize-power-slider
 */
export const POWER_OVERLAY_GUIDS: Record<Exclude<PowerModePreset, 'unchanged'>, string> = {
  efficiency: '961cc777-2547-4f9d-8174-7d86181b8a7a',
  balanced: '00000000-0000-0000-0000-000000000000',
  performance: 'ded574b5-45a0-4f42-8737-46345c09c238'
}

/** Standard Windows Balanced power scheme GUID (required for Windows power mode overlays). */
export const WINDOWS_BALANCED_SCHEME_GUID = '381b4222-f694-41f0-9685-ff5bb260df2e'

export interface ExternalPowerManagerConflict {
  detected: boolean
  managers: string[]
  activeSchemeGuid: string | null
  activeSchemeName: string | null
  nonBalancedPlan: boolean
}

export const FPS_LIMIT_PRESETS = [30, 40, 45, 60, 90, 120] as const
export const FPS_LIMIT_MIN = 20
export const FPS_LIMIT_MAX = 240

export interface PerformanceProfile {
  powerMode: PowerModePreset
  fpsLimit: number | null
}

export type PerformanceProfileEntry = Partial<Record<PerformanceContext, PerformanceProfile>>

export interface VideoAdapterInfo {
  name: string
  pnpDeviceId?: string
  adapterCompatibility?: string
  status?: string
  configManagerErrorCode?: number
  busHint?: string
}

export type ExternalGpuReason = 'external-bus' | 'discrete-plus-integrated' | 'none'

export interface PerformanceContextDetection {
  context: PerformanceContext
  displayMode: DisplayMode
  egpuDetected: boolean
  egpuReason: ExternalGpuReason
  adapters: string[]
  externalGpuName?: string
}

export interface PerformanceSystemStatus {
  supported: boolean
  detection: PerformanceContextDetection
  rtssInstalled: boolean
  rtssPath: string | null
  rtssReloadSupported: boolean
  powerOverlaySupported: boolean
  currentPowerOverlay: PowerModePreset | 'custom' | 'unknown'
  powerConflict: ExternalPowerManagerConflict
}

export interface PerformanceGameView {
  entry: PerformanceProfileEntry
  status: PerformanceSystemStatus
  exeName: string | null
}

export interface PowerOverlayRestoreEntry {
  previousGuid: string
  appliedGuid: string
}

export interface RtssRestoreEntry {
  profilePath: string
  rtssDir: string
  exeName: string
  existed: boolean
  backupPath?: string
  appliedLimit: number
}

export interface PerformanceRestoreJournal {
  powerOverlay?: PowerOverlayRestoreEntry
  rtss?: RtssRestoreEntry
}

export interface LaunchProfile { width: number; height: number; refreshHz: number; hdr?: boolean }
export type LaunchProfileEntry = Partial<Record<DisplayMode, LaunchProfile>>
export interface DisplaySnapshot { deviceName: string; identity: string; profile: LaunchProfile }
export interface RestoreJournal {
  version: 1
  previous?: DisplaySnapshot
  applied?: DisplaySnapshot
  performance?: PerformanceRestoreJournal
}
export interface DisplayModeList {
  mode: DisplayMode
  modes: LaunchProfile[]
  hdrAvailable: boolean
  supported: boolean
}
export type PerformanceWarningReason =
  | 'power-conflict'
  | 'power-apply-failed'
  | 'power-restore-failed'
  | 'power-no-effect'
  | 'rtss-missing'
  | 'rtss-no-exe'
  | 'rtss-apply-failed'
  | 'rtss-restore-failed'
  | 'rtss-reload-failed'

export type LaunchProfileEvent =
  | { kind: 'confirm'; token: string; profile: LaunchProfile }
  | { kind: 'closed' | 'restored' }
  | { kind: 'error'; reason?: 'pending-journal' }
  | { kind: 'perf-warning'; reason: PerformanceWarningReason; manager?: string }

/** Lo que el botón de olvidar le devuelve al renderer. */
export type LaunchProfileDiscardResult = 'forgotten' | 'busy' | 'absent'

export type LaunchWithPendingJournalDecision = 'launch' | 'apply-profile' | 'refuse-pending-journal'

export function detectDisplayMode(displays: readonly { internal?: boolean }[]): DisplayMode {
  if (displays.some((display) => display.internal === false)) return 'docked'
  if (displays.every((display) => typeof display.internal === 'boolean')) return 'handheld'
  return displays.length > 1 ? 'docked' : 'handheld'
}

// Do not borrow a TV profile for the internal panel (or vice versa).
export function selectProfile(entry: LaunchProfileEntry | undefined, mode: DisplayMode): LaunchProfile | undefined {
  const profile = entry?.[mode]
  return profile ? { ...profile } : undefined
}

export function isProfile(value: unknown): value is LaunchProfile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const p = value as LaunchProfile
  return Number.isInteger(p.width) && p.width >= 320 && p.width <= 32768 &&
    Number.isInteger(p.height) && p.height >= 200 && p.height <= 32768 &&
    Number.isInteger(p.refreshHz) && p.refreshHz >= 1 && p.refreshHz <= 1000 &&
    (p.hdr === undefined || typeof p.hdr === 'boolean') &&
    Object.keys(value).every((key) => ['width', 'height', 'refreshHz', 'hdr'].includes(key))
}

export function sameProfile(a: LaunchProfile, b: LaunchProfile): boolean {
  return a.width === b.width && a.height === b.height && a.refreshHz === b.refreshHz && a.hdr === b.hdr
}

export function validateProfile(profile: unknown, availableModes: readonly LaunchProfile[]): profile is LaunchProfile {
  return isProfile(profile) && availableModes.some((mode) => sameProfile(profile, mode))
}

export function restorePlan(previous: DisplaySnapshot, applied: DisplaySnapshot): DisplaySnapshot | null {
  if (previous.deviceName !== applied.deviceName || previous.identity !== applied.identity) return null
  return sameProfile(previous.profile, applied.profile) ? null : { ...previous, profile: { ...previous.profile } }
}

/**
 * Un journal pendiente no puede tapar un juego que no tiene perfil
 * para el modo de ahora. Solo se niega el lanzamiento que aplicaría
 * otro perfil encima de una restauración que todavía no se pudo hacer.
 */
export function decideLaunchWithPendingJournal(input: {
  journalPending: boolean
  hasProfileForMode: boolean
}): LaunchWithPendingJournalDecision {
  if (input.journalPending) {
    return input.hasProfileForMode ? 'refuse-pending-journal' : 'launch'
  }
  return input.hasProfileForMode ? 'apply-profile' : 'launch'
}

/**
 * El escritorio se devuelve al cerrar la sesión, también si el
 * lanzamiento terminó en error y nunca llegó a idle.
 */
export function shouldRestoreLaunchProfile(phase: string): boolean {
  return phase === 'idle' || phase === 'error' || phase === 'complete'
}

/**
 * Al arrancar se lee el journal aunque el toggle esté apagado:
 * devolver el escritorio no depende de que la función siga prendida.
 */
export function shouldRecoverDisplayJournalOnStartup(journalOnDisk: boolean): boolean {
  return journalOnDisk
}

/** Reintentar solo cuando el monitor puede haber vuelto, y no en medio de una confirmación. */
export function shouldRetryPendingDisplayRestore(input: {
  eventName: string
  confirmationPending: boolean
  journalPending: boolean
}): boolean {
  if (input.confirmationPending || !input.journalPending) return false
  return input.eventName === 'display-added' || input.eventName === 'display-metrics-changed'
}

/**
 * Olvidar el journal es explícito. Si todavía hay un "¿ves esta pantalla?"
 * en curso, no se borra: primero hay que cerrar ese aviso.
 */
export function decideDiscardPendingRestore(input: {
  confirmed: boolean
  confirmationPending: boolean
  journalPending: boolean
}): 'forget' | 'keep' | 'busy' {
  if (!input.confirmed) return 'keep'
  if (input.confirmationPending) return 'busy'
  if (!input.journalPending) return 'keep'
  return 'forget'
}

/**
 * Identidad distinta o monitor ausente: el journal se queda y se puede
 * reintentar. Otro fallo (el modo no pasó la prueba, por ejemplo) también
 * conserva el journal, pero no es "el monitor se fue".
 */
export function displayRestoreFailureIsMonitor(message: string): boolean {
  return (
    message.includes('Display identity changed') ||
    message.includes('Display disconnected') ||
    message.includes('Display monitor disconnected') ||
    message.includes('Display monitor identity unavailable') ||
    message.includes('Primary display unavailable')
  )
}

const GUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VIRTUAL_GPU_REGEX =
  /virtual|indirect|basic display|remote display|iddcx|spacedesk|parsec|sunshine|miracast|hyper-v|vmware|citrix|rdp|luminoncore/i
const EXTERNAL_BUS_REGEX = /thunderbolt|usb4|\btbt\b|oculink|egpu|external/i
const NVIDIA_DISCRETE_REGEX = /nvidia|geforce|\brtx\b|\bgtx\b|quadro|titan|tesla/i
const AMD_DISCRETE_REGEX =
  /\bradeon(?:\(tm\))?\s+rx\b|\bradeon\s+pro\b|\bradeon\s+vii\b|\bradeon\s+r[79]\b|\bfury\b|\bfirepro\b|\binstinct\b/i
const INTEL_DISCRETE_REGEX = /\bintel(?:\(r\))?\s+arc(?:\(tm\))?\s+[ab]\d{3}/i
const AMD_IGPU_REGEX = /\bradeon\b|\bamd\b/i
const INTEL_IGPU_REGEX = /\bintel(?:\(r\))?\b.*\b(uhd|iris|hd graphics|graphics|arc\(tm\) graphics)\b/i

export function isPerformanceContext(value: unknown): value is PerformanceContext {
  return value === 'handheld' || value === 'dock' || value === 'egpu'
}

export function isPowerModePreset(value: unknown): value is PowerModePreset {
  return value === 'unchanged' || value === 'efficiency' || value === 'balanced' || value === 'performance'
}

export function isValidFpsLimit(value: unknown): value is number | null {
  if (value === null) return true
  return typeof value === 'number' && Number.isInteger(value) && value >= FPS_LIMIT_MIN && value <= FPS_LIMIT_MAX
}

export function isPerformanceProfile(value: unknown): value is PerformanceProfile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const candidate = value as Record<string, unknown>
  const keys = Object.keys(candidate)
  if (keys.some((key) => key !== 'powerMode' && key !== 'fpsLimit')) return false
  return isPowerModePreset(candidate.powerMode) && isValidFpsLimit(candidate.fpsLimit)
}

export function isNoopPerformanceProfile(profile: PerformanceProfile | undefined): boolean {
  return !profile || (profile.powerMode === 'unchanged' && profile.fpsLimit === null)
}

export function hasAnyPerformanceProfile(entry: PerformanceProfileEntry | undefined): boolean {
  if (!entry) return false
  return PERFORMANCE_CONTEXTS.some((context) => {
    const profile = entry[context]
    return Boolean(profile && isPerformanceProfile(profile) && !isNoopPerformanceProfile(profile))
  })
}

export function selectPerformanceProfile(
  entry: PerformanceProfileEntry | undefined,
  context: PerformanceContext
): PerformanceProfile | undefined {
  const profile = entry?.[context]
  if (!profile || !isPerformanceProfile(profile) || isNoopPerformanceProfile(profile)) return undefined
  return { ...profile }
}

export function isGuidString(value: unknown): value is string {
  return typeof value === 'string' && GUID_REGEX.test(value.trim())
}

export function normalizeGuid(value: string): string {
  const trimmed = value.trim().replace(/^\{|\}$/g, '').toLowerCase()
  if (!GUID_REGEX.test(trimmed)) throw new Error(`Invalid GUID: ${value}`)
  return trimmed
}

export function powerPresetFromOverlayGuid(guid: string): PowerModePreset | 'custom' {
  const normalized = normalizeGuid(guid)
  if (normalized === POWER_OVERLAY_GUIDS.efficiency) return 'efficiency'
  if (normalized === POWER_OVERLAY_GUIDS.balanced) return 'balanced'
  if (normalized === POWER_OVERLAY_GUIDS.performance) return 'performance'
  return 'custom'
}

/**
 * Parse `powercfg /getactivescheme` output in any Windows locale, e.g.:
 * `Power Scheme GUID: 8b6330f7-1111-2222-3333-444444444444  (Winhanced)`
 */
export function parsePowerCfgActiveScheme(output: string): {
  guid: string | null
  name: string | null
} {
  const guidMatch = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(output)
  const guid = guidMatch ? guidMatch[1].toLowerCase() : null
  const nameMatch = /\(([^()]+)\)\s*$/m.exec(output.trim())
  const name = nameMatch ? nameMatch[1].trim() : null
  return { guid, name }
}

const EXTERNAL_POWER_PROCESS_RULES: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'Winhanced', pattern: /^winhanced(?:[-_.a-z0-9]*)?\.exe$/i },
  {
    label: 'Armoury Crate',
    pattern: /^(?:armourycrate(?:\.[a-z0-9_.-]+)?|asusoptimization(?:startuptask)?|acpowernotification|rog\.?live(?:service)?)\.exe$/i
  },
  {
    label: 'Handheld Companion',
    pattern: /^(?:handheld\s*companion(?:\.[a-z0-9_.-]+)?|handheldcompanion(?:service)?)\.exe$/i
  },
  { label: 'G-Helper', pattern: /^g-?helper\.exe$/i }
]

const EXTERNAL_POWER_SCHEME_RULES: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'Winhanced', pattern: /\bwinhanced\b/i },
  { label: 'Armoury Crate', pattern: /\b(?:armoury\s*crate|asus|rog|turbo|silent)\b/i },
  { label: 'Handheld Companion', pattern: /\bhandheld\s*companion\b/i },
  { label: 'G-Helper', pattern: /\bg-?helper\b/i }
]

/**
 * Detect whether another power-management tool (Winhanced, Armoury Crate, Handheld Companion,
 * G-Helper) is actively managing Windows power via running processes or a custom active power plan.
 * When detected, MT3K Launcher skips applying Windows power mode overlays by default so it does not
 * fight the other tool.
 */
export function detectExternalPowerManager(input: {
  activeSchemeGuid?: string | null
  activeSchemeName?: string | null
  runningProcesses?: readonly string[]
}): ExternalPowerManagerConflict {
  const activeSchemeGuid = input.activeSchemeGuid ? input.activeSchemeGuid.trim().toLowerCase() : null
  const activeSchemeName = input.activeSchemeName ? input.activeSchemeName.trim() : null
  const nonBalancedPlan = Boolean(
    activeSchemeGuid && activeSchemeGuid !== WINDOWS_BALANCED_SCHEME_GUID
  )
  const managers: string[] = []
  const addManager = (label: string): void => {
    if (!managers.includes(label)) managers.push(label)
  }

  for (const rawProc of input.runningProcesses ?? []) {
    const proc = rawProc.trim().split(/[\\/]+/).pop() ?? ''
    if (!proc) continue
    for (const rule of EXTERNAL_POWER_PROCESS_RULES) {
      if (rule.pattern.test(proc)) addManager(rule.label)
    }
  }

  if (activeSchemeName && nonBalancedPlan) {
    for (const rule of EXTERNAL_POWER_SCHEME_RULES) {
      if (rule.pattern.test(activeSchemeName)) addManager(rule.label)
    }
  }

  return {
    detected: managers.length > 0,
    managers,
    activeSchemeGuid,
    activeSchemeName,
    nonBalancedPlan
  }
}

/** Encode a canonical GUID string into the 16-byte Windows GUID layout (Data1/2/3 LE, Data4 BE). */
export function guidToWindowsBytes(guid: string): Uint8Array {
  const hex = normalizeGuid(guid).replace(/-/g, '')
  const bytes = new Uint8Array(16)
  // Data1 (4 bytes, little-endian)
  bytes[0] = Number.parseInt(hex.slice(6, 8), 16)
  bytes[1] = Number.parseInt(hex.slice(4, 6), 16)
  bytes[2] = Number.parseInt(hex.slice(2, 4), 16)
  bytes[3] = Number.parseInt(hex.slice(0, 2), 16)
  // Data2 (2 bytes, little-endian)
  bytes[4] = Number.parseInt(hex.slice(10, 12), 16)
  bytes[5] = Number.parseInt(hex.slice(8, 10), 16)
  // Data3 (2 bytes, little-endian)
  bytes[6] = Number.parseInt(hex.slice(14, 16), 16)
  bytes[7] = Number.parseInt(hex.slice(12, 14), 16)
  // Data4 (8 bytes, big-endian)
  for (let i = 0; i < 8; i++) {
    bytes[8 + i] = Number.parseInt(hex.slice(16 + i * 2, 18 + i * 2), 16)
  }
  return bytes
}

/** Decode a 16-byte Windows GUID buffer into canonical lowercase hyphenated format. */
export function windowsBytesToGuid(bytes: Uint8Array): string {
  if (bytes.length < 16) throw new Error('GUID buffer must be at least 16 bytes')
  const h = (n: number): string => n.toString(16).padStart(2, '0')
  const d1 = `${h(bytes[3])}${h(bytes[2])}${h(bytes[1])}${h(bytes[0])}`
  const d2 = `${h(bytes[5])}${h(bytes[4])}`
  const d3 = `${h(bytes[7])}${h(bytes[6])}`
  const d4a = `${h(bytes[8])}${h(bytes[9])}`
  const d4b = `${h(bytes[10])}${h(bytes[11])}${h(bytes[12])}${h(bytes[13])}${h(bytes[14])}${h(bytes[15])}`
  return `${d1}-${d2}-${d3}-${d4a}-${d4b}`
}

function isActiveHardwareAdapter(adapter: VideoAdapterInfo): boolean {
  const name = adapter.name.trim()
  if (!name || VIRTUAL_GPU_REGEX.test(name)) return false
  if (typeof adapter.configManagerErrorCode === 'number' && adapter.configManagerErrorCode !== 0) return false
  if (typeof adapter.status === 'string' && adapter.status.trim() !== '' && adapter.status.trim().toLowerCase() !== 'ok') {
    return false
  }
  return true
}

function isDiscreteGpu(adapter: VideoAdapterInfo): boolean {
  const name = adapter.name.trim()
  const pnp = (adapter.pnpDeviceId ?? '').toUpperCase()
  if (NVIDIA_DISCRETE_REGEX.test(name) || pnp.includes('VEN_10DE')) return true
  if (AMD_DISCRETE_REGEX.test(name)) return true
  if (INTEL_DISCRETE_REGEX.test(name)) return true
  return false
}

function isIntegratedGpu(adapter: VideoAdapterInfo): boolean {
  if (isDiscreteGpu(adapter)) return false
  const name = adapter.name.trim()
  return AMD_IGPU_REGEX.test(name) || INTEL_IGPU_REGEX.test(name)
}

/**
 * Detect an active external GPU from WMI Win32_VideoController + PnP parent hints.
 * WMI cannot reliably separate an OCuLink/PCIe-tunneled eGPU from an internal dGPU
 * when no USB4/Thunderbolt bridge string is exposed; in that case an active discrete
 * GPU present alongside an integrated GPU is classified as `egpu` (`discrete-plus-integrated`).
 */
export function detectExternalGpu(adapters: readonly VideoAdapterInfo[]): {
  detected: boolean
  reason: ExternalGpuReason
  adapters: string[]
  externalGpuName?: string
} {
  const active = adapters.filter(isActiveHardwareAdapter)
  const names = active.map((adapter) => adapter.name.trim())
  const discrete = active.filter(isDiscreteGpu)
  const busMatch = discrete.find((adapter) => Boolean(adapter.busHint && EXTERNAL_BUS_REGEX.test(adapter.busHint)))
  if (busMatch) {
    return {
      detected: true,
      reason: 'external-bus',
      adapters: names,
      externalGpuName: busMatch.name.trim()
    }
  }
  const hasIntegrated = active.some(isIntegratedGpu)
  if (hasIntegrated && discrete.length > 0) {
    return {
      detected: true,
      reason: 'discrete-plus-integrated',
      adapters: names,
      externalGpuName: discrete[0].name.trim()
    }
  }
  return { detected: false, reason: 'none', adapters: names }
}

/** Resultant performance context: `egpu` wins over `dock`, which wins over `handheld`. */
export function detectPerformanceContext(input: {
  displays: readonly { internal?: boolean }[]
  adapters: readonly VideoAdapterInfo[]
}): PerformanceContextDetection {
  const displayMode = detectDisplayMode(input.displays)
  const egpu = detectExternalGpu(input.adapters)
  const context: PerformanceContext = egpu.detected
    ? 'egpu'
    : displayMode === 'docked'
      ? 'dock'
      : 'handheld'
  return {
    context,
    displayMode,
    egpuDetected: egpu.detected,
    egpuReason: egpu.reason,
    adapters: egpu.adapters,
    externalGpuName: egpu.externalGpuName
  }
}

/** Extract and validate a safe RTSS executable basename (e.g. `Cyberpunk2077.exe`). */
export function sanitizeRtssExeName(value: string | undefined | null): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().replace(/^"|"$/g, '')
  if (!trimmed) return null
  const parts = trimmed.split(/[\\/]+/).filter(Boolean)
  const base = parts[parts.length - 1] ?? ''
  if (!base || base.length > 200 || base.includes('..') || /[\u0000-\u001f\u007f<>:"|?*]/.test(base)) {
    return null
  }
  return /^[a-z0-9_.+() -]+\.exe$/i.test(base) ? base : null
}

/** Normalize a Windows registry value or path into an RTSS install directory candidate. */
export function normalizeRtssDirectoryCandidate(raw: string | undefined | null): string | null {
  if (typeof raw !== 'string') return null
  const firstSegment = raw.trim().split(',')[0]?.trim() ?? ''
  const cleaned = firstSegment.replace(/^"|"$/g, '').trim()
  if (!cleaned || /[\u0000-\u001f\u007f]/.test(cleaned)) return null
  const normalized = cleaned.replace(/\//g, '\\').replace(/\\+$/, '')
  if (/\.exe$/i.test(normalized)) {
    const idx = normalized.lastIndexOf('\\')
    return idx > 0 ? normalized.slice(0, idx) : null
  }
  return normalized || null
}

/**
 * Patch `Limit=<fps>` inside `[Framerate]` of an RTSS `Profiles\<exe>.cfg` file,
 * preserving all other sections, keys, and line endings.
 */
export function patchRtssProfileLimit(content: string | null, limit: number): string {
  if (!Number.isInteger(limit) || limit < 0 || limit > FPS_LIMIT_MAX) {
    throw new Error(`Invalid RTSS framerate limit: ${limit}`)
  }
  if (!content || content.trim().length === 0) {
    return `[Framerate]\r\nLimit=${limit}\r\n`
  }
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const hadTrailingNewline = content.endsWith('\n')
  const lines = content.replace(/\r?\n$/, '').split(/\r?\n/)
  let inFramerate = false
  let framerateHeaderIndex = -1
  let replaced = false

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (/^\[[^\]]+\]$/.test(trimmed)) {
      inFramerate = trimmed.toLowerCase() === '[framerate]'
      if (inFramerate && framerateHeaderIndex === -1) framerateHeaderIndex = i
      continue
    }
    if (inFramerate && /^limit\s*=/i.test(trimmed)) {
      lines[i] = `Limit=${limit}`
      replaced = true
      break
    }
  }

  if (!replaced) {
    if (framerateHeaderIndex >= 0) {
      lines.splice(framerateHeaderIndex + 1, 0, `Limit=${limit}`)
    } else {
      if (lines.length > 0 && lines[lines.length - 1].trim() !== '') lines.push('')
      lines.push('[Framerate]', `Limit=${limit}`)
    }
  }

  return `${lines.join(eol)}${hadTrailingNewline ? eol : ''}`
}

/** Read `[Framerate]` `Limit=` integer from an RTSS `.cfg` string, or null if absent. */
export function parseRtssProfileLimit(content: string | null): number | null {
  if (!content) return null
  const lines = content.split(/\r?\n/)
  let inFramerate = false
  for (const line of lines) {
    const trimmed = line.trim()
    if (/^\[[^\]]+\]$/.test(trimmed)) {
      inFramerate = trimmed.toLowerCase() === '[framerate]'
      continue
    }
    if (inFramerate) {
      const match = /^limit\s*=\s*(\d+)$/i.exec(trimmed)
      if (match) return Number.parseInt(match[1], 10)
    }
  }
  return null
}

function isSafePathString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(value)
}

export function isPerformanceRestoreJournal(value: unknown): value is PerformanceRestoreJournal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const perf = value as Record<string, unknown>
  const keys = Object.keys(perf)
  if (keys.length === 0 || keys.some((key) => key !== 'powerOverlay' && key !== 'rtss')) return false

  if (perf.powerOverlay !== undefined) {
    if (!perf.powerOverlay || typeof perf.powerOverlay !== 'object' || Array.isArray(perf.powerOverlay)) return false
    const p = perf.powerOverlay as Record<string, unknown>
    if (Object.keys(p).some((key) => key !== 'previousGuid' && key !== 'appliedGuid')) return false
    if (!isGuidString(p.previousGuid) || !isGuidString(p.appliedGuid)) return false
  }

  if (perf.rtss !== undefined) {
    if (!perf.rtss || typeof perf.rtss !== 'object' || Array.isArray(perf.rtss)) return false
    const r = perf.rtss as Record<string, unknown>
    if (Object.keys(r).some((key) => !['profilePath', 'rtssDir', 'exeName', 'existed', 'backupPath', 'appliedLimit'].includes(key))) {
      return false
    }
    if (!isSafePathString(r.profilePath) || !isSafePathString(r.rtssDir)) return false
    if (!sanitizeRtssExeName(typeof r.exeName === 'string' ? r.exeName : null)) return false
    if (typeof r.existed !== 'boolean') return false
    if (r.existed && !isSafePathString(r.backupPath)) return false
    if (!r.existed && r.backupPath !== undefined) return false
    if (!isValidFpsLimit(r.appliedLimit) || r.appliedLimit === null) return false
  }

  return perf.powerOverlay !== undefined || perf.rtss !== undefined
}

export function isRestoreJournal(value: unknown): value is RestoreJournal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const j = value as RestoreJournal & Record<string, unknown>
  if (j.version !== 1) return false
  if (Object.keys(j).some((key) => !['version', 'previous', 'applied', 'performance'].includes(key))) return false

  const hasDisplay = j.previous !== undefined || j.applied !== undefined
  const validSnapshot = (s: DisplaySnapshot | undefined): s is DisplaySnapshot => Boolean(s &&
    typeof s.deviceName === 'string' && /^\\\\\.\\DISPLAY\d{1,3}$/.test(s.deviceName) &&
    typeof s.identity === 'string' && s.identity.length > 0 && s.identity.length <= 512 && isProfile(s.profile))

  if (hasDisplay) {
    if (!validSnapshot(j.previous) || !validSnapshot(j.applied)) return false
    if (j.previous.deviceName !== j.applied.deviceName || j.previous.identity !== j.applied.identity) return false
  }

  const hasPerformance = j.performance !== undefined
  if (hasPerformance && !isPerformanceRestoreJournal(j.performance)) return false

  return hasDisplay || hasPerformance
}
