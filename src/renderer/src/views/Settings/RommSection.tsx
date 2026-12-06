import { useEffect, useState } from 'react'
import {
  Check,
  CheckCircle2,
  CircleAlert,
  KeyRound,
  Loader2,
  RefreshCw,
  Server,
  Trash2,
  Wifi
} from 'lucide-react'
import type {
  OrbitSettings,
  RommAuthMode,
  RommConnectionTestResult,
  RommErrorCode,
  RommStatus
} from '@shared/ipc'
import { validateRommServerUrl } from '@shared/rommPolicy'
import type { TranslationKey } from '@renderer/i18n/translations'
import { useT } from '@renderer/i18n/useT'
import { useLibraryStore } from '@renderer/state/libraryStore'
import { FocusableButton } from '@renderer/components/FocusableButton'
import { SettingsSection } from './SettingsSection'
import { SettingsToggle } from './SettingsToggle'

function rommErrorMessage(
  t: ReturnType<typeof useT>,
  errorCode: RommErrorCode | undefined,
  detail?: string
): string {
  switch (errorCode) {
    case 'invalid-url':
      return t('settings.romm.error.invalidUrl')
    case 'missing-credentials':
      return t('settings.romm.error.missingCredentials')
    case 'auth-failed':
      return t('settings.romm.error.authFailed')
    case 'forbidden':
      return t('settings.romm.error.forbidden')
    case 'timeout':
      return t('settings.romm.error.timeout')
    case 'unreachable':
      return t('settings.romm.error.unreachable')
    default:
      return t('settings.romm.error.generic', { detail: detail ?? errorCode ?? 'error' })
  }
}

const STATE_LABEL_KEYS: Record<RommStatus['state'], TranslationKey> = {
  disabled: 'settings.romm.state.disabled',
  unconfigured: 'settings.romm.state.unconfigured',
  idle: 'settings.romm.state.idle',
  syncing: 'settings.romm.state.syncing',
  connected: 'settings.romm.state.connected',
  error: 'settings.romm.state.error'
}

