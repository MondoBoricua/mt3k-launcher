import { useEffect, useState } from 'react'
import {
  CheckCircle2,
  CircleAlert,
  ExternalLink,
  Loader2,
  MonitorSmartphone,
  Plus,
  RefreshCw,
  Trash2
} from 'lucide-react'
import type { OrbitSettings } from '@shared/ipc'
import { normalizeMoonlightHost } from '@shared/moonlight'
import { useT } from '@renderer/i18n/useT'
import { notify } from '@renderer/state/notificationStore'
import { usePreferencesStore } from '@renderer/state/preferencesStore'
import { useMoonlightStore } from '@renderer/state/moonlightStore'
import { FocusableButton } from '@renderer/components/FocusableButton'
import { SettingsSection } from './SettingsSection'
import { SettingsToggle } from './SettingsToggle'

/** Windows-only: renders nothing until the main process confirms support. */
export function MoonlightSection({
  settings,
  onSettings
}: {
  settings: OrbitSettings | null
  onSettings: (next: OrbitSettings) => void
}): JSX.Element | null {
  const t = useT()
  const status = useMoonlightStore((state) => state.status)
  const refreshing = useMoonlightStore((state) => state.isRefreshing)
  const refreshStatus = useMoonlightStore((state) => state.refresh)
  const addHost = useMoonlightStore((state) => state.addHost)
  const removeHost = useMoonlightStore((state) => state.removeHost)
  const [busy, setBusy] = useState(false)
  const [hostDraft, setHostDraft] = useState('')
  const [hostError, setHostError] = useState<string | null>(null)
  const enabled = settings?.moonlightEnabled === true

  useEffect(() => {
    void useMoonlightStore.getState().init()
  }, [])

  if (!status?.supported) return null

  const toggle = (active: boolean): void => {
    if (busy) return
    setBusy(true)
    setHostError(null)
    void window.api.settings
      .set({ moonlightEnabled: active })
      .then((next) => {
        onSettings(next)
        usePreferencesStore.setState({
          moonlightEnabled: next.moonlightEnabled === true,
          moonlightHosts: Array.isArray(next.moonlightHosts) ? next.moonlightHosts : []
        })
        if (active) void refreshStatus()
      })
      .catch(() => {
        notify({
          tone: 'error',
          titleKey: 'moonlight.title',
          messageKey: 'moonlight.saveError',
          force: true
        })
      })
      .finally(() => setBusy(false))
  }

  const handleAddHost = async (): Promise<void> => {
    const normalized = normalizeMoonlightHost(hostDraft)
    if (!normalized) {
      setHostError(t('moonlight.invalidHost'))
      return
    }
    if (busy || refreshing) return
    setBusy(true)
    setHostError(null)
    try {
      const updated = await addHost(normalized)
      setHostDraft('')
      usePreferencesStore.setState({ moonlightHosts: updated.hosts.map((item) => item.host) })
    } catch {
      setHostError(t('moonlight.hostAddError'))
    } finally {
      setBusy(false)
    }
  }

  const handleRemoveHost = async (host: string): Promise<void> => {
    if (busy || refreshing) return
    setBusy(true)
    setHostError(null)
    try {
      const updated = await removeHost(host)
      usePreferencesStore.setState({ moonlightHosts: updated.hosts.map((item) => item.host) })
    } catch {
      notify({
        tone: 'error',
        titleKey: 'moonlight.title',
        messageKey: 'moonlight.saveError',
        force: true
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsSection
      id="moonlight"
      icon={MonitorSmartphone}
      title={t('moonlight.title')}
      description={t('moonlight.body')}
    >
      <div className="space-y-3">
        <SettingsToggle
          id="moonlightEnabled"
          active={enabled}
          defaultInactive
          disabled={!settings || busy}
          title={t('moonlight.enable')}
          description={t('moonlight.body')}
          t={t}
          onChange={toggle}
        />

        {enabled && (
          <div className="space-y-3" data-moonlight-options>
            {!status.installed ? (
              <div
                className="space-y-3 rounded-2xl border border-amber-200/20 bg-amber-200/[0.06] p-4 text-sm"
                role="status"
                aria-live="polite"
                data-moonlight-missing
              >
                <p className="flex items-start gap-2 font-semibold text-amber-100">
                  <CircleAlert size={16} className="mt-0.5 shrink-0" />
                  {t('moonlight.notInstalledTitle')}
                </p>
                <p className="text-xs leading-relaxed text-amber-50/80">
                  {t('moonlight.notInstalledBody')}
                </p>
                <div className="flex flex-wrap gap-2">
                  <FocusableButton
                    variant="solid"
                    onClick={() => void window.api.moonlight.openDownload()}
                  >
                    <span className="flex items-center gap-2">
                      <ExternalLink size={15} />
                      {t('moonlight.downloadAction')}
                    </span>
                  </FocusableButton>
                  <FocusableButton
                    variant="ghost"
                    disabled={refreshing}
                    onClick={() => void refreshStatus()}
                  >
                    <span className="flex items-center gap-2">
                      <RefreshCw size={15} className={refreshing ? 'animate-spin' : undefined} />
                      {t('moonlight.recheckAction')}
                    </span>
                  </FocusableButton>
                </div>
              </div>
            ) : (
              <>
                <div
                  className="space-y-1 rounded-2xl border border-white/[0.07] bg-black/15 p-4 text-sm"
                  role="status"
                  aria-live="polite"
                >
                  <p className="flex items-center gap-2 text-emerald-200">
                    <CheckCircle2 size={16} className="shrink-0" />
                    {t('moonlight.detected')}
                  </p>
                  <p className="text-xs leading-relaxed text-muted">{t('moonlight.pairHint')}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    data-focusable
                    data-moonlight-host-input
                    type="text"
                    value={hostDraft}
                    onChange={(event) => {
                      setHostDraft(event.target.value)
                      if (hostError) setHostError(null)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        void handleAddHost()
                      }
                    }}
                    placeholder={t('moonlight.hostPlaceholder')}
                    aria-label={t('moonlight.hostLabel')}
                    className="min-w-[14rem] flex-1 rounded-xl border border-white/15 bg-black/25 px-3.5 py-2.5 text-sm text-white outline-none placeholder:text-muted focus:border-accent"
                  />
                  <FocusableButton
                    variant="solid"
                    disabled={busy || refreshing || !hostDraft.trim()}
                    onClick={() => void handleAddHost()}
                  >
                    <span className="flex items-center gap-2">
                      {busy || refreshing ? (
                        <Loader2 size={15} className="animate-spin" />
                      ) : (
                        <Plus size={15} />
                      )}
                      {t('moonlight.addHost')}
                    </span>
                  </FocusableButton>
                  <FocusableButton
                    variant="ghost"
                    disabled={busy || refreshing || status.hosts.length === 0}
                    onClick={() => void refreshStatus()}
                  >
                    <span className="flex items-center gap-2">
                      <RefreshCw size={15} className={refreshing ? 'animate-spin' : undefined} />
                      {t('library.moonlight.refresh')}
                    </span>
                  </FocusableButton>
                </div>

                {hostError && (
                  <p role="alert" className="text-xs text-rose-200">
                    {hostError}
                  </p>
                )}

                {status.hosts.length === 0 ? (
                  <p className="text-xs text-muted">{t('moonlight.noHosts')}</p>
                ) : (
                  <div className="space-y-2">
                    {status.hosts.map((host) => (
                      <div
                        key={host.host}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3.5 py-2.5"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-bold text-white">{host.host}</p>
                          <p
                            className={`text-xs ${
                              host.state === 'error' ? 'text-amber-200' : 'text-muted'
                            }`}
                          >
                            {host.state === 'error'
                              ? host.issue === 'not-paired'
                                ? t('moonlight.hostIssue.notPaired', { host: host.host })
                                : host.issue === 'unreachable'
                                  ? t('moonlight.hostIssue.unreachable', { host: host.host })
                                  : t('moonlight.hostIssue.cliError', { host: host.host })
                              : t('moonlight.hostAppsCount', { count: host.appCount })}
                          </p>
                        </div>
                        <FocusableButton
                          variant="ghost"
                          disabled={busy || refreshing}
                          aria-label={t('moonlight.removeHost', { host: host.host })}
                          onClick={() => void handleRemoveHost(host.host)}
                        >
                          <Trash2 size={15} />
                        </FocusableButton>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </SettingsSection>
  )
}
