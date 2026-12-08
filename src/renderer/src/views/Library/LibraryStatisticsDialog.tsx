import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BarChart3, X } from 'lucide-react'
import { useBackHandler } from '@renderer/hooks/useBackHandler'
import { useFocusScope } from '@renderer/hooks/useFocusScope'
import { useT, type TFunction } from '@renderer/i18n/useT'
import { formatPlaytime } from '@renderer/lib/playtime'
import { usePreferencesStore } from '@renderer/state/preferencesStore'
import { languageLocale } from '@shared/language'
import type { LibraryStatistics, StatisticsTopGame } from '@shared/libraryStatistics'

interface LibraryStatisticsDialogProps {
  returnFocus: HTMLElement | null
  onClose: () => void
}

const STORE_NAMES: Record<string, string> = {
  steam: 'Steam',
  epic: 'Epic Games',
  gog: 'GOG',
  xbox: 'Xbox',
  playstation: 'PlayStation',
  ea: 'EA',
  ubisoft: 'Ubisoft',
  amazon: 'Amazon Games',
  moonlight: 'Moonlight'
}

function duration(seconds: number, t: TFunction): string {
  return formatPlaytime({ playtimeSeconds: seconds }, t) ?? '—'
}

function StatTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-white/[0.08] bg-white/[0.04] px-4 py-3">
      <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-white/45">{label}</p>
      <p className="mt-1 truncate text-xl font-black text-white">{value}</p>
    </div>
  )
}

