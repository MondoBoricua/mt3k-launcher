// Offline UI fixture using the real Library view to check the install-status filter.
// Run after build: electron scripts/verify-library-install-filter-live.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createRequire } = require('node:module')
const { app, BrowserWindow } = require('electron')
const { build } = createRequire(require.resolve('vite'))('esbuild')

const root = path.resolve(__dirname, '..')
const output = path.join(root, '.codex-qa', 'library-install-filter')
app.setPath('userData', path.join(output, 'profile'))
app.commandLine.appendSwitch('disable-renderer-backgrounding')

const fixture = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { NotificationCenter } from '@renderer/components/NotificationCenter'
import { useAuthStore } from '@renderer/state/authStore'
import { LibraryView } from '@renderer/views/Library/LibraryView'
import { useGamepadNavigation } from '@renderer/hooks/useGamepadNavigation'
import { usePreferencesStore } from '@renderer/state/preferencesStore'
import { useNavigationStore } from '@renderer/state/navigationStore'
import { useLibraryStore } from '@renderer/state/libraryStore'
import { useLibraryFilterStore } from '@renderer/state/libraryFilterStore'
import { useOrbitPlusStore } from '@renderer/state/orbitPlusStore'
import { focusElement } from '@renderer/lib/spatialNavigation'
import { triggerBack } from '@renderer/lib/backHandlerStack'

const calls = [], errors = []
window.addEventListener('error', event => errors.push(event.message))
window.addEventListener('unhandledrejection', event => errors.push(String(event.reason)))
Object.defineProperty(document, 'hasFocus', { value: () => true })

const games = [
  { id: 'steam:10', provider: 'steam', providerGameId: '10', appId: 10, name: 'Nebula Protocol', installed: true, addedAt: 1, updatedAt: 1, metadataRevision: 1, metadata: { genres: ['Action'], criticScore: 88, recommendationCount: 24500 } },
  { id: 'steam:20', provider: 'steam', providerGameId: '20', appId: 20, name: 'Mosslight Valley', installed: true, addedAt: 1, updatedAt: 1, metadataRevision: 1, playtimeMinutes: 620, lastPlayedTimestamp: Date.now() - 70 * 86400000, metadata: { genres: ['Adventure'], criticScore: 91, recommendationCount: 9100 } },
  { id: 'epic:30', provider: 'epic', providerGameId: '30', name: 'Ember Tactics', installed: false, addedAt: 1, updatedAt: 1, metadataRevision: 1, metadata: { genres: ['Strategy'], criticScore: 79 } },
  { id: 'steam:40', provider: 'steam', providerGameId: '40', appId: 40, name: 'Future Release', installed: true, addedAt: 1, updatedAt: 1, metadataRevision: 1, metadata: { comingSoon: true } },
  { id: 'gog:50', provider: 'gog', providerGameId: '50', name: 'Glass Horizon', installed: true, addedAt: 1, updatedAt: 1, metadataRevision: 1, metadata: { genres: ['Adventure'], criticScore: 84 } },
  { id: 'xbox:60', provider: 'xbox', providerGameId: '60', name: 'Quiet Signal', installed: false, addedAt: 1, updatedAt: 1, metadataRevision: 1, metadata: { genres: ['Puzzle'], criticScore: 82 } },
  { id: 'epic:80', provider: 'epic', providerGameId: '80', name: 'Nebula Protocol', installed: false, addedAt: 1, updatedAt: 1, metadataRevision: 1, metadata: { genres: ['Action'] } },
  { id: 'local:70', provider: 'local', providerGameId: '70', name: 'Install Me Later', installed: false, addedAt: 1, updatedAt: 1, metadataRevision: 1, metadata: { genres: ['Strategy'], criticScore: 77 } }
]
const snapshot = { games, providerGames: games, excludedGames: [], recentGameIds: [], loadedAt: 1, isLoadingMetadata: false }
const completion = { state: 'available', provider: 'howlongtobeat', mainStoryMinutes: 720, mainExtraMinutes: 960, completionistMinutes: 1440, sourceUrl: 'https://howlongtobeat.com/game/10', fetchedAt: Date.now() }

const dayStart = (daysAgo) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysAgo).getTime() }
const statistics = {
  gameCount: 8, installedCount: 4, playedCount: 2, totalSeconds: 40500,
  topGames: [{ id: 'steam:20', name: 'Mosslight Valley', seconds: 37200 }, { id: 'steam:10', name: 'Nebula Protocol', seconds: 3300 }],
  providers: [{ provider: 'steam', gameCount: 3, seconds: 40500 }, { provider: 'epic', gameCount: 2, seconds: 0 }, { provider: 'local', gameCount: 1, seconds: 0 }],
  recentDays: Array.from({ length: 30 }, (_, index) => ({ dayStart: dayStart(29 - index), seconds: index === 29 ? 5400 : index === 20 ? 1800 : 0 })),
  recentSeconds: 7200, recentSessionCount: 3,
  recentTopGames: [{ id: 'steam:10', name: 'Nebula Protocol', seconds: 7200 }]
}

