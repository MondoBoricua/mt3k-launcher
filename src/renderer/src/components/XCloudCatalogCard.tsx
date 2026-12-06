import { memo, useState } from 'react'
import { Cloud, Loader2 } from 'lucide-react'
import type { XCloudCatalogGame } from '@shared/ipc'
import { useT } from '@renderer/i18n/useT'
import { playUiSound } from '@renderer/lib/uiAudio'
import { notify } from '@renderer/state/notificationStore'

interface Props {
  game: XCloudCatalogGame
  inLibrary: boolean
  matchedGameId?: string
  navigationIndex?: number
}

function XCloudCatalogCardComponent({
  game,
  inLibrary,
  matchedGameId,
  navigationIndex
}: Props): JSX.Element {
  const t = useT()
  const [imageFailed, setImageFailed] = useState(false)
  const [launching, setLaunching] = useState(false)

  const handleLaunch = async (): Promise<void> => {
    if (launching) return
    setLaunching(true)
    playUiSound('confirm')
    try {
      await window.api.xcloud.launchGame({
        productId: game.productId,
        title: game.title,
        gameId: matchedGameId
      })
    } catch {
      playUiSound('error')
      notify({
        tone: 'error',
        titleKey: 'library.xcloud.title',
        messageKey: 'library.xcloud.launchFailed',
        force: true
      })
    } finally {
      setLaunching(false)
    }
  }

  return (
    <button
      data-focusable
      data-game-card="true"
      data-xcloud-product-id={game.productId}
      data-grid-index={navigationIndex}
      type="button"
      disabled={launching}
      data-disabled={launching ? 'true' : undefined}
      onClick={() => void handleLaunch()}
      aria-label={`${game.title} · ${t('library.xcloud.title')}`}
      className="group relative flex aspect-[2/3] w-full flex-col overflow-hidden rounded-xl border border-white/10 bg-[#0d1424] text-left shadow-card transition-transform duration-150 hover:scale-[1.02] focus-visible:outline-none data-[focused=true]:scale-[1.025] data-[focused=true]:border-[#7ce885]/70 data-[focused=true]:ring-2 data-[focused=true]:ring-[#7ce885]/60"
    >
      {game.boxArtUrl && !imageFailed ? (
        <img
          src={game.boxArtUrl}
          alt={game.title}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setImageFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#0e2618] via-[#131a2f] to-[#0a0f1c] p-4 text-center">
          <Cloud aria-hidden="true" size={28} className="mb-3 text-[#7ce885]/70" />
          <span className="line-clamp-3 text-sm font-bold text-white/90">{game.title}</span>
        </div>
      )}

      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between gap-1 p-2">
        <span className="inline-flex items-center gap-1 rounded-full border border-[#52c75a]/40 bg-black/70 px-2 py-0.5 text-[10px] font-black uppercase tracking-[0.08em] text-[#8bea91] backdrop-blur-sm">
          <Cloud aria-hidden="true" size={11} />
          xCloud
        </span>
        {inLibrary && (
          <span className="rounded-full border border-white/20 bg-black/70 px-2 py-0.5 text-[10px] font-bold text-white/90 backdrop-blur-sm">
            {t('library.xcloud.inLibraryBadge')}
          </span>
        )}
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-3 pb-2.5 pt-8">
        <p className="line-clamp-2 text-xs font-bold leading-snug text-white">{game.title}</p>
        {game.developer && (
          <p className="mt-0.5 truncate text-[10px] text-white/60">{game.developer}</p>
        )}
      </div>

      {launching && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/60 backdrop-blur-[2px]">
          <Loader2 aria-hidden="true" size={24} className="animate-spin text-[#7ce885]" />
        </div>
      )}
    </button>
  )
}

export const XCloudCatalogCard = memo(XCloudCatalogCardComponent)
