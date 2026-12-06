import { create } from 'zustand'
import type { MoonlightStatusSnapshot } from '@shared/ipc'

interface MoonlightState {
  status: MoonlightStatusSnapshot | null
  isRefreshing: boolean
  init: () => Promise<void>
  refresh: () => Promise<MoonlightStatusSnapshot | null>
  addHost: (host: string) => Promise<MoonlightStatusSnapshot>
  removeHost: (host: string) => Promise<MoonlightStatusSnapshot>
  dispose: () => void
}

let initialized = false
let removeListener: (() => void) | undefined

export const useMoonlightStore = create<MoonlightState>((set) => ({
  status: null,
  isRefreshing: false,
  init: async () => {
    if (initialized) return
    initialized = true
    removeListener = window.api.moonlight.onStatusUpdated((status) => {
      if (initialized) set({ status })
    })
    try {
      const status = await window.api.moonlight.getStatus()
      if (initialized) set({ status })
    } catch {
      if (initialized) set({ status: null })
    }
  },
  refresh: async () => {
    set({ isRefreshing: true })
    try {
      const status = await window.api.moonlight.refresh()
      set({ status })
      return status
    } catch {
      return null
    } finally {
      set({ isRefreshing: false })
    }
  },
  addHost: async (host) => {
    set({ isRefreshing: true })
    try {
      const status = await window.api.moonlight.addHost(host)
      set({ status })
      return status
    } finally {
      set({ isRefreshing: false })
    }
  },
  removeHost: async (host) => {
    set({ isRefreshing: true })
    try {
      const status = await window.api.moonlight.removeHost(host)
      set({ status })
      return status
    } finally {
      set({ isRefreshing: false })
    }
  },
  dispose: () => {
    initialized = false
    removeListener?.()
    removeListener = undefined
    set({ status: null, isRefreshing: false })
  }
}))
