import { useCallback, useEffect, useState } from 'react'
import {
  FPS_LIMIT_MAX,
  FPS_LIMIT_MIN,
  FPS_LIMIT_PRESETS,
  PERFORMANCE_CONTEXTS,
  POWER_MODE_PRESETS,
  isValidFpsLimit,
  type LaunchProfile,
  type PerformanceContext,
  type PerformanceGameView,
  type PerformanceProfile,
  type PowerModePreset
} from '@shared/launchProfilePolicy'
import { languageLocale } from '@shared/language'
import type { TranslationKey } from '@renderer/i18n/translations'
import { useT } from '@renderer/i18n/useT'
import { notify } from '@renderer/state/notificationStore'
import { usePreferencesStore } from '@renderer/state/preferencesStore'
import { useLaunchProfileStore } from '@renderer/state/launchProfileStore'
import { FocusableButton } from './FocusableButton'

const CONTEXT_LABEL_KEYS: Record<PerformanceContext, TranslationKey> = {
  handheld: 'performanceProfiles.context.handheld',
  dock: 'performanceProfiles.context.dock',
  egpu: 'performanceProfiles.context.egpu'
}

const POWER_LABEL_KEYS: Record<PowerModePreset, TranslationKey> = {
  unchanged: 'performanceProfiles.power.unchanged',
  efficiency: 'performanceProfiles.power.efficiency',
  balanced: 'performanceProfiles.power.balanced',
  performance: 'performanceProfiles.power.performance'
}

export function LaunchProfileEditor({ gameId }: { gameId: string }): JSX.Element {
  const t = useT()
  const language = usePreferencesStore((s) => s.language)
  const { display, entry, editingMode, selection, busy, error, load, editMode, cycle, save } = useLaunchProfileStore()
  useEffect(() => { void load(gameId) }, [gameId, load])
  const format = (p: LaunchProfile): string => t('launchProfiles.resolution', {
    width: p.width.toLocaleString(languageLocale(language)), height: p.height.toLocaleString(languageLocale(language)),
    hz: p.refreshHz.toLocaleString(languageLocale(language))
  })
  const current = display?.mode === editingMode
  const selected = display?.modes[selection]
  return (
    <div className="space-y-3 rounded-2xl border border-white/10 bg-black/20 p-4" data-launch-profile-editor>
      <h3 className="text-base font-semibold text-white/90">{t('launchProfiles.title')}</h3>
      <p className="text-sm text-muted">{t('launchProfiles.editorHint')}</p>
      {display && <p className="text-sm">{t('launchProfiles.current', { mode: t(`launchProfiles.${display.mode}`) })}</p>}
      <div className="flex flex-wrap gap-2">
        {(['handheld', 'docked'] as const).map((mode) => (
          <FocusableButton key={mode} type="button" variant={editingMode === mode ? 'solid' : 'ghost'} aria-pressed={editingMode === mode} disabled={busy} onClick={() => editMode(mode)}>{t(`launchProfiles.${mode}`)}</FocusableButton>
        ))}
        <FocusableButton type="button" variant="ghost" disabled={busy} onClick={() => void load(gameId)}>{t('launchProfiles.refresh')}</FocusableButton>
      </div>
      <p className="text-sm" role="status">{t('launchProfiles.saved', { profile: entry[editingMode] ? format(entry[editingMode]!) : t('launchProfiles.none') })}</p>
      {busy && <p role="status">{t('launchProfiles.loading')}</p>}
      {error && <p role="alert" className="text-red-300">{t('launchProfiles.error')}</p>}
      {display && !display.supported && <p className="text-sm text-muted">{t('launchProfiles.unavailable')}</p>}
      {display?.supported && !current && <p className="text-sm text-muted">{t('launchProfiles.connect')}</p>}
      {display?.supported && current && (
        <div className="space-y-3">
          <p className="text-sm tabular-nums" aria-live="polite">{selected ? format(selected) : t('launchProfiles.none')}</p>
          <div className="flex flex-wrap gap-3">
            <FocusableButton type="button" className="px-4 disabled:opacity-40" variant="ghost" disabled={busy || !selected} onClick={() => cycle(-1)}>{t('launchProfiles.previous')}</FocusableButton>
            <FocusableButton type="button" className="px-4 disabled:opacity-40" variant="ghost" disabled={busy || !selected} onClick={() => cycle(1)}>{t('launchProfiles.next')}</FocusableButton>
          </div>
          <FocusableButton type="button" disabled={busy || !selected} onClick={() => selected && void save(selected)}>{t('launchProfiles.save')}</FocusableButton>
        </div>
      )}
      <p className="text-xs text-muted">{t('launchProfiles.hdrUnavailable')}</p>
      <FocusableButton type="button" variant="ghost" disabled={busy || !entry[editingMode]} onClick={() => void save(null)}>{t('launchProfiles.clear')}</FocusableButton>
    </div>
  )
}

