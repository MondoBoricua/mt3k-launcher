import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { Play } from 'lucide-react'
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react'
import { GameImage } from '@renderer/components/GameImage'
import { GameCardMenuHint } from '@renderer/components/GameCardMenuHint'
import { GeForceNowHistoryBadge } from '@renderer/components/GeForceNowHistoryBadge'
import { GameRunningIndicator } from '@renderer/components/GameRunningIndicator'
import { HomeBackdrop } from '@renderer/views/Home/HomeBackdrop'
import {
  homeGameActivationTarget,
  homeGameKey,
  homeGameLabel,
  isHomeGameRunning,
  type HomeGameEntry
} from '@renderer/lib/homeGameEntries'
import { formatPlaytime } from '@renderer/lib/playtime'
import {
  PULSE_COLLECTION_EVENT,
  buildPulseCollections,
  pulseCollectionGames
} from '@renderer/lib/pulseHome'
import { focusElement } from '@renderer/lib/spatialNavigation'
import { useRunningGameId, useRunningGameSource } from '@renderer/state/runningGameContext'
import { type TFunction } from '@renderer/i18n/useT'
import type { HomeWallpaperAsset, LibraryGame } from '@shared/ipc'

type PulseFocusZone = 'rail' | 'hero' | 'row'

interface PulseHomeProps {
  containerRef: RefObject<HTMLDivElement>
  homeGames: HomeGameEntry[]
  libraryGameCount: number
  customWallpaper?: HomeWallpaperAsset
  onLaunchGame: (game: LibraryGame) => void
  t: TFunction
}

/**
 * Pulse: an MT3K-original Home layout. A narrow collection rail sits on the
 * left (LB/RB switches collections), the selected game owns the stage with its
 * artwork, logo, playtime and a single Play action, and a cover row along the
 * bottom keeps every poster at its own 2:3 proportion — covers are never
 * cropped into squares, and games without artwork get a named card instead.
 */