export function RommSection({
  settings,
  onSettings
}: {
  settings: OrbitSettings | null
  onSettings: (next: OrbitSettings) => void
}): JSX.Element {
  const t = useT()
  const [status, setStatus] = useState<RommStatus | null>(null)
  const [serverUrl, setServerUrl] = useState('')
  const [urlSaveState, setUrlSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [urlError, setUrlError] = useState<string | null>(null)
  const [authMode, setAuthMode] = useState<RommAuthMode>('token')
  const [tokenInput, setTokenInput] = useState('')
  const [usernameInput, setUsernameInput] = useState('')
  const [passwordInput, setPasswordInput] = useState('')
  const [credBusy, setCredBusy] = useState(false)
  const [credError, setCredError] = useState<string | null>(null)
  const [toggleBusy, setToggleBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<RommConnectionTestResult | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [syncError, setSyncError] = useState(false)

  const enabled = settings?.rommEnabled === true

  const refreshStatus = async (): Promise<void> => {
    try {
      const nextStatus = await window.api.romm.getStatus()
      if (!nextStatus) return
      setStatus(nextStatus)
      if (nextStatus.credentialStatus.authMode) {
        setAuthMode(nextStatus.credentialStatus.authMode)
      }
      if (nextStatus.credentialStatus.username && !usernameInput) {
        setUsernameInput(nextStatus.credentialStatus.username)
      }
    } catch {
      // Keep previous status snapshot if IPC fails during test fixtures.
    }
  }

  useEffect(() => {
    void refreshStatus()
  }, [])

  useEffect(() => {
    if (settings?.rommServerUrl !== undefined) {
      setServerUrl(settings.rommServerUrl)
    }
  }, [settings?.rommServerUrl])

  const handleToggle = async (nextEnabled: boolean): Promise<void> => {
    if (!settings || toggleBusy) return
    setToggleBusy(true)
    setTestResult(null)
    try {
      const updated = await window.api.settings.set({ rommEnabled: nextEnabled })
      onSettings(updated)
      await refreshStatus()
    } catch {
      setUrlError(t('settings.saveFailed'))
    } finally {
      setToggleBusy(false)
    }
  }

  const handleSaveUrl = async (): Promise<void> => {
    if (!settings || urlSaveState === 'saving') return
    const trimmed = serverUrl.trim()
    if (trimmed) {
      const check = validateRommServerUrl(trimmed)
      if (!check.ok) {
        setUrlSaveState('error')
        setUrlError(t('settings.romm.error.invalidUrl'))
        return
      }
    }
    setUrlSaveState('saving')
    setUrlError(null)
    setTestResult(null)
    setSyncError(false)
    try {
      const updated = await window.api.settings.set({ rommServerUrl: trimmed || undefined })
      onSettings(updated)
      setServerUrl(updated.rommServerUrl ?? '')
      setUrlSaveState('saved')
      await refreshStatus()
    } catch (error) {
      setUrlSaveState('error')
      setUrlError(
        error instanceof Error ? error.message : t('settings.romm.error.invalidUrl')
      )
    }
  }

  const handleSaveCredentials = async (): Promise<void> => {
    if (credBusy) return
    setCredError(null)
    if (authMode === 'token' && !tokenInput.trim()) {
      setCredError(t('settings.romm.error.missingCredentials'))
      return
    }
    if (authMode === 'basic' && (!usernameInput.trim() || !passwordInput)) {
      setCredError(t('settings.romm.error.missingCredentials'))
      return
    }
    setCredBusy(true)
    try {
      const payload =
        authMode === 'token'
          ? { authMode: 'token' as const, token: tokenInput.trim() }
          : { authMode: 'basic' as const, username: usernameInput.trim(), password: passwordInput }
      await window.api.romm.credentials.set(payload)
      setTokenInput('')
      setPasswordInput('')
      setTestResult(null)
      await refreshStatus()
    } catch (error) {
      setCredError(
        error instanceof Error ? error.message : t('settings.saveFailed')
      )
    } finally {
      setCredBusy(false)
    }
  }

  const handleClearCredentials = async (): Promise<void> => {
    if (credBusy) return
    setCredBusy(true)
    setCredError(null)
    setTestResult(null)
    try {
      await window.api.romm.credentials.clear()
      setTokenInput('')
      setPasswordInput('')
      await refreshStatus()
    } catch (error) {
      setCredError(error instanceof Error ? error.message : t('settings.saveFailed'))
    } finally {
      setCredBusy(false)
    }
  }

  const handleTestConnection = async (): Promise<void> => {
    if (testing) return
    setTesting(true)
    setTestResult(null)
    try {
      const result = await window.api.romm.testConnection({
        serverUrl: serverUrl.trim() || settings?.rommServerUrl,
        authMode,
        token: authMode === 'token' ? tokenInput.trim() || undefined : undefined,
        username: authMode === 'basic' ? usernameInput.trim() || undefined : undefined,
        password: authMode === 'basic' ? passwordInput || undefined : undefined
      })
      setTestResult(result)
      await refreshStatus()
    } catch (error) {
      setTestResult({
        ok: false,
        errorCode: 'unreachable',
        message: error instanceof Error ? error.message : 'Connection failed'
      })
    } finally {
      setTesting(false)
    }
  }

  const handleSyncNow = async (): Promise<void> => {
    if (syncing) return
    setSyncing(true)
    setSyncError(false)
    setTestResult(null)
    try {
      const result = await window.api.library.retro.refresh()
      if (result?.snapshot) {
        useLibraryStore.getState().applySnapshot(result.snapshot)
      }
      await refreshStatus()
    } catch {
      setSyncError(true)
    } finally {
      setSyncing(false)
    }
  }

  const effectiveState: RommStatus['state'] = !enabled
    ? 'disabled'
    : (status?.state ?? 'unconfigured')
  const credStatus = status?.credentialStatus

  return (
    <SettingsSection
      id="romm"
      icon={Server}
      title={t('settings.romm.title')}
      description={t('settings.romm.body')}
      summary={t(STATE_LABEL_KEYS[effectiveState])}
    >
      <div className="space-y-4">
        <SettingsToggle
          id="rommEnabled"
          active={enabled}
          defaultInactive
          disabled={!settings || toggleBusy}
          title={t('settings.romm.enable')}
          description={t('settings.romm.enableBody')}
          t={t}
          onChange={(active) => void handleToggle(active)}
        />

        {enabled && (
          <div className="space-y-4" data-romm-options="true">
            <div className="block max-w-2xl">
              <label className="block">
                <span className="mb-2 block text-xs font-semibold uppercase tracking-[0.14em] text-muted">
                  {t('settings.romm.serverUrl')}
                </span>
                <div className="flex flex-col gap-3 sm:flex-row">
                  <input
                    data-focusable="true"
                    data-romm-url-input="true"
                    type="url"
                    value={serverUrl}
                    onChange={(event) => {
                      setServerUrl(event.target.value)
                      setUrlSaveState('idle')
                      setUrlError(null)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void handleSaveUrl()
                    }}
                    placeholder={t('settings.romm.serverUrlPlaceholder')}
                    autoComplete="url"
                    className="min-w-0 flex-1 rounded-2xl border border-white/10 bg-black/20 px-4 py-3 text-sm text-white outline-none transition focus:border-accent/60 focus:ring-2 focus:ring-accent/20"
                  />
                  <FocusableButton
                    variant="ghost"
                    aria-disabled={urlSaveState === 'saving'}
                    data-disabled={urlSaveState === 'saving' ? 'true' : undefined}
                    onClick={() => void handleSaveUrl()}
                  >
                    <span className="flex items-center gap-2">
                      {urlSaveState === 'saving' ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : urlSaveState === 'saved' ? (
                        <Check size={14} />
                      ) : urlSaveState === 'error' ? (
                        <CircleAlert size={14} />
                      ) : null}
                      {t(
                        urlSaveState === 'saving'
                          ? 'settings.saving'
                          : urlSaveState === 'saved'
                            ? 'settings.images.saved'
                            : 'settings.romm.saveUrl'
                      )}
                    </span>
                  </FocusableButton>
                </div>
              </label>
              {urlError && (
                <p role="alert" className="mt-2 text-xs text-amber-200">
                  {urlError}
                </p>
              )}
            </div>

            <div className="max-w-2xl space-y-3 rounded-2xl border border-white/[0.07] bg-black/15 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted">
                  <KeyRound size={14} className="text-accent" />
                  {t('settings.romm.authMode')}
                </span>
                <span
                  className={`rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.12em] ${
                    credStatus?.configured
                      ? 'bg-accent/15 text-accent'
                      : 'bg-white/[0.06] text-white/55'
                  }`}
                >
                  {credStatus?.configured
                    ? credStatus.authMode === 'basic'
                      ? t('settings.romm.credentialsConfiguredBasic', {
                          username: credStatus.username ?? ''
                        })
                      : t('settings.romm.credentialsConfiguredToken')
                    : t('settings.romm.credentialsMissing')}
                </span>
              </div>

              {credStatus && !credStatus.secureStorageAvailable && (
                <p role="alert" className="text-xs text-amber-200">
                  {t('settings.romm.secureStorageUnavailable')}
                </p>
              )}

              <div className="flex flex-wrap gap-2" role="group" aria-label={t('settings.romm.authMode')}>
                <FocusableButton
                  type="button"
                  variant={authMode === 'token' ? 'solid' : 'ghost'}
                  aria-pressed={authMode === 'token'}
                  onClick={() => {
                    setAuthMode('token')
                    setCredError(null)
                  }}
                >
                  {t('settings.romm.authToken')}
                </FocusableButton>
                <FocusableButton
                  type="button"
                  variant={authMode === 'basic' ? 'solid' : 'ghost'}
                  aria-pressed={authMode === 'basic'}
                  onClick={() => {
                    setAuthMode('basic')
                    setCredError(null)
                  }}
                >
                  {t('settings.romm.authBasic')}
                </FocusableButton>
              </div>

              {authMode === 'token' ? (
                <label className="block">
                  <span className="mb-1.5 block text-xs text-white/65">
                    {t('settings.romm.tokenLabel')}
                  </span>
                  <input
                    data-focusable="true"
                    type="password"
                    value={tokenInput}
                    onChange={(event) => {
                      setTokenInput(event.target.value)
                      setCredError(null)
                    }}
                    placeholder={t('settings.romm.tokenPlaceholder')}
                    autoComplete="off"
                    className="w-full rounded-2xl border border-white/10 bg-black/25 px-4 py-3 text-sm text-white outline-none transition focus:border-accent/60 focus:ring-2 focus:ring-accent/20"
                  />
                </label>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1.5 block text-xs text-white/65">
                      {t('settings.romm.username')}
                    </span>
                    <input
                      data-focusable="true"
                      type="text"
                      value={usernameInput}
                      onChange={(event) => {
                        setUsernameInput(event.target.value)
                        setCredError(null)
                      }}
                      placeholder={t('settings.romm.usernamePlaceholder')}
                      autoComplete="username"
                      className="w-full rounded-2xl border border-white/10 bg-black/25 px-4 py-3 text-sm text-white outline-none transition focus:border-accent/60 focus:ring-2 focus:ring-accent/20"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1.5 block text-xs text-white/65">
                      {t('settings.romm.password')}
                    </span>
                    <input
                      data-focusable="true"
                      type="password"
                      value={passwordInput}
                      onChange={(event) => {
                        setPasswordInput(event.target.value)
                        setCredError(null)
                      }}
                      placeholder={t('settings.romm.passwordPlaceholder')}
                      autoComplete="current-password"
                      className="w-full rounded-2xl border border-white/10 bg-black/25 px-4 py-3 text-sm text-white outline-none transition focus:border-accent/60 focus:ring-2 focus:ring-accent/20"
                    />
                  </label>
                </div>
              )}

              {credError && (
                <p role="alert" className="text-xs text-amber-200">
                  {credError}
                </p>
              )}

              <div className="flex flex-wrap gap-2.5">
                <FocusableButton
                  type="button"
                  variant="ghost"
                  disabled={credBusy || credStatus?.secureStorageAvailable === false}
                  onClick={() => void handleSaveCredentials()}
                >
                  <span className="flex items-center gap-2">
                    {credBusy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                    {t('settings.romm.saveCredentials')}
                  </span>
                </FocusableButton>
                {credStatus?.configured && (
                  <FocusableButton
                    type="button"
                    variant="ghost"
                    disabled={credBusy}
                    onClick={() => void handleClearCredentials()}
                  >
                    <span className="flex items-center gap-2">
                      <Trash2 size={14} />
                      {t('settings.romm.clearCredentials')}
                    </span>
                  </FocusableButton>
                )}
              </div>
            </div>

            <div className="flex flex-wrap gap-3">
              <FocusableButton
                type="button"
                variant="solid"
                data-romm-test-button="true"
                disabled={testing}
                onClick={() => void handleTestConnection()}
              >
                <span className="flex items-center gap-2">
                  {testing ? <Loader2 size={15} className="animate-spin" /> : <Wifi size={15} />}
                  {t(testing ? 'settings.romm.testing' : 'settings.romm.testConnection')}
                </span>
              </FocusableButton>
              <FocusableButton
                type="button"
                variant="ghost"
                disabled={syncing || !credStatus?.configured || !settings?.rommServerUrl}
                onClick={() => void handleSyncNow()}
              >
                <span className="flex items-center gap-2">
                  <RefreshCw size={15} className={syncing ? 'animate-spin' : ''} />
                  {t(syncing ? 'settings.romm.syncing' : 'settings.romm.syncNow')}
                </span>
              </FocusableButton>
            </div>

            {syncError && <p role="alert" className="text-amber-200">{t('settings.romm.error.syncFailed')}</p>}
            {testResult && (
              <div
                role={testResult.ok ? 'status' : 'alert'}
                data-romm-test-result={testResult.ok ? 'ok' : 'error'}
                className={`flex items-start gap-2.5 rounded-2xl border px-4 py-3 text-xs leading-relaxed ${
                  testResult.ok
                    ? 'border-emerald-400/25 bg-emerald-400/10 text-emerald-100'
                    : 'border-amber-300/25 bg-amber-300/10 text-amber-100'
                }`}
              >
                {testResult.ok ? (
                  <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-300" />
                ) : (
                  <CircleAlert size={15} className="mt-0.5 shrink-0 text-amber-300" />
                )}
                <span>
                  {testResult.ok
                    ? t('settings.romm.testSuccess', {
                        version: testResult.serverVersion ?? '—',
                        mapped: testResult.mappedPlatformCount,
                        platforms: testResult.platformCount,
                        roms: testResult.romCount
                      })
                    : rommErrorMessage(t, testResult.errorCode, testResult.message)}
                </span>
              </div>
            )}

            {status && (status.state === 'connected' || status.state === 'error' || status.state === 'unconfigured') && (
              <div
                role="status"
                className="max-w-2xl space-y-1.5 rounded-2xl border border-white/[0.07] bg-black/15 px-4 py-3 text-xs text-muted"
              >
                <p className="font-semibold text-white/80">
                  {t(STATE_LABEL_KEYS[status.state])}
                </p>
                {status.state === 'connected' && (
                  <p>
                    {t('settings.romm.statusSummary', {
                      platforms: status.mappedPlatformCount,
                      remote: status.remoteOnlyCount,
                      deduped: status.deduplicatedCount
                    })}
                  </p>
                )}
                {status.state === 'error' && status.lastError && !testResult && (
                  <p role="alert" className="text-amber-200">
                    {rommErrorMessage(t, status.lastErrorCode, status.lastError)}
                  </p>
                )}
              </div>
            )}

            <p className="max-w-3xl text-xs leading-relaxed text-muted">
              {t('settings.romm.urlHint')}
            </p>
          </div>
        )}
      </div>
    </SettingsSection>
  )
}
