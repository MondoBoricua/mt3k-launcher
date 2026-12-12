import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'framer-motion'
import {
  AlertTriangle,
  CheckCircle2,
  DownloadCloud,
  FolderOpen,
  HardDriveDownload,
  Loader2,
  ShieldCheck,
  X
} from 'lucide-react'
import { installerFailureKey, useAppUpdateStore } from '@renderer/state/appUpdateStore'
import { useBackHandler } from '@renderer/hooks/useBackHandler'
import { useT } from '@renderer/i18n/useT'
import { focusElement, isElementWithinActiveFocusScope } from '@renderer/lib/spatialNavigation'

const CHOICE_CLASS =
  'flex w-full items-center gap-3.5 rounded-2xl border px-4 py-3 text-left transition-colors disabled:opacity-55'

export function AppUpdatePrompt(): JSX.Element | null {
  const t = useT()
  const snapshot = useAppUpdateStore((state) => state.snapshot)
  const acceptPrompt = useAppUpdateStore((state) => state.acceptPrompt)
  const dismissPrompt = useAppUpdateStore((state) => state.dismissPrompt)
  const downloadInstaller = useAppUpdateStore((state) => state.downloadInstaller)
  const revealInstaller = useAppUpdateStore((state) => state.revealInstaller)
  const dialogRef = useRef<HTMLDivElement>(null)
  /** The control this prompt focused by itself; focus still resting there was not the user's choice. */
  const placedFocusRef = useRef<HTMLElement | null>(null)
  const updateButtonRef = useRef<HTMLButtonElement>(null)
  const installerButtonRef = useRef<HTMLButtonElement>(null)
  const revealButtonRef = useRef<HTMLButtonElement>(null)
  const laterButtonRef = useRef<HTMLButtonElement>(null)
  const working = snapshot.stage === 'downloading' || snapshot.stage === 'verifying'
  const percent = Math.max(0, Math.min(100, Math.round(snapshot.percent ?? 0)))
  const installer = snapshot.installerDownload
  const installerBusy = installer?.state === 'downloading' || installer?.state === 'verifying'
  const installerPercent = Math.max(0, Math.min(100, Math.round(installer?.percent ?? 0)))

  useBackHandler(dismissPrompt)

  const installerState = installer?.state
  // Pressing an action disables it, and "saved" swaps one button for another; either would
  // leave the controller with nothing usable focused. This names the action that makes
  // sense in each state.
  const preferredAction = (): HTMLButtonElement | null =>
    (installerState === 'saved'
      ? revealButtonRef.current
      : installerState === 'failed'
        ? installerButtonRef.current
        : working || installerBusy
          ? laterButtonRef.current
          : updateButtonRef.current) ?? laterButtonRef.current

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null
    return () => {
      requestAnimationFrame(() => {
        if (previousFocus?.isConnected && isElementWithinActiveFocusScope(previousFocus)) {
          focusElement(previousFocus)
        }
      })
    }
  }, [])

  // Runs on entry and on every state change. Focus the user moved to an enabled control
  // of this prompt stays; anything else (the page behind, a control that just became
  // disabled, nothing at all, or the control this prompt chose for the previous state)
  // moves to the action that fits the new state.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement
      const userChoseFocus =
        active instanceof HTMLElement &&
        dialogRef.current?.contains(active) === true &&
        !active.matches(':disabled') &&
        active !== placedFocusRef.current
      const target = preferredAction()
      // Another dialog opened on top owns the controller; this prompt does not pull it back.
      if (!userChoseFocus && target && isElementWithinActiveFocusScope(target)) {
        placedFocusRef.current = target
        focusElement(target, { ensureVisible: false })
      }
    })
    return () => cancelAnimationFrame(frame)
    // preferredAction only reads the three values below and refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [installerState, installerBusy, working])

  return createPortal(
    <motion.div
      ref={dialogRef}
      data-focus-scope="active"
      data-app-update-prompt="true"
      role="dialog"
      aria-modal="true"
      aria-label={t('appUpdate.prompt.title', { version: snapshot.targetVersion ?? '' })}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      className="fixed inset-0 z-[105] flex items-center justify-center bg-black/80 p-[clamp(0.75rem,3vw,3rem)] backdrop-blur-2xl"
    >
      <motion.section
        initial={{ opacity: 0, y: 18, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 10, scale: 0.985 }}
        transition={{ type: 'spring', stiffness: 320, damping: 30 }}
        aria-busy={working}
        className="relative flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-[clamp(1.25rem,2.5vw,2rem)] border border-white/10 bg-surface shadow-[0_38px_130px_rgba(0,0,0,0.82)]"
      >
        <button
          data-focusable
          type="button"
          onClick={dismissPrompt}
          aria-label={t('appUpdate.prompt.close')}
          className="absolute right-4 top-4 flex h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-white/[0.05] text-white/55 hover:bg-white/15 data-[focused=true]:border-accent/60 data-[focused=true]:text-accent"
        >
          <X size={18} />
        </button>

        <div className="px-[clamp(1.25rem,3vw,2.25rem)] pb-5 pt-[clamp(1.25rem,3vw,2.25rem)]">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-accent/25 bg-accent/10 text-accent">
            <DownloadCloud size={26} />
          </span>
          <h2 className="mt-5 pr-12 text-[clamp(1.5rem,3vw,2.2rem)] font-black leading-tight tracking-[-0.03em] text-white">
            {t('appUpdate.prompt.title', { version: snapshot.targetVersion ?? '' })}
          </h2>
          <p className="mt-1 text-xs font-semibold uppercase tracking-[0.14em] text-white/35">
            {t('appUpdate.prompt.current', { version: snapshot.currentVersion })}
          </p>
          <p className="mt-4 text-sm leading-relaxed text-white/60">
            {t(installer ? 'appUpdate.prompt.bodyChoice' : 'appUpdate.prompt.body')}
          </p>
        </div>

        {snapshot.releaseNotes && (
          <div className="mx-[clamp(1.25rem,3vw,2.25rem)] min-h-0 flex-1 overflow-y-auto rounded-xl border border-white/[0.07] bg-black/25 px-4 py-3">
            <h3 className="text-[10px] font-black uppercase tracking-[0.16em] text-white/40">
              {t('appUpdate.prompt.notes')}
            </h3>
            <p className="mt-2 whitespace-pre-line text-xs leading-relaxed text-white/60">
              {snapshot.releaseNotes}
            </p>
          </div>
        )}

        <div className="px-[clamp(1.25rem,3vw,2.25rem)] pb-[clamp(1.25rem,3vw,2rem)] pt-5">
          {working && (
            <div role="status" aria-live="polite" className="mb-4">
              <p className="flex items-center gap-2 text-xs font-semibold text-white/70">
                {snapshot.stage === 'verifying' ? (
                  <ShieldCheck size={15} className="text-emerald-300" />
                ) : (
                  <Loader2 size={15} className="animate-spin text-accent" />
                )}
                {snapshot.stage === 'verifying'
                  ? t('appUpdate.prompt.verifying')
                  : t('appUpdate.prompt.downloading', { percent })}
              </p>
              <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-white/10">
                <span
                  className="block h-full rounded-full bg-accent transition-[width] duration-300"
                  style={{ width: `${snapshot.stage === 'verifying' ? 100 : Math.max(2, percent)}%` }}
                />
              </span>
            </div>
          )}
          <p className="mb-4 flex items-start gap-2 text-[11px] leading-relaxed text-white/35">
            <ShieldCheck size={14} className="mt-0.5 shrink-0" />
            {t('appUpdate.prompt.security')}
          </p>
          {installer && installer.state !== 'idle' && (
            <div role="status" aria-live="polite" className="mb-4">
              <p className="flex items-center gap-2 text-xs font-semibold text-white/70">
                {installer.state === 'saved' ? (
                  <CheckCircle2 size={15} className="shrink-0 text-emerald-300" />
                ) : installer.state === 'failed' ? (
                  <AlertTriangle size={15} className="shrink-0 text-amber-300" />
                ) : installer.state === 'verifying' ? (
                  <ShieldCheck size={15} className="shrink-0 text-emerald-300" />
                ) : (
                  <Loader2 size={15} className="shrink-0 animate-spin text-accent" />
                )}
                <span className="min-w-0 break-words">
                  {installer.state === 'saved'
                    ? t('appUpdate.installer.saved', { file: installer.fileName ?? '' })
                    : installer.state === 'failed'
                      ? t(installerFailureKey(installer))
                      : installer.state === 'verifying'
                        ? t('appUpdate.installer.verifying')
                        : t('appUpdate.installer.downloading', { percent: installerPercent })}
                </span>
              </p>
              {installerBusy && (
                <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-white/10">
                  <span
                    className="block h-full rounded-full bg-accent transition-[width] duration-300"
                    style={{
                      width: `${installer.state === 'verifying' ? 100 : Math.max(2, installerPercent)}%`
                    }}
                  />
                </span>
              )}
            </div>
          )}
          <div className="flex flex-col gap-2">
            <button
              ref={updateButtonRef}
              data-focusable
              type="button"
              disabled={working || installerBusy}
              data-disabled={working || installerBusy ? 'true' : undefined}
              onClick={() => void acceptPrompt()}
              className={`${CHOICE_CLASS} border-accent/70 bg-accent text-black data-[focused=true]:shadow-[0_0_0_3px_rgb(var(--color-accent)/0.25)]`}
            >
              {working ? (
                <Loader2 size={20} className="shrink-0 animate-spin" />
              ) : (
                <DownloadCloud size={20} className="shrink-0" />
              )}
              <span className="min-w-0">
                <span className="block text-sm font-black">{t('appUpdate.prompt.update')}</span>
                {installer && (
                  <span className="block text-xs font-medium leading-snug text-black/65">
                    {t('appUpdate.prompt.updateHint')}
                  </span>
                )}
              </span>
            </button>
            {installer && installer.state !== 'saved' && (
              <button
                ref={installerButtonRef}
                data-focusable
                type="button"
                disabled={working || installerBusy}
                data-disabled={working || installerBusy ? 'true' : undefined}
                onClick={() => void downloadInstaller()}
                className={`${CHOICE_CLASS} border-white/10 bg-white/[0.06] text-white hover:bg-white/10 data-[focused=true]:border-accent/60`}
              >
                {installerBusy ? (
                  <Loader2 size={20} className="shrink-0 animate-spin text-accent" />
                ) : (
                  <HardDriveDownload size={20} className="shrink-0 text-accent" />
                )}
                <span className="min-w-0">
                  <span className="block text-sm font-bold">
                    {t(
                      installer.state === 'failed'
                        ? 'appUpdate.installer.retry'
                        : 'appUpdate.action.downloadInstaller'
                    )}
                  </span>
                  <span className="block text-xs leading-snug text-white/50">
                    {t('appUpdate.prompt.installerHint')}
                  </span>
                </span>
              </button>
            )}
            {installer?.state === 'saved' && (
              <button
                ref={revealButtonRef}
                data-focusable
                type="button"
                onClick={() => void revealInstaller()}
                className={`${CHOICE_CLASS} border-white/10 bg-white/[0.06] text-white hover:bg-white/10 data-[focused=true]:border-accent/60`}
              >
                <FolderOpen size={20} className="shrink-0 text-accent" />
                <span className="min-w-0">
                  <span className="block text-sm font-bold">{t('appUpdate.installer.reveal')}</span>
                  <span className="block text-xs leading-snug text-white/50">
                    {t('appUpdate.installer.revealHint')}
                  </span>
                </span>
              </button>
            )}
            <button
              ref={laterButtonRef}
              data-focusable
              type="button"
              onClick={dismissPrompt}
              className="self-end rounded-full border border-white/10 bg-white/[0.06] px-5 py-2.5 text-sm font-semibold text-white/70 hover:bg-white/10 data-[focused=true]:border-accent/60 data-[focused=true]:text-white"
            >
              {t(installer?.state === 'saved' ? 'appUpdate.prompt.done' : 'appUpdate.prompt.later')}
            </button>
          </div>
        </div>
      </motion.section>
    </motion.div>,
    document.body
  )
}