export function PulseHome({
  containerRef,
  homeGames,
  libraryGameCount,
  customWallpaper,
  onLaunchGame,
  t
}: PulseHomeProps): JSX.Element {
  const reduceMotion = Boolean(useReducedMotion())
  const runningGameId = useRunningGameId()
  const runningSource = useRunningGameSource()
  const rowRef = useRef<HTMLDivElement>(null)
  const focusZoneRef = useRef<PulseFocusZone>('row')
  const collections = useMemo(() => buildPulseCollections(homeGames), [homeGames])
  const [collectionIndex, setCollectionIndex] = useState(0)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)

  const safeCollectionIndex = Math.min(collectionIndex, Math.max(collections.length - 1, 0))
  const collection = collections[safeCollectionIndex]
  const rowGames = useMemo(
    () => (collection ? pulseCollectionGames(collection) : []),
    [collection]
  )
  const selectedGame = useMemo(
    () =>
      rowGames.find((game) => homeGameKey(game) === selectedKey) ?? rowGames[0] ?? null,
    [rowGames, selectedKey]
  )
  const selectedPlaytime = selectedGame ? formatPlaytime(selectedGame, t) : null
  const selectedPublisher =
    selectedGame?.metadata.publishers?.find(Boolean) ??
    selectedGame?.metadata.developers?.find(Boolean)
  const selectedGenre = selectedGame?.metadata.genres?.find(Boolean)
  const selectedRunning = selectedGame
    ? isHomeGameRunning(selectedGame, runningGameId, runningSource)
    : false

  const trackZone = useCallback((zone: PulseFocusZone): void => {
    focusZoneRef.current = zone
  }, [])

  const selectCollection = useCallback(
    (index: number): void => {
      if (collections.length <= 1) return
      const next = ((index % collections.length) + collections.length) % collections.length
      if (next === safeCollectionIndex) return
      setCollectionIndex(next)
      setSelectedKey(null)
      if (focusZoneRef.current === 'row') {
        // The new row mounts after this handler; hand focus to its first cover
        // once React has committed, so controller input continues inside the row.
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            const firstCover = rowRef.current?.querySelector<HTMLElement>(
              '[data-pulse-cover="true"]'
            )
            if (firstCover) focusElement(firstCover)
          })
        })
      }
    },
    [collections.length, safeCollectionIndex]
  )

  useEffect(() => {
    const handler = (event: Event): void => {
      const step = (event as CustomEvent<{ step: 1 | -1 }>).detail?.step
      if (step === 1 || step === -1) selectCollection(safeCollectionIndex + step)
    }
    window.addEventListener(PULSE_COLLECTION_EVENT, handler)
    return () => window.removeEventListener(PULSE_COLLECTION_EVENT, handler)
  }, [safeCollectionIndex, selectCollection])

  const heroMotion = reduceMotion
    ? { initial: false, transition: { duration: 0 } }
    : {
        initial: { opacity: 0, y: 12 },
        animate: { opacity: 1, y: 0 },
        exit: { opacity: 0, y: -8 },
        transition: { duration: 0.2, ease: [0.22, 1, 0.36, 1] as const }
      }

  if (homeGames.length === 0) {
    return (
      <div
        data-pulse-home="true"
        data-home-layout="pulse"
        className="pulse-home home-layout relative flex h-full flex-col overflow-hidden"
      >
        <div className="pulse-backdrop-veil absolute inset-0" />
        <p ref={containerRef} className="m-auto text-sm text-muted">
          {libraryGameCount > 0 ? t('home.noInstalledGames') : t('home.libraryLoading')}
        </p>
      </div>
    )
  }

  return (
    <div
      data-pulse-home="true"
      data-home-layout="pulse"
      data-pulse-collection={collection?.id ?? 'all'}
      className="pulse-home home-layout relative flex h-full flex-col overflow-hidden"
    >
      <div className="absolute inset-0 overflow-hidden">
        <div className="pulse-backdrop-art home-backdrop-art absolute inset-0">
          <HomeBackdrop game={selectedGame} customWallpaper={customWallpaper} />
        </div>
        <div className="pulse-backdrop-veil absolute inset-0" />
      </div>

      <div
        ref={containerRef}
        className="pulse-body relative z-10 flex h-full min-h-0 gap-[clamp(1rem,2vw,2.5rem)] pb-[clamp(1.25rem,3vh,2.25rem)] pe-[clamp(1.25rem,3vw,3.5rem)] ps-[clamp(1rem,2vw,2rem)] pt-[clamp(5rem,11vh,7.75rem)]"
      >
        <nav
          aria-label={t('home.pulse.railLabel')}
          data-pulse-rail="true"
          className="pulse-rail scrollbar-none flex w-[var(--pulse-rail-width)] shrink-0 flex-col gap-1 overflow-y-auto rounded-xl2 border border-white/[0.06] bg-[#171930]/72 p-2"
        >
          {collections.map((entry, index) => {
            const active = index === safeCollectionIndex
            return (
              <button
                key={entry.id}
                data-focusable
                data-pulse-rail-item="true"
                data-pulse-rail-index={index}
                data-pulse-rail-active={active ? 'true' : 'false'}
                aria-pressed={active}
                aria-label={`${t(entry.labelKey)} · ${entry.games.length}`}
                onFocus={() => trackZone('rail')}
                onClick={() => selectCollection(index)}
                className="pulse-rail-item group relative flex items-center gap-2 rounded-lg px-2.5 py-2 text-left outline-none"
              >
                <span
                  aria-hidden="true"
                  className="pulse-rail-bar h-4 w-[3px] shrink-0 rounded-full"
                />
                <span className="min-w-0 flex-1 truncate text-[0.78rem] font-bold uppercase tracking-[0.09em]">
                  {t(entry.labelKey)}
                </span>
                <span className="shrink-0 text-[0.62rem] font-semibold text-white/35">
                  {entry.games.length}
                </span>
              </button>
            )
          })}
          <p className="pulse-rail-hint mt-auto px-2.5 pb-1 pt-2 text-[0.6rem] font-semibold uppercase tracking-[0.12em] text-white/26">
            {t('home.pulse.collectionHint')}
          </p>
        </nav>

        <div className="flex min-w-0 flex-1 flex-col">
          <div
            className="pulse-hero relative flex min-h-0 flex-1 flex-col justify-end pb-[clamp(1rem,2.5vh,2rem)]"
            onFocus={() => trackZone('hero')}
          >
            {selectedGame ? (
              <AnimatePresence initial={false} mode="wait">
                <motion.div
                  key={`${collection?.id ?? 'all'}:${homeGameKey(selectedGame)}`}
                  {...heroMotion}
                  className="pulse-hero-info flex max-w-[min(38rem,64%)] flex-col items-start gap-[clamp(0.4rem,1vh,0.8rem)]"
                >
                  <GameImage
                    gameId={selectedGame.id}
                    name={selectedGame.name}
                    orientation="logo"
                    className="pulse-hero-logo h-[clamp(2.6rem,6vh,4rem)] w-[clamp(11rem,26vw,24rem)]"
                  />
                  <p className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[clamp(0.6rem,0.75vw,0.75rem)] font-bold uppercase tracking-[0.12em] text-white/50">
                    {selectedPublisher && (
                      <span className="max-w-[16rem] truncate">{selectedPublisher}</span>
                    )}
                    <span className="text-white/28">{selectedGame.provider}</span>
                    {selectedGenre && (
                      <span className="truncate text-white/34">{selectedGenre}</span>
                    )}
                    {selectedPlaytime && (
                      <span className="pulse-hero-playtime text-white/56">
                        {t('details.yourPlaytime')}: {selectedPlaytime}
                      </span>
                    )}
                  </p>
                  <div className="mt-[clamp(0.3rem,0.8vh,0.7rem)] flex items-center gap-3">
                    <button
                      data-focusable
                      data-pulse-play="true"
                      data-game-id={selectedGame.id}
                      aria-label={
                        selectedRunning
                          ? `${homeGameLabel(selectedGame)}. ${t('launch.running')}`
                          : `${t('details.play')} · ${homeGameLabel(selectedGame)}`
                      }
                      onClick={() => onLaunchGame(selectedGame)}
                      className="pulse-play-button flex items-center gap-2 rounded-full bg-accent px-[clamp(1.4rem,2.2vw,2.4rem)] py-[clamp(0.65rem,1.4vh,1rem)] text-[clamp(0.82rem,1vw,1rem)] font-bold uppercase tracking-[0.1em] text-black outline-none"
                    >
                      <Play size={17} strokeWidth={2.6} aria-hidden="true" />
                      {t('details.play')}
                    </button>
                    <GameRunningIndicator active={selectedRunning} className="relative" />
                  </div>
                </motion.div>
              </AnimatePresence>
            ) : null}
          </div>

          <div
            ref={rowRef}
            data-pulse-row="true"
            aria-label={t('home.pulse.rowLabel')}
            className="pulse-row scrollbar-none flex shrink-0 items-end gap-[clamp(0.55rem,0.9vw,1rem)] overflow-x-auto overflow-y-hidden pb-[var(--pulse-focus-pad)] pt-[var(--pulse-focus-pad)]"
          >
            {rowGames.map((game, index) => {
              const selected = selectedGame
                ? homeGameKey(game) === homeGameKey(selectedGame)
                : false
              return (
                <PulseCover
                  key={homeGameKey(game)}
                  game={game}
                  index={index}
                  selected={selected}
                  running={isHomeGameRunning(game, runningGameId, runningSource)}
                  reduceMotion={reduceMotion}
                  onFocusCard={() => {
                    trackZone('row')
                    setSelectedKey(homeGameKey(game))
                  }}
                  onLaunch={() => onLaunchGame(game)}
                  t={t}
                />
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}

type PulseArtworkState = 'unknown' | 'ready' | 'missing'

/**
 * Pulse keeps covers at their poster proportion and promises a named card when
 * artwork is absent, so it needs the resolution result itself. The shared
 * artwork cache answers without a second IPC round trip per card.
 */
function usePulseArtworkState(gameId: string): PulseArtworkState {
  const [state, setState] = useState<PulseArtworkState>('unknown')
  useEffect(() => {
    let active = true
    setState('unknown')
    void window.api.image
      .resolve(gameId, 'vertical')
      .then((image) => {
        if (active) setState(image ? 'ready' : 'missing')
      })
      .catch(() => {
        if (active) setState('missing')
      })
    return () => {
      active = false
    }
  }, [gameId])
  return state
}

const PulseCover = memo(function PulseCover({
  game,
  index,
  selected,
  running,
  reduceMotion,
  onFocusCard,
  onLaunch,
  t
}: {
  game: HomeGameEntry
  index: number
  selected: boolean
  running: boolean
  reduceMotion: boolean
  onFocusCard: () => void
  onLaunch: () => void
  t: TFunction
}): JSX.Element {
  const artwork = usePulseArtworkState(game.id)
  const label = running ? `${homeGameLabel(game)}. ${t('launch.running')}` : homeGameLabel(game)
  return (
    <motion.button
      data-focusable
      data-game-card="true"
      data-game-id={game.id}
      data-game-activation-target={homeGameActivationTarget(game)}
      data-home-entry-id={homeGameKey(game)}
      data-pulse-cover="true"
      data-pulse-cover-index={index}
      data-pulse-selected={selected ? 'true' : 'false'}
      aria-label={label}
      onFocus={onFocusCard}
      onClick={onLaunch}
      whileHover={reduceMotion ? undefined : { y: -3 }}
      whileFocus={reduceMotion ? undefined : { y: -3 }}
      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
      className="pulse-cover group relative aspect-[2/3] w-[calc(var(--pulse-cover-height)*2/3)] shrink-0 overflow-hidden rounded-xl2 border bg-surface-2 text-left shadow-card outline-none"
    >
      <GameRunningIndicator active={running} className="right-2 top-2" />
      <GeForceNowHistoryBadge game={game} />
      {artwork === 'ready' ? (
        <GameImage
          gameId={game.id}
          name={game.name}
          orientation="vertical"
          className="absolute inset-0 h-full w-full object-cover object-top"
        />
      ) : (
        <span className="pulse-cover-name flex h-full w-full flex-col items-center justify-center gap-2 p-[8%] text-center">
          <span aria-hidden="true" className="pulse-cover-accent block h-1 w-8 rounded-full" />
          <span className="line-clamp-4 text-[0.72rem] font-bold leading-snug text-white/80">
            {game.name}
          </span>
          <span className="text-[0.55rem] font-semibold uppercase tracking-[0.12em] text-white/30">
            {game.provider}
          </span>
        </span>
      )}
      <GameCardMenuHint
        size="default"
        className="absolute bottom-2 right-2 z-20 opacity-0 transition-opacity group-hover:opacity-100 group-data-[focused=true]:opacity-100"
      />
    </motion.button>
  )
})
