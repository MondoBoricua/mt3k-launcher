import { useEffect, useState } from 'react'
import { CheckCircle2, CircleAlert, Gauge, RefreshCw } from 'lucide-react'
import type { OrbitSettings } from '@shared/ipc'
import type {
  PerformanceContext,
  PerformanceSystemStatus,
  PowerModePreset
} from '@shared/launchProfilePolicy'
import type { TranslationKey } from '@renderer/i18n/translations'
import { useT } from '@renderer/i18n/useT'
import { notify } from '@renderer/state/notificationStore'
import { usePreferencesStore } from '@renderer/state/preferencesStore'
import { FocusableButton } from '@renderer/components/FocusableButton'
import { LaunchProfileDiscardControl } from '@renderer/components/LaunchProfileDiscardControl'
import { SettingsSection } from './SettingsSection'
import { SettingsToggle } from './SettingsToggle'

const CONTEXT_KEYS: Record<PerformanceContext, TranslationKey> = {
  handheld: 'performanceProfiles.context.handheld',
  dock: 'performanceProfiles.context.dock',
  egpu: 'performanceProfiles.context.egpu'
}

const POWER_STATUS_KEYS: Record<PowerModePreset | 'custom' | 'unknown', TranslationKey> = {
  unchanged: 'performanceProfiles.power.unchanged',
  efficiency: 'performanceProfiles.power.efficiency',
  balanced: 'performanceProfiles.power.balanced',
  performance: 'performanceProfiles.power.performance',
  custom: 'performanceProfiles.power.custom',
  unknown: 'performanceProfiles.power.unknown'
}

/**
 * Hardware section for per-game performance profiles (Windows-only).
 * Renders nothing until the main process confirms platform support.
 */
export function PerformanceProfilesSection({
  settings,
  onSettings
}: {
  settings: OrbitSettings | null
  onSettings: (next: OrbitSettings) => void
}): JSX.Element | null {
  const t = useT()
  const [status, setStatus] = useState<PerformanceSystemStatus | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const enabled = settings?.performanceProfilesEnabled === true

  const refresh = (force = false): void => {
    setBusy(true)
    setLoadFailed(false)
    void window.api.performanceProfiles
      .status(force)
      .then((next) => {
        setStatus(next)
        setLoadFailed(false)
      })
      .catch(() => {
        setStatus(null)
        setLoadFailed(true)
      })
      .finally(() => setBusy(false))
  }

  useEffect(() => {
    refresh(false)
  }, [])

  if (loadFailed) {
    return (
      <SettingsSection
        id="performance-profiles"
        icon={Gauge}
        title={t('performanceProfiles.title')}
        description={t('performanceProfiles.body')}
      >
        <div className="space-y-3">
          <p role="alert" className="flex items-start gap-2 text-sm text-amber-200">
            <CircleAlert size={16} className="mt-0.5 shrink-0" />
            {t('performanceProfiles.loadError')}
          </p>
          <FocusableButton type="button" variant="ghost" disabled={busy} onClick={() => refresh(true)}>
            <span className="flex items-center gap-2">
              <RefreshCw size={15} className={busy ? 'animate-spin' : ''} />
              {t('performanceProfiles.refresh')}
            </span>
          </FocusableButton>
        </div>
      </SettingsSection>
    )
  }

  if (!status?.supported) return null

  const toggle = (active: boolean): void => {
    if (busy) return
    setBusy(true)
    void window.api.settings
      .set({ performanceProfilesEnabled: active })
      .then((next) => {
        onSettings(next)
        usePreferencesStore.setState({
          performanceProfilesEnabled: next.performanceProfilesEnabled === true
        })
        if (active) refresh(true)
      })
      .catch(() =>
        notify({
          tone: 'error',
          titleKey: 'performanceProfiles.title',
          messageKey: 'performanceProfiles.saveError',
          force: true
        })
      )
      .finally(() => setBusy(false))
  }

  return (
    <SettingsSection
      id="performance-profiles"
      icon={Gauge}
      title={t('performanceProfiles.title')}
      description={t('performanceProfiles.body')}
    >
      <div className="space-y-3">
        <SettingsToggle
          id="performanceProfilesEnabled"
          active={enabled}
          defaultInactive
          disabled={!settings || busy}
          title={t('performanceProfiles.enable')}
          description={t('performanceProfiles.body')}
          t={t}
          onChange={toggle}
        />
        <p className="max-w-3xl text-xs leading-relaxed text-muted">
          {t('performanceProfiles.hint')}
        </p>
        {enabled && (
          <>
            <div
              className="space-y-2 rounded-2xl border border-white/[0.07] bg-black/15 p-4 text-sm"
              role="status"
              aria-live="polite"
            >
              <p className="font-medium text-white/90">
                {t('performanceProfiles.detectedContext', {
                  context: t(CONTEXT_KEYS[status.detection.context])
                })}
              </p>
              {status.detection.adapters.length > 0 && (
                <p className="break-words text-xs text-muted">
                  {t('performanceProfiles.adapters', {
                    names: status.detection.adapters.join(', ')
                  })}
                </p>
              )}
              {status.detection.egpuDetected && status.detection.externalGpuName && (
                <p className="text-xs text-emerald-200">
                  {t('performanceProfiles.egpuDetected', {
                    gpu: status.detection.externalGpuName
                  })}
                </p>
              )}
              {status.detection.egpuReason === 'discrete-plus-integrated' && (
                <p className="text-xs leading-relaxed text-muted">
                  {t('performanceProfiles.egpuHeuristicNote')}
                </p>
              )}
              {status.powerConflict.detected ? (
                <p className="flex items-start gap-2 text-xs leading-relaxed text-amber-200" data-power-conflict="true">
                  <CircleAlert size={15} className="mt-0.5 shrink-0" />
                  {t('performanceProfiles.powerConflict', {
                    managers: status.powerConflict.managers.join(', '),
                    scheme: status.powerConflict.activeSchemeName ?? status.powerConflict.activeSchemeGuid ?? '—'
                  })}
                </p>
              ) : status.powerOverlaySupported ? (
                <p className="flex items-start gap-2 text-xs text-emerald-200">
                  <CheckCircle2 size={15} className="mt-0.5 shrink-0" />
                  {t('performanceProfiles.powerStatus', {
                    mode: t(POWER_STATUS_KEYS[status.currentPowerOverlay])
                  })}
                </p>
              ) : (
                <p className="flex items-start gap-2 text-xs text-amber-200">
                  <CircleAlert size={15} className="mt-0.5 shrink-0" />
                  {t('performanceProfiles.powerUnavailable')}
                </p>
              )}
              {status.rtssInstalled && status.rtssPath ? (
                <p className="flex items-start gap-2 break-all text-xs text-emerald-200">
                  <CheckCircle2 size={15} className="mt-0.5 shrink-0" />
                  {t('performanceProfiles.rtssDetected', { path: status.rtssPath })}
                </p>
              ) : (
                <p className="flex items-start gap-2 text-xs text-amber-200">
                  <CircleAlert size={15} className="mt-0.5 shrink-0" />
                  {t('performanceProfiles.rtssMissing')}
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-3">
              <FocusableButton
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => refresh(true)}
              >
                <span className="flex items-center gap-2">
                  <RefreshCw size={15} className={busy ? 'animate-spin' : ''} />
                  {t('performanceProfiles.refresh')}
                </span>
              </FocusableButton>
            </div>
            <LaunchProfileDiscardControl />
          </>
        )}
      </div>
    </SettingsSection>
  )
}
