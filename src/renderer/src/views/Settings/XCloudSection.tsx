import { useState } from 'react'
import { CheckCircle2, CircleAlert, Cloud, Loader2, RefreshCw } from 'lucide-react'
import type { OrbitSettings } from '@shared/ipc'
import { useT } from '@renderer/i18n/useT'
import { notify } from '@renderer/state/notificationStore'
import { usePreferencesStore } from '@renderer/state/preferencesStore'
import { useXCloudStore } from '@renderer/state/xCloudStore'
import { FocusableButton } from '@renderer/components/FocusableButton'
import { SettingsSection } from './SettingsSection'
import { SettingsToggle } from './SettingsToggle'

export function XCloudSection({
  settings,
  onSettings
}: {
  settings: OrbitSettings | null
  onSettings: (next: OrbitSettings) => void
}): JSX.Element {
  const t = useT()
  const snapshot = useXCloudStore((state) => state.snapshot)
  const refreshing = useXCloudStore((state) => state.isRefreshing)
  const refreshCatalog = useXCloudStore((state) => state.refresh)
  const [busy, setBusy] = useState(false)
  const enabled = settings?.xCloudEnabled === true

  const toggle = (active: boolean): void => {
    if (busy) return
    setBusy(true)
    void window.api.settings
      .set({ xCloudEnabled: active })
      .then((next) => {
        onSettings(next)
        usePreferencesStore.setState({ xCloudEnabled: next.xCloudEnabled === true })
      })
      .catch(() => {
        notify({
          tone: 'error',
          titleKey: 'xcloud.settings.title',
          messageKey: 'xcloud.settings.saveError',
          force: true
        })
      })
      .finally(() => setBusy(false))
  }

  return (
    <SettingsSection
      id="xcloud"
      icon={Cloud}
      title={t('xcloud.settings.title')}
      description={t('xcloud.settings.body')}
    >
      <div className="space-y-3">
        <SettingsToggle
          id="xCloudEnabled"
          active={enabled}
          defaultInactive
          disabled={!settings || busy}
          title={t('xcloud.settings.enable')}
          description={t('xcloud.settings.body')}
          t={t}
          onChange={toggle}
        />
        <p className="max-w-3xl text-xs leading-relaxed text-muted">{t('xcloud.settings.hint')}</p>

        {enabled && (
          <div className="space-y-3" data-xcloud-options>
            <div
              className="space-y-1.5 rounded-2xl border border-white/[0.07] bg-black/15 p-4 text-sm"
              role="status"
              aria-live="polite"
            >
              {snapshot.state === 'loading' || refreshing ? (
                <p className="flex items-center gap-2 text-white/80">
                  <Loader2 size={16} className="shrink-0 animate-spin text-[#7ce885]" />
                  {t('library.xcloud.catalog.loading')}
                </p>
              ) : snapshot.state === 'error' ? (
                <p className="flex items-start gap-2 text-amber-200">
                  <CircleAlert size={16} className="mt-0.5 shrink-0" />
                  {t('library.xcloud.catalog.unavailable')}
                </p>
              ) : (
                <p className="flex items-start gap-2 text-emerald-200">
                  <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
                  {t('library.xcloud.catalog.summary', {
                    matches: snapshot.matches.length,
                    total: snapshot.catalogSize
                  })}
                </p>
              )}
              <p className="text-xs text-muted">
                {t('xcloud.settings.regionInfo', {
                  locale: snapshot.locale,
                  market: snapshot.market
                })}
              </p>
            </div>

            <div className="flex flex-wrap gap-3">
              <FocusableButton
                variant="solid"
                disabled={busy || refreshing}
                onClick={() => void refreshCatalog()}
              >
                <span className="flex items-center gap-2">
                  <RefreshCw size={16} className={refreshing ? 'animate-spin' : undefined} />
                  {t('library.xcloud.catalog.refresh')}
                </span>
              </FocusableButton>
            </div>
          </div>
        )}
      </div>
    </SettingsSection>
  )
}