function api(parts = []) {
  return new Proxy(() => {}, {
    get: (_, key) => key === 'then' ? undefined : api([...parts, key]),
    apply: (_, __, args) => {
      const name = parts.join('.')
      if (parts.at(-1).startsWith('on')) return () => {}
      calls.push(name)
      if (name === 'image.resolve' || name === 'image.hasCustom') return Promise.resolve(null)
      if (name === 'game.resolveCompletionTimes') return Promise.resolve({ ...completion, sourceGameId: Number(args[0].split(':')[1]) })
      if (name === 'library.refresh') return Promise.reject(new Error('Offline'))
      if (name === 'library.statistics') return Promise.resolve(statistics)
      if (name === 'settings.get') return Promise.resolve(usePreferencesStore.getState())
      return Promise.resolve(null)
    }
  })
}

window.api = api()
usePreferencesStore.setState({ language: 'de', uiSounds: false, backgroundTrailers: false, gameTitleMusic: false, libraryGridColumns: 6 })
useNavigationStore.setState({ phase: 'main', mainView: 'library' })
useLibraryFilterStore.getState().setSource('steam')
useLibraryStore.setState({ snapshot })
useOrbitPlusStore.setState({
  initialized: true,
  snapshot: {
    access: 'active', connected: true, serviceAvailable: true, secureStorageAvailable: true,
    purchaseUrl: 'https://www.patreon.com/',
    entitlement: { source: 'patreon', plan: 'monthly', features: ['next-game-picker'], verifiedAt: Date.now() }
  }
})

function Fixture() {
  useGamepadNavigation()
  return <main className="h-screen overflow-hidden"><LibraryView /><NotificationCenter /></main>
}

