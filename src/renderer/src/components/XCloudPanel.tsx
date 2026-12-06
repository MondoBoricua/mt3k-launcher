import { CircleAlert, Cloud, RefreshCw } from 'lucide-react'
import { useT } from '@renderer/i18n/useT'
import { useXCloudStore } from '@renderer/state/xCloudStore'

export type XCloudViewScope = 'my-games' | 'catalog'

interface Props {
  scope: XCloudViewScope
  onScopeChange: (scope: XCloudViewScope) => void
  myGamesCount: number
  catalogCount: number
}

export function XCloudPanel({
  scope,
  onScopeChange,
  myGamesCount,
  catalogCount
}: Props): JSX.Element {
  const t = useT()
  const snapshot = useXCloudStore((state) => state.snapshot)
  const refreshing = useXCloudStore((state) => state.isRefreshing)
  const refreshCatalog = useXCloudStore((state) => state.refresh)

  const catalogUnavailable = snapshot.state === 'error'
  const catalogStale = snapshot.state === 'stale'

  return (
    <section
      aria-busy={refreshing || snapshot.state === 'loading'}
      data-xcloud-panel
      className="min-w-0 shrink-0 rounded-xl border border-[#52c75a]/25 bg-[#07150a]/75 px-3 py-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <Cloud aria-hidden="true" size={20} className="shrink-0 text-[#7ce885]" />
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-sm font-bold leading-snug text-white">
              {t('library.xcloud.title')}
            </h1>
            <p className="text-xs leading-snug text-muted">
              {t('library.xcloud.catalog.summary', {
                matches: myGamesCount,
                total: catalogCount
              })}
            </p>
          </div>
        </div>

        <div className="flex max-w-full flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label={t('library.xcloud.scope.label')}
            className="flex max-w-full flex-wrap items-center gap-1 rounded-full border border-white/15 bg-black/25 p-1"
          >
            {(['my-games', 'catalog'] as const).map((option) => (
              <button
                key={option}
                data-focusable
                data-view-entry={option === 'my-games' ? 'true' : undefined}
                data-xcloud-scope={option}
                type="button"
                aria-pressed={scope === option}
                onClick={() => onScopeChange(option)}
                className={`flex min-h-9 items-center justify-center rounded-full px-3 py-1.5 text-xs font-bold leading-snug transition-colors ${
                  scope === option
                    ? 'bg-[#107c10]/45 text-white'
                    : 'text-muted hover:bg-white/5 hover:text-white'
                }`}
              >
                {option === 'my-games'
                  ? `${t('library.xcloud.scope.myGames')} (${myGamesCount})`
                  : `${t('library.xcloud.scope.allCatalog')} (${catalogCount})`}
              </button>
            ))}
          </div>

          <button
            data-focusable
            data-xcloud-refresh
            type="button"
            disabled={refreshing}
            data-disabled={refreshing ? 'true' : undefined}
            onClick={() => void refreshCatalog()}
            aria-label={t('library.xcloud.catalog.refresh')}
            title={t('library.xcloud.catalog.refresh')}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/15 bg-white/5 text-white/75 transition-colors hover:bg-white/10 disabled:cursor-wait disabled:opacity-50"
          >
            <RefreshCw
              aria-hidden="true"
              size={18}
              className={refreshing ? 'animate-spin' : undefined}
            />
          </button>
        </div>
      </div>

      {(catalogUnavailable || catalogStale) && (
        <p
          role="status"
          className="mt-2 flex items-start gap-2 text-xs leading-relaxed text-amber-100/80"
        >
          <CircleAlert aria-hidden="true" size={14} className="mt-0.5 shrink-0" />
          {t(
            catalogUnavailable
              ? 'library.xcloud.catalog.unavailable'
              : 'library.xcloud.catalog.stale'
          )}
        </p>
      )}
    </section>
  )
}
