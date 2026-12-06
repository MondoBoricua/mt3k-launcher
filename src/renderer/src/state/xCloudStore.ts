import { create } from 'zustand'
import type { XCloudCatalogSnapshot, XCloudLibraryMatch } from '@shared/ipc'
import { usePreferencesStore } from './preferencesStore'

interface XCloudState {
  snapshot: XCloudCatalogSnapshot
  matchesByGameId: Record<string, XCloudLibraryMatch>
  isRefreshing: boolean
  init: () => Promise<void>
  refresh: () => Promise<void>
  dispose: () => void
}

const EMPTY_SNAPSHOT: XCloudCatalogSnapshot = {
  enabled: false,
  state: 'disabled',
  games: [],
  matches: [],
  catalogSize: 0,
  locale: 'en-US',
  market: 'US'
}

let initialized = false
let removeCatalogListener: (() => void) | undefined
let removePrefListener: (() => void) | undefined
let generation = 0

function isXCloudEnabled(): boolean {
  return usePreferencesStore.getState().xCloudEnabled === true
}

function indexMatches(snapshot: XCloudCatalogSnapshot): Record<string, XCloudLibraryMatch> {
  return Object.fromEntries(snapshot.matches.map((match) => [match.gameId, match]))
}

export const useXCloudStore = create<XCloudState>((set) => {
  const applySnapshot = (snapshot: XCloudCatalogSnapshot): void => {
    if (!initialized) return
    if (!snapshot.enabled || !isXCloudEnabled()) {
      set({ snapshot: EMPTY_SNAPSHOT, matchesByGameId: {}, isRefreshing: false })
      return
    }
    set({ snapshot, matchesByGameId: indexMatches(snapshot) })
  }

  const reset = (): void => {
    generation++
    set({ snapshot: EMPTY_SNAPSHOT, matchesByGameId: {}, isRefreshing: false })
  }

  const load = async (): Promise<void> => {
    if (!isXCloudEnabled()) return
    const current = generation
    set((state) => ({
      snapshot:
        state.snapshot.games.length > 0
          ? state.snapshot
          : { ...EMPTY_SNAPSHOT, enabled: true, state: 'loading' }
    }))
    try {
      const snapshot = await window.api.xcloud.getCatalog()
      if (current === generation) applySnapshot(snapshot)
    } catch {
      if (current === generation && isXCloudEnabled()) {
        applySnapshot({
          ...EMPTY_SNAPSHOT,
          enabled: true,
          state: 'error',
          issue: 'catalog-unavailable'
        })
      }
    }
  }

  return {
    snapshot: EMPTY_SNAPSHOT,
    matchesByGameId: {},
    isRefreshing: false,
    init: async () => {
      if (initialized) return
      initialized = true
      removeCatalogListener = window.api.xcloud.onCatalogUpdated(applySnapshot)
      let enabled = isXCloudEnabled()
      removePrefListener = usePreferencesStore.subscribe(() => {
        const next = isXCloudEnabled()
        if (next === enabled) return
        enabled = next
        reset()
        if (next) void load()
      })
      if (enabled) await load()
    },
    refresh: async () => {
      if (!isXCloudEnabled()) return
      const current = generation
      set({ isRefreshing: true })
      try {
        const snapshot = await window.api.xcloud.refreshCatalog()
        if (current === generation) applySnapshot(snapshot)
      } catch {
        if (current !== generation || !isXCloudEnabled()) return
        set((state) => ({
          snapshot: {
            ...state.snapshot,
            enabled: true,
            state: state.snapshot.games.length > 0 ? 'stale' : 'error',
            issue: 'catalog-unavailable'
          }
        }))
      } finally {
        if (current === generation) set({ isRefreshing: false })
      }
    },
    dispose: () => {
      initialized = false
      removeCatalogListener?.()
      removePrefListener?.()
      removeCatalogListener = undefined
      removePrefListener = undefined
      reset()
    }
  }
})