createRoot(document.getElementById('root')).render(<Fixture />)
window.installFilterQA = {
  errors, calls,
  showRetry: () => {
    useAuthStore.setState({ account: { steamId: '10' } })
    useLibraryStore.setState({ snapshot: { ...snapshot, providerStatuses: [
      { provider: 'steam', state: 'error', issue: 'source-unavailable', methods: [] }
    ] } })
  },
  resetRetry: () => {
    useAuthStore.setState({ account: null })
    useLibraryStore.setState({ snapshot })
  },
  back: () => triggerBack(),
  openStatistics: () => {
    const trigger = document.querySelector('[data-library-statistics-trigger]')
    focusElement(trigger)
    trigger.click()
  },
  statistics: () => {
    const dialog = document.querySelector('[data-library-statistics]')
    const panel = dialog?.querySelector('section')
    const rect = panel?.getBoundingClientRect()
    const active = document.activeElement
    return {
      open: Boolean(dialog),
      modal: dialog?.getAttribute('aria-modal'),
      text: dialog?.textContent ?? '',
      focusInside: Boolean(dialog && active && dialog.contains(active)),
      focusRestored: active?.matches('[data-library-statistics-trigger]') ?? false,
      days: dialog ? dialog.querySelectorAll('[data-statistics-day]').length : 0,
      activeDays: dialog ? [...dialog.querySelectorAll('[data-statistics-day]')].filter(node => node.getAttribute('data-statistics-day') !== '0').length : 0,
      games: dialog ? [...dialog.querySelectorAll('[data-statistics-game]')].map(node => node.getAttribute('data-statistics-game')) : [],
      stores: dialog ? [...dialog.querySelectorAll('[data-statistics-store]')].map(node => node.textContent) : [],
      contained: Boolean(rect && rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight),
      libraryInert: document.querySelector('main [inert]') !== null || document.querySelector('main')?.querySelector('[inert]') !== null
    }
  },
  toggleDuplicates: () => [...document.querySelectorAll('button[aria-pressed]')].find(button => button.textContent.includes('Duplikate zusammenfassen'))?.click(),
  duplicateToggle: () => {
    const button = [...document.querySelectorAll('button[aria-pressed]')].find(button => button.textContent.includes('Duplikate zusammenfassen'))
    return button ? { pressed: button.getAttribute('aria-pressed'), text: button.textContent } : null
  },
  setSource: (source) => useLibraryFilterStore.getState().setSource(source),
  setFilter: (filter) => useLibraryFilterStore.getState().setInstallFilter(filter),
  reset: () => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Filter zurücksetzen')?.click(),
  state: () => {
    const text = document.body.textContent
    return {
      titles: [...document.querySelectorAll('[data-game-card="true"] [data-game-card-title]')].map(node => node.textContent.trim()).sort(),
      hasControl: text.includes('Nach Installation filtern') || /Installiert · \d/.test(text) || text.includes('Installiert und nicht installiert'),
      filter: useLibraryFilterStore.getState().installFilter,
      text,
      pageOverflow: document.documentElement.scrollWidth > innerWidth + 1
    }
  }
}
`

async function main() {
  await fs.mkdir(output, { recursive: true })
  const assets = await fs.readdir(path.join(root, 'out', 'renderer', 'assets'))
  const css = assets.find(name => /^index-.*\.css$/.test(name))
  assert.ok(css, 'Run build first')
  await build({
    stdin: { contents: fixture, resolveDir: root, loader: 'tsx' },
    bundle: true,
    outfile: path.join(output, 'fixture.js'),
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    alias: {
      '@renderer': path.join(root, 'src', 'renderer', 'src'),
      '@shared': path.join(root, 'src', 'shared')
    },
    define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.png': 'file', '.webp': 'file', '.svg': 'file', '.ogg': 'file' },
    logLevel: 'warning'
  })
  await fs.copyFile(
    path.join(root, 'out', 'renderer', 'assets', css),
    path.join(output, 'style.css')
  )
  await fs.writeFile(
    path.join(output, 'index.html'),
    '<!doctype html><html lang="de" data-theme="midnight"><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body><div id="root"></div><script src="fixture.js"></script></body></html>'
  )

  await app.whenReady()
  const window = new BrowserWindow({
    width: 1280,
    height: 720,
    useContentSize: true,
    show: false,
    webPreferences: {
      offscreen: true,
      backgroundThrottling: false,
      sandbox: true,
      contextIsolation: true
    }
  })
  window.webContents.session.webRequest.onBeforeRequest((details, callback) =>
    callback({ cancel: !details.url.startsWith('file:') && !details.url.startsWith('data:') })
  )
  const js = code => window.webContents.executeJavaScript(code)
  const wait = milliseconds => js(`new Promise(resolve => setTimeout(resolve, ${milliseconds}))`)

  try {
    await window.loadFile(path.join(output, 'index.html'))
    await wait(500)
    await js('installFilterQA.showRetry()')
    await wait(300)
    const retry = '[...document.querySelectorAll("button")].find(b => b.textContent.includes("Erneut synchronisieren"))'
    await js(retry + '.click()')
    await wait(400)
    assert.equal(await js('installFilterQA.calls.includes("library.refresh")'), true)
    assert.equal(await js(retry + '.disabled'), false)
    assert.equal(await js('document.body.innerText.includes("Die Synchronisierung konnte nicht gestartet werden")'), true,
      'A failed manual library retry must notify the user')
    await js('installFilterQA.resetRetry()')
    const all = ['Ember Tactics', 'Future Release', 'Glass Horizon', 'Install Me Later', 'Mosslight Valley', 'Nebula Protocol', 'Nebula Protocol', 'Quiet Signal']
    const installed = ['Future Release', 'Glass Horizon', 'Mosslight Valley', 'Nebula Protocol']
    const notInstalled = ['Ember Tactics', 'Install Me Later', 'Nebula Protocol', 'Quiet Signal']
    for (const [width, height, name] of [[1280, 720, '720p'], [1920, 1080, '1080p']]) {
      window.setContentSize(width, height)
      await js("installFilterQA.setSource('all'); installFilterQA.setFilter('all')")
      await wait(400)
      let state = await js('installFilterQA.state()')
      assert.deepEqual(state.titles, all, `${name}: every game is listed by default`)
      assert.equal(state.hasControl, true, `${name}: the install filter is offered`)

      // Same game in Steam and Epic: off by default, merged on demand, stores keep their copy.
      let toggle = await js('installFilterQA.duplicateToggle()')
      assert.equal(toggle?.pressed, 'false', `${name}: merging duplicates starts off`)
      assert.match(toggle.text, /1 mehrfach in Stores/, `${name}: the duplicate count is shown`)
      await js('installFilterQA.toggleDuplicates()')
      await wait(400)
      state = await js('installFilterQA.state()')
      assert.deepEqual(state.titles, all.filter((title, index) => all.indexOf(title) === index), `${name}: the duplicate is shown once`)
      assert.equal((await js('installFilterQA.duplicateToggle()')).pressed, 'true', `${name}: the toggle reports on`)
      await js("installFilterQA.setSource('epic')")
      await wait(400)
      state = await js('installFilterQA.state()')
      assert.deepEqual(state.titles, ['Ember Tactics', 'Nebula Protocol'], `${name}: Epic still lists its own copy`)
      assert.equal(await js('installFilterQA.duplicateToggle()'), null, `${name}: the toggle is only offered under All`)
      await js("installFilterQA.setSource('all')")
      await wait(300)
      await js('installFilterQA.toggleDuplicates()')
      await wait(400)
      assert.equal((await js('installFilterQA.duplicateToggle()')).pressed, 'false', `${name}: merging can be turned off again`)

      await js("installFilterQA.setFilter('installed')")
      await wait(400)
      state = await js('installFilterQA.state()')
      assert.deepEqual(state.titles, installed, `${name}: installed only`)
      assert.match(state.text, /Installiert · 4/, `${name}: installed count is shown`)
      assert.equal(state.pageOverflow, false, `${name}: no horizontal overflow`)
      await fs.writeFile(path.join(output, `install-filter-${name}.png`), (await window.webContents.capturePage()).toPNG())

      await js("installFilterQA.setFilter('not-installed')")
      await wait(400)
      state = await js('installFilterQA.state()')
      assert.deepEqual(state.titles, notInstalled, `${name}: not installed only`)

      // The filter combines with the store tab and keeps its value across tabs.
      await js("installFilterQA.setSource('steam')")
      await wait(400)
      state = await js('installFilterQA.state()')
      assert.deepEqual(state.titles, [], `${name}: Steam has no uninstalled game in the fixture`)
      await js('installFilterQA.reset()')
      await wait(400)
      state = await js('installFilterQA.state()')
      assert.equal(state.filter, 'all', `${name}: the reset button clears the install filter`)
      assert.deepEqual(state.titles, ['Future Release', 'Mosslight Valley', 'Nebula Protocol'], `${name}: Steam games return`)

      // Cloud libraries have nothing to install: the control is hidden and the filter ignored.
      await js("installFilterQA.setFilter('installed'); installFilterQA.setSource('geforce-now')")
      await wait(400)
      state = await js('installFilterQA.state()')
      assert.equal(state.hasControl, false, `${name}: no install filter on a cloud library`)
    }
    for (const [width, height, name] of [[1280, 720, '720p'], [1920, 1080, '1080p'], [5120, 1440, '5120x1440']]) {
      window.setContentSize(width, height)
      await js("installFilterQA.setSource('all'); installFilterQA.setFilter('all')")
      await wait(300)
      await js('installFilterQA.openStatistics()')
      await wait(500)
      const stats = await js('installFilterQA.statistics()')
      assert.equal(stats.open, true, `${name}: statistics open`)
      assert.equal(stats.modal, 'true', `${name}: statistics are modal`)
      assert.equal(stats.focusInside, true, `${name}: focus moves into the statistics`)
      assert.equal(stats.contained, true, `${name}: statistics stay inside the viewport`)
      assert.equal(stats.days, 30, `${name}: thirty days are charted`)
      assert.equal(stats.activeDays, 2, `${name}: days with play time are marked`)
      assert.deepEqual(stats.games, ['Nebula Protocol', 'Mosslight Valley', 'Nebula Protocol'], `${name}: recent then all-time ranking`)
      assert.match(stats.text, /Statistiken/, `${name}: title is translated`)
      assert.match(stats.text, /Sitzungen: 3 · 2 Std\./, `${name}: recent summary`)
      assert.deepEqual(stats.stores.map(text => text.replace(/Spiele:.*$/, '')), ['Steam', 'Epic Games', 'Lokal'], `${name}: stores are named`)
      await fs.writeFile(path.join(output, `statistics-${name}.png`), (await window.webContents.capturePage()).toPNG())
      assert.equal(await js('installFilterQA.back()'), true, `${name}: Back is claimed`)
      await wait(300)
      const closed = await js('installFilterQA.statistics()')
      assert.equal(closed.open, false, `${name}: Back closes the statistics`)
      assert.equal(closed.focusRestored, true, `${name}: focus returns to the button`)
    }
    assert.equal((await js('installFilterQA.calls')).filter(call => call === 'settings.set').length, 4, 'each toggle is saved')
    assert.deepEqual(await js('installFilterQA.errors'), [])
    console.log('Library install filter live checks passed at 1280x720 and 1920x1080: all, installed, not installed, counts, reset, per-store combination, cloud libraries, cross-store duplicates and the statistics dialog (also at 5120x1440).')
  } finally {
    window.destroy()
    app.quit()
  }
}

main().catch(error => {
  console.error(error)
  app.exit(1)
})
