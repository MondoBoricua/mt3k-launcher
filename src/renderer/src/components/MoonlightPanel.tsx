import { CircleAlert, MonitorSmartphone, RefreshCw } from 'lucide-react'
import { useT } from '@renderer/i18n/useT'
import { useMoonlightStore } from '@renderer/state/moonlightStore'

interface Props {
  appCount: number
}

export function MoonlightPanel({ appCount }: Props): JSX.Element {
  const t = useT()
  const status = useMoonlightStore((state) => state.status)
  const refreshing = useMoonlightStore((state) => state.isRefreshing)
  const refresh = useMoonlightStore((state) => state.refresh)

  const hosts = status?.hosts ?? []
  const errorHosts = hosts.filter((host) => host.state === 'error')

  return (
    <section
      aria-busy={refreshing}
      data-moonlight-panel
      className="min-w-0 shrink-0 rounded-xl border border-sky-400/20 bg-surface/65 px-3 py-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <MonitorSmartphone aria-hidden="true" size={20} className="shrink-0 text-sky-300" />
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-sm font-bold leading-snug text-white">
              {t('library.moonlight.title')}
            </h1>
            <p className="text-xs leading-snug text-muted">
              {t('library.moonlight.summary', {
                apps: appCount,
                hosts: hosts.length
              })}
            </p>
          </div>
        </div>

        <button
          data-focusable
          data-moonlight-refresh
          type="button"
          disabled={refreshing || !status?.installed}
          data-disabled={refreshing || !status?.installed ? 'true' : undefined}
          onClick={() => void refresh()}
          aria-label={t('library.moonlight.refresh')}
          title={t('library.moonlight.refresh')}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/15 bg-white/5 text-white/75 transition-colors hover:bg-white/10 disabled:cursor-wait disabled:opacity-50"
        >
          <RefreshCw
            aria-hidden="true"
            size={18}
            className={refreshing ? 'animate-spin' : undefined}
          />
        </button>
      </div>

      {status && !status.installed && (
        <p
          role="status"
          className="mt-2 flex items-start gap-2 text-xs leading-relaxed text-amber-100/80"
        >
          <CircleAlert aria-hidden="true" size={14} className="mt-0.5 shrink-0" />
          {t('moonlight.notInstalledBody')}
        </p>
      )}

      {errorHosts.length > 0 && (
        <div className="mt-2 space-y-1" role="status">
          {errorHosts.map((host) => (
            <p
              key={host.host}
              className="flex items-start gap-2 text-xs leading-relaxed text-amber-100/85"
            >
              <CircleAlert aria-hidden="true" size={14} className="mt-0.5 shrink-0" />
              {host.issue === 'not-paired'
                ? t('moonlight.hostIssue.notPaired', { host: host.host })
                : host.issue === 'unreachable'
                  ? t('moonlight.hostIssue.unreachable', { host: host.host })
                  : t('moonlight.hostIssue.cliError', { host: host.host })}
            </p>
          ))}
        </div>
      )}
    </section>
  )
}