export function PerformanceProfileEditor({ gameId }: { gameId: string }): JSX.Element {
  const t = useT()
  const language = usePreferencesStore((s) => s.language)
  const [view, setView] = useState<PerformanceGameView | null>(null)
  const [editingContext, setEditingContext] = useState<PerformanceContext>('handheld')
  const [customFps, setCustomFps] = useState('')
  const [customInvalid, setCustomInvalid] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)

  const load = useCallback(async (force = false, selectDetected = false) => {
    setBusy(true)
    setLoadFailed(false)
    try {
      const next = await window.api.performanceProfiles.get(gameId, force)
      setView(next)
      if (selectDetected) {
        const ctx = next.status.detection.context
        setEditingContext(ctx)
        const existing = next.entry[ctx]
        setCustomFps(existing?.fpsLimit ? String(existing.fpsLimit) : '')
        setCustomInvalid(false)
      }
    } catch {
      setLoadFailed(true)
    } finally {
      setBusy(false)
    }
  }, [gameId])

  useEffect(() => {
    void load(false, true)
  }, [load])

  const selectContext = (ctx: PerformanceContext): void => {
    setEditingContext(ctx)
    const existing = view?.entry[ctx]
    setCustomFps(existing?.fpsLimit ? String(existing.fpsLimit) : '')
    setCustomInvalid(false)
  }

  const currentSaved: PerformanceProfile = view?.entry[editingContext] ?? {
    powerMode: 'unchanged',
    fpsLimit: null
  }

  const persist = async (nextProfile: PerformanceProfile | null): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const entry = await window.api.performanceProfiles.save(gameId, editingContext, nextProfile)
      setView((prev) => (prev ? { ...prev, entry } : prev))
      const savedAfter = entry[editingContext]
      setCustomFps(savedAfter?.fpsLimit ? String(savedAfter.fpsLimit) : '')
      setCustomInvalid(false)
    } catch {
      notify({
        tone: 'error',
        titleKey: 'performanceProfiles.title',
        messageKey: 'performanceProfiles.saveError',
        force: true
      })
    } finally {
      setBusy(false)
    }
  }

  const choosePowerMode = (powerMode: PowerModePreset): void => {
    void persist({ powerMode, fpsLimit: currentSaved.fpsLimit })
  }

  const chooseFpsLimit = (fpsLimit: number | null): void => {
    setCustomInvalid(false)
    void persist({ powerMode: currentSaved.powerMode, fpsLimit })
  }

  const applyCustomFps = (): void => {
    const trimmed = customFps.trim()
    if (!/^\d+$/.test(trimmed)) {
      setCustomInvalid(true)
      return
    }
    const parsed = Number.parseInt(trimmed, 10)
    if (!isValidFpsLimit(parsed) || parsed === null) {
      setCustomInvalid(true)
      return
    }
    setCustomInvalid(false)
    void persist({ powerMode: currentSaved.powerMode, fpsLimit: parsed })
  }

  const formatSummary = (profile: PerformanceProfile | undefined): string => {
    if (!profile || (profile.powerMode === 'unchanged' && profile.fpsLimit === null)) {
      return t('performanceProfiles.none')
    }
    const parts: string[] = []
    if (profile.powerMode !== 'unchanged') {
      parts.push(t('performanceProfiles.summaryPower', { mode: t(POWER_LABEL_KEYS[profile.powerMode]) }))
    }
    if (profile.fpsLimit !== null) {
      parts.push(
        t('performanceProfiles.summaryFps', {
          fps: profile.fpsLimit.toLocaleString(languageLocale(language))
        })
      )
    }
    return parts.join(' · ')
  }

  const status = view?.status
  const rtssAvailable = Boolean(status?.supported && status.rtssInstalled)
  const hasSaved = Boolean(view?.entry[editingContext])

  return (
    <div
      className="space-y-4 rounded-2xl border border-white/10 bg-black/20 p-4"
      data-performance-profile-editor
    >
      <div className="space-y-1">
        <h3 className="text-base font-semibold text-white/90">{t('performanceProfiles.title')}</h3>
        <p className="text-sm text-muted">{t('performanceProfiles.editorHint')}</p>
      </div>

      {status && (
        <div className="space-y-1 rounded-xl border border-white/[0.07] bg-black/25 px-3.5 py-2.5 text-sm">
          <p className="font-medium text-white/90" data-performance-detected-context={status.detection.context}>
            {t('performanceProfiles.detectedContext', {
              context: t(CONTEXT_LABEL_KEYS[status.detection.context])
            })}
          </p>
          {status.detection.egpuDetected && status.detection.externalGpuName && (
            <p className="text-xs text-emerald-200">
              {t('performanceProfiles.egpuDetected', { gpu: status.detection.externalGpuName })}
            </p>
          )}
          {status.detection.adapters.length > 0 && (
            <p className="break-words text-xs text-muted">
              {t('performanceProfiles.adapters', { names: status.detection.adapters.join(', ') })}
            </p>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-2" role="group" aria-label={t('performanceProfiles.title')}>
        {PERFORMANCE_CONTEXTS.map((ctx) => {
          const isDetected = status?.detection.context === ctx
          return (
            <FocusableButton
              key={ctx}
              type="button"
              data-performance-context={ctx}
              variant={editingContext === ctx ? 'solid' : 'ghost'}
              aria-pressed={editingContext === ctx}
              disabled={busy}
              onClick={() => selectContext(ctx)}
            >
              {t(CONTEXT_LABEL_KEYS[ctx])}
              {isDetected ? ' •' : ''}
            </FocusableButton>
          )
        })}
        <FocusableButton
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={() => void load(true, false)}
        >
          {t('performanceProfiles.refresh')}
        </FocusableButton>
      </div>

      <p className="text-sm" role="status">
        {t('performanceProfiles.saved', {
          context: t(CONTEXT_LABEL_KEYS[editingContext]),
          summary: formatSummary(view?.entry[editingContext])
        })}
      </p>

      {busy && <p role="status" className="text-xs text-muted">{t('performanceProfiles.loading')}</p>}
      {loadFailed && <p role="alert" className="text-sm text-red-300">{t('performanceProfiles.loadError')}</p>}

      {status?.supported && (
        <>
          <div className="space-y-2">
            <p className="text-sm font-semibold text-white/85">{t('performanceProfiles.powerTitle')}</p>
            <div className="flex flex-wrap gap-2" role="group" aria-label={t('performanceProfiles.powerTitle')}>
              {POWER_MODE_PRESETS.map((preset) => (
                <FocusableButton
                  key={preset}
                  type="button"
                  data-performance-power={preset}
                  variant={currentSaved.powerMode === preset ? 'solid' : 'ghost'}
                  aria-pressed={currentSaved.powerMode === preset}
                  disabled={busy}
                  onClick={() => choosePowerMode(preset)}
                >
                  {t(POWER_LABEL_KEYS[preset])}
                </FocusableButton>
              ))}
            </div>
            {status.powerConflict.detected ? (
              <p className="text-xs leading-relaxed text-amber-200" data-power-conflict="true">
                {t('performanceProfiles.powerConflict', {
                  managers: status.powerConflict.managers.join(', '),
                  scheme: status.powerConflict.activeSchemeName ?? status.powerConflict.activeSchemeGuid ?? '—'
                })}
              </p>
            ) : !status.powerOverlaySupported ? (
              <p className="text-xs leading-relaxed text-amber-200">
                {t('performanceProfiles.powerUnavailable')}
              </p>
            ) : null}
          </div>

          <div className="space-y-2">
            <p className="text-sm font-semibold text-white/85">{t('performanceProfiles.fpsTitle')}</p>
            {rtssAvailable ? (
              <p className="text-xs text-muted">
                {view?.exeName
                  ? t('performanceProfiles.rtssTargetExe', { exe: view.exeName })
                  : t('performanceProfiles.rtssNoExe')}
              </p>
            ) : (
              <p className="text-xs leading-relaxed text-amber-200" data-rtss-unavailable="true">
                {t('performanceProfiles.rtssMissing')}
              </p>
            )}
            <div className="flex flex-wrap gap-2" role="group" aria-label={t('performanceProfiles.fpsTitle')}>
              <FocusableButton
                type="button"
                data-performance-fps="off"
                variant={currentSaved.fpsLimit === null ? 'solid' : 'ghost'}
                aria-pressed={currentSaved.fpsLimit === null}
                disabled={busy || !rtssAvailable}
                onClick={() => chooseFpsLimit(null)}
              >
                {t('performanceProfiles.fpsOff')}
              </FocusableButton>
              {FPS_LIMIT_PRESETS.map((fps) => (
                <FocusableButton
                  key={fps}
                  type="button"
                  data-performance-fps={fps}
                  variant={currentSaved.fpsLimit === fps ? 'solid' : 'ghost'}
                  aria-pressed={currentSaved.fpsLimit === fps}
                  disabled={busy || !rtssAvailable}
                  onClick={() => chooseFpsLimit(fps)}
                >
                  {t('performanceProfiles.fpsValue', {
                    fps: fps.toLocaleString(languageLocale(language))
                  })}
                </FocusableButton>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <label className="text-xs text-muted" htmlFor={`perf-custom-fps-${gameId}`}>
                {t('performanceProfiles.fpsCustomLabel')}
              </label>
              <input
                id={`perf-custom-fps-${gameId}`}
                data-focusable
                type="number"
                inputMode="numeric"
                min={FPS_LIMIT_MIN}
                max={FPS_LIMIT_MAX}
                step={1}
                disabled={busy || !rtssAvailable}
                value={customFps}
                onChange={(event) => {
                  setCustomFps(event.target.value)
                  setCustomInvalid(false)
                }}
                placeholder="20–240"
                className="w-28 rounded-xl border border-white/10 bg-black/25 px-3 py-2 text-sm text-white outline-none transition-colors placeholder:text-white/25 focus:border-accent/65 disabled:opacity-40"
              />
              <FocusableButton
                type="button"
                variant="ghost"
                disabled={busy || !rtssAvailable || !customFps.trim()}
                onClick={applyCustomFps}
              >
                {t('performanceProfiles.fpsCustomApply')}
              </FocusableButton>
            </div>
            {customInvalid && (
              <p role="alert" className="text-xs text-red-300">
                {t('performanceProfiles.fpsCustomInvalid')}
              </p>
            )}
          </div>

          <FocusableButton
            type="button"
            variant="ghost"
            disabled={busy || !hasSaved}
            onClick={() => void persist(null)}
          >
            {t('performanceProfiles.clear')}
          </FocusableButton>
        </>
      )}
    </div>
  )
}
