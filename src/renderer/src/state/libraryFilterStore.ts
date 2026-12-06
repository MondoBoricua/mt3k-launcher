import { create } from 'zustand'
import type { GameProvider } from '@shared/ipc'
import { isBacklogSortOrder } from '@shared/gameBacklog'
import { usePreferencesStore } from './preferencesStore'

export type LibrarySource =
  | 'favorites'
  | 'all'
  | 'backlog'
  | 'geforce-now'
  | GameProvider
  | `collection:${string}`
export type LibrarySortOrder =
  | 'installed-first'
  | 'title-ascending'
  | 'title-descending'
  | 'recently-played'
  | 'most-played'
  | 'backlog-added'
  | 'estimated-time'

export const ALL_LIBRARY_CATEGORIES = 'all'

// Add new providers here once their library integration is available. Keeping
// the order in one place makes LT/RT navigation and the visible tabs agree.
// The backlog entry is filtered out while the feature is switched off.
export const LIBRARY_SOURCE_ORDER: LibrarySource[] = [
  'favorites',
  'all',
  'backlog',
  'geforce-now',
  'steam',
  'epic',
  'gog',
  'xbox',
  'playstation',
  'ea',
  'ubisoft',
  'retro',
  'local'
]

/** The backlog source exists only while the feature is switched on. */
export function visibleLibrarySources(backlogEnabled: boolean): LibrarySource[] {
  return backlogEnabled
    ? LIBRARY_SOURCE_ORDER
    : LIBRARY_SOURCE_ORDER.filter((source) => source !== 'backlog')
}

export function collectionLibrarySource(collectionId: string): LibrarySource {
  return `collection:${collectionId}`
}

export function collectionIdFromLibrarySource(source: LibrarySource): string | null {
  return source.startsWith('collection:') ? source.slice('collection:'.length) : null
}

interface LibraryFilterState {
  source: LibrarySource
  sortOrder: LibrarySortOrder
  category: string
  collectionIds: string[]
  setSource: (source: LibrarySource) => void
  setSortOrder: (sortOrder: LibrarySortOrder) => void
  setCategory: (category: string) => void
  setCollectionIds: (collectionIds: string[]) => void
  cycleSource: (step: 1 | -1) => void
}

export const useLibraryFilterStore = create<LibraryFilterState>((set, get) => ({
  source: 'all',
  sortOrder: 'installed-first',
  category: ALL_LIBRARY_CATEGORIES,
  collectionIds: [],
  setSource: (source) => {
    const { sortOrder } = get()
    // The backlog view has its own sort family; keep the rest of the library
    // on the standard sorts so an inactive backlog sort never leaks out.
    if (source === 'backlog' && !isBacklogSortOrder(sortOrder)) {
      set({ source, sortOrder: 'backlog-added' })
      return
    }
    if (source !== 'backlog' && (sortOrder === 'backlog-added' || sortOrder === 'estimated-time')) {
      set({ source, sortOrder: 'installed-first' })
      return
    }
    set({ source })
  },
  setSortOrder: (sortOrder) => set({ sortOrder }),
  setCategory: (category) => set({ category }),
  setCollectionIds: (collectionIds) => {
    const activeCollectionId = collectionIdFromLibrarySource(get().source)
    set({
      collectionIds,
      source:
        activeCollectionId && !collectionIds.includes(activeCollectionId) ? 'all' : get().source
    })
  },
  cycleSource: (step) => {
    const order = [
      ...visibleLibrarySources(usePreferencesStore.getState().backlogEnabled === true),
      ...get().collectionIds.map(collectionLibrarySource)
    ]
    const index = order.indexOf(get().source)
    const nextIndex = ((index < 0 ? 0 : index) + step + order.length) % order.length
    get().setSource(order[nextIndex] as LibrarySource)
  }
}))