function RankedGames({ title, games, empty, t }: { title: string; games: StatisticsTopGame[]; empty: string; t: TFunction }) {
  const longest = games[0]?.seconds ?? 0
  return (
    <section className="min-w-0">
      <h3 className="text-sm font-black text-white">{title}</h3>
      {games.length === 0 ? (
        <p className="mt-2 text-xs text-white/45">{empty}</p>
      ) : (
        <ol className="mt-2 space-y-2">
          {games.map((game) => (
            <li key={game.id} data-statistics-game={game.name}>
              <div className="flex items-baseline justify-between gap-3 text-xs">
                <span className="truncate font-bold text-white/85">{game.name}</span>
                <span className="shrink-0 tabular-nums text-white/55">{duration(game.seconds, t)}</span>
              </div>
              <div aria-hidden="true" className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/[0.07]">
                <div
                  className="h-full origin-left rounded-full bg-accent"
                  style={{ transform: `scaleX(${longest > 0 ? Math.max(0.02, game.seconds / longest) : 0})` }}
                />
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

export function LibraryStatisticsDialog({ returnFocus, onClose }: LibraryStatisticsDialogProps) {
  const t = useT()
  const language = usePreferencesStore((s) => s.language)
  const scopeRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const [statistics, setStatistics] = useState<LibraryStatistics | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let active = true
    window.api.library
      .statistics()
      .then((result) => {
        if (active) setStatistics(result)
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
    }
  }, [])

  useBackHandler(onClose)
  useFocusScope({ scopeRef, returnFocus, resolveFocusTarget: () => closeRef.current })

  const dayFormat = useMemo(
    () => new Intl.DateTimeFormat(languageLocale(language), { day: 'numeric', month: 'short' }),
    [language]
  )
  const numberFormat = useMemo(() => new Intl.NumberFormat(languageLocale(language)), [language])
  const busiestDay = Math.max(0, ...(statistics?.recentDays.map((day) => day.seconds) ?? []))
  const storeName = (provider: string): string =>
    STORE_NAMES[provider] ??
    (provider === 'retro' ? t('library.statistics.storeRetro') : t('library.statistics.storeLocal'))

  return createPortal(
    <div
      ref={scopeRef}
      data-focus-scope="active"
      data-library-statistics="true"
      role="dialog"
      aria-modal="true"
      aria-labelledby="library-statistics-title"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      className="fixed inset-0 z-[110] flex items-center justify-center overflow-hidden bg-[#030507]/90 p-[clamp(0.6rem,2vw,1.5rem)] backdrop-blur-2xl"
    >
      <section className="relative flex max-h-full min-h-0 w-full max-w-5xl flex-col overflow-hidden rounded-[clamp(1.1rem,2.2vw,2rem)] border border-white/10 bg-surface/95 shadow-[0_42px_150px_rgba(0,0,0,0.88)]">
        <header className="flex shrink-0 items-center gap-3 border-b border-white/[0.07] px-[clamp(1rem,2.4vw,1.75rem)] py-3.5">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-accent/30 bg-accent/10 text-accent">
            <BarChart3 size={21} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 id="library-statistics-title" className="truncate text-lg font-black text-white sm:text-xl">
              {t('library.statistics.title')}
            </h2>
            <p className="mt-0.5 truncate text-xs text-white/40">{t('library.statistics.subtitle')}</p>
          </div>
          <button
            ref={closeRef}
            data-focusable
            type="button"
            onClick={onClose}
            aria-label={t('library.statistics.close')}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/[0.05] text-white/55 transition-colors hover:bg-white/12 hover:text-white data-[focused=true]:border-accent/60 data-[focused=true]:text-accent"
          >
            <X size={18} />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-[clamp(1rem,2.4vw,1.75rem)] py-4">
          {failed && <p role="alert" className="text-sm text-white/70">{t('library.statistics.error')}</p>}
          {!failed && !statistics && <p role="status" className="text-sm text-white/55">{t('library.statistics.loading')}</p>}
          {statistics && (
            <>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <StatTile label={t('library.statistics.games')} value={numberFormat.format(statistics.gameCount)} />
                <StatTile label={t('library.statistics.installed')} value={numberFormat.format(statistics.installedCount)} />
                <StatTile label={t('library.statistics.played')} value={numberFormat.format(statistics.playedCount)} />
                <StatTile label={t('library.statistics.totalTime')} value={duration(statistics.totalSeconds, t)} />
              </div>

              <section>
                <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                  <h3 className="text-sm font-black text-white">{t('library.statistics.recentTitle')}</h3>
                  <p data-statistics-recent className="text-xs tabular-nums text-white/55">
                    {t('library.statistics.recentSummary', {
                      time: duration(statistics.recentSeconds, t),
                      count: statistics.recentSessionCount
                    })}
                  </p>
                </div>
                <div
                  role="img"
                  aria-label={t('library.statistics.recentChart')}
                  className="mt-3 flex h-24 items-end gap-[3px] rounded-2xl border border-white/[0.07] bg-black/20 px-3 pb-2 pt-3"
                >
                  {statistics.recentDays.map((day) => (
                    <div
                      key={day.dayStart}
                      data-statistics-day={day.seconds}
                      title={`${dayFormat.format(day.dayStart)} · ${duration(day.seconds, t)}`}
                      className="flex h-full min-w-0 flex-1 items-end"
                    >
                      <div
                        className={`w-full origin-bottom rounded-sm ${day.seconds > 0 ? 'bg-accent' : 'bg-white/10'}`}
                        style={{
                          height: '100%',
                          transform: `scaleY(${day.seconds > 0 && busiestDay > 0 ? Math.max(0.06, day.seconds / busiestDay) : 0.03})`
                        }}
                      />
                    </div>
                  ))}
                </div>
                <div className="mt-1 flex justify-between text-[10px] text-white/40">
                  <span>{dayFormat.format(statistics.recentDays[0].dayStart)}</span>
                  <span>{t('library.statistics.today')}</span>
                </div>
                <p className="mt-1 text-[10px] text-white/35">{t('library.statistics.recentNote')}</p>
              </section>

              <div className="grid gap-5 md:grid-cols-2">
                <RankedGames
                  title={t('library.statistics.topRecent')}
                  games={statistics.recentTopGames}
                  empty={t('library.statistics.noRecent')}
                  t={t}
                />
                <RankedGames
                  title={t('library.statistics.topAllTime')}
                  games={statistics.topGames}
                  empty={t('library.statistics.noPlaytime')}
                  t={t}
                />
              </div>

              <section>
                <h3 className="text-sm font-black text-white">{t('library.statistics.byStore')}</h3>
                <ul className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {statistics.providers.map((entry) => (
                    <li
                      key={entry.provider}
                      data-statistics-store={entry.provider}
                      className="flex items-baseline justify-between gap-3 rounded-xl border border-white/[0.07] bg-white/[0.03] px-3 py-2 text-xs"
                    >
                      <span className="truncate font-bold text-white/85">{storeName(entry.provider)}</span>
                      <span className="shrink-0 tabular-nums text-white/55">
                        {t('library.statistics.storeSummary', {
                          count: entry.gameCount,
                          time: duration(entry.seconds, t)
                        })}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            </>
          )}
        </div>
      </section>
    </div>,
    document.body
  )
}
