import { useState, useEffect } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import { GameImage } from '@renderer/components/GameImage'
import { HomeWallpaperMedia } from '@renderer/components/HomeWallpaperMedia'
import { usePreferencesStore } from '@renderer/state/preferencesStore'
import { useOrbitPlusStore } from '@renderer/state/orbitPlusStore'
import { orbitPlusHasFeature } from '@shared/ipc'
import type { HomeWallpaperAsset, LibraryGame } from '@shared/ipc'

export type HomeBackdropFrame =
  | { key: string; type: 'game'; game: LibraryGame }
  | { key: string; type: 'custom'; asset: HomeWallpaperAsset }

export function createHomeBackdropFrame(
  game: LibraryGame | null,
  customWallpaper?: HomeWallpaperAsset
): HomeBackdropFrame | null {
  if (customWallpaper) {
    return {
      key: `custom:${customWallpaper.kind}:${customWallpaper.url}`,
      type: 'custom',
      asset: customWallpaper
    }
  }
  if (game) return { key: `game:${game.id}`, type: 'game', game }
  return null
}

export function HomeBackdrop({
  game,
  customWallpaper,
  transitionDurationMs
}: {
  game: LibraryGame | null
  customWallpaper?: HomeWallpaperAsset
  transitionDurationMs?: number
}): JSX.Element {
  const homeBackdropMode = usePreferencesStore((state) => state.homeBackdropMode)
  const homeBackdropMotion = usePreferencesStore((state) => state.homeBackdropMotion)
  const backgroundMotionUnlocked = useOrbitPlusStore((state) =>
    orbitPlusHasFeature(state.snapshot, 'background-motion')
  )
  const fallbackFromCustomHomeWallpaper = usePreferencesStore(
    (state) => state.fallbackFromCustomHomeWallpaper
  )
  const reduceMotion = Boolean(useReducedMotion())
  const incoming = createHomeBackdropFrame(game, customWallpaper)
  const [current, setCurrent] = useState<HomeBackdropFrame | null>(incoming)
  const [preparedIncoming, setPreparedIncoming] = useState<HomeBackdropFrame | null>(null)
  const [transitionActive, setTransitionActive] = useState(false)
  const transitionMs =
    homeBackdropMode === 'slideshow' ? 1_100 : (transitionDurationMs ?? 240)
  const transitionSeconds = transitionMs / 1_000
  const effectiveMotion =
    reduceMotion || !backgroundMotionUnlocked ? 'still' : homeBackdropMotion

  useEffect(() => {
    if (incoming?.key === current?.key) {
      setPreparedIncoming(null)
      setTransitionActive(false)
      return undefined
    }
    if (!current || !incoming) {
      setCurrent(incoming)
      setPreparedIncoming(null)
      setTransitionActive(false)
      return undefined
    }

    // Keep the last frame mounted and untouched while the replacement fades
    // over it, avoiding a blank frame during ordinary Home transitions.
    const nextFrame = incoming
    setPreparedIncoming(nextFrame)
    setTransitionActive(true)
    const timer = setTimeout(() => {
      setCurrent(nextFrame)
      setPreparedIncoming(null)
      setTransitionActive(false)
    }, transitionMs + 80)
    return () => clearTimeout(timer)
  }, [current?.key, incoming?.key, transitionMs])

  const renderArtwork = (frame: HomeBackdropFrame): JSX.Element =>
    frame.type === 'custom' ? (
      <HomeWallpaperMedia
        asset={frame.asset}
        decorative
        onError={() => void fallbackFromCustomHomeWallpaper(frame.asset.url)}
        className="h-full w-full object-cover"
      />
    ) : (
      <GameImage
        gameId={frame.game.id}
        name={frame.game.name}
        decorative
        orientation="horizontal"
        className="h-full w-full object-cover"
      />
    )

  return (
    <>
      {current && (
        <motion.div
          key={current.key}
          initial={false}
          animate={{ opacity: 1 }}
          data-home-backdrop-frame="current"
          data-backdrop-source={current.type}
          data-backdrop-game-id={current.type === 'game' ? current.game.id : undefined}
          data-backdrop-transition-active={transitionActive ? 'true' : 'false'}
          data-backdrop-transition="prepared-fade"
          data-backdrop-motion={effectiveMotion}
          className="home-backdrop-frame absolute inset-0"
        >
          {renderArtwork(current)}
        </motion.div>
      )}
      {preparedIncoming && (
        <motion.div
          key={preparedIncoming.key}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: transitionSeconds, ease: [0.22, 1, 0.36, 1] }}
          data-home-backdrop-frame="incoming"
          data-backdrop-source={preparedIncoming.type}
          data-backdrop-game-id={
            preparedIncoming.type === 'game' ? preparedIncoming.game.id : undefined
          }
          data-backdrop-transition-active={transitionActive ? 'true' : 'false'}
          data-backdrop-transition="prepared-fade"
          data-backdrop-motion={effectiveMotion}
          className="home-backdrop-frame absolute inset-0"
        >
          {renderArtwork(preparedIncoming)}
        </motion.div>
      )}
    </>
  )
}
