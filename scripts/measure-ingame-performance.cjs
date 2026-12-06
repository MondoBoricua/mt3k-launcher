// Measures CPU (process.getCPUUsage + app.getAppMetrics) and memory across all
// Electron processes of the built unsigned app (out/) during a 60 s simulated
// active game session, using an isolated temporary userData directory.
//
// Usage:
//   ./node_modules/.bin/electron scripts/measure-ingame-performance.cjs \
//     --label=before --mode=visible-blurred --duration=60 --out=/path/to/result.json
//
// Modes:
//   visible-blurred  Window stays visible (unfocused), simulating multi-monitor / windowed play.
//   hidden           Window is hidden (minimized/tray), simulating fullscreen exclusive play.

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const { EventEmitter } = require('node:events')
const { pathToFileURL } = require('node:url')
const electron = require('electron')
const { app, BrowserWindow } = electron

function parseArgs(argv) {
  const result = {
    label: 'run',
    mode: 'visible-blurred',
    duration: 60,
    settle: 6,
    out: ''
  }
  for (const arg of argv) {
    if (arg.startsWith('--label=')) result.label = arg.slice('--label='.length)
    else if (arg.startsWith('--mode=')) result.mode = arg.slice('--mode='.length)
    else if (arg.startsWith('--duration=')) result.duration = Math.max(5, Number(arg.slice('--duration='.length)) || 60)
    else if (arg.startsWith('--settle=')) result.settle = Math.max(1, Number(arg.slice('--settle='.length)) || 6)
    else if (arg.startsWith('--out=')) result.out = arg.slice('--out='.length)
  }
  return result
}

const args = parseArgs(process.argv.slice(2))
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `orbit-bench-${args.label}-`))
const isolatedUserData = path.join(tmpRoot, 'mt3k-launcher')
fs.mkdirSync(isolatedUserData, { recursive: true })
fs.mkdirSync(path.join(tmpRoot, 'Documents'), { recursive: true })
app.setPath('appData', tmpRoot)
app.setPath('documents', path.join(tmpRoot, 'Documents'))
app.setPath('userData', isolatedUserData)

// Generate a valid solid-color PNG buffer (no external deps) for realistic decoded image cache.
function createSolidPng(width, height, r, g, b) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    crcTable[n] = c >>> 0
  }
  const crc32 = (buf) => {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const tag = Buffer.from(type, 'ascii')
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0)
    return Buffer.concat([len, tag, data, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // RGB
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  const stride = 1 + width * 3
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const row = y * stride
    raw[row] = 0
    for (let x = 0; x < width; x++) {
      const p = row + 1 + x * 3
      raw[p] = (r + (x & 31)) & 255
      raw[p + 1] = (g + (y & 31)) & 255
      raw[p + 2] = b
    }
  }
  const idat = zlib.deflateSync(raw, { level: 1 })
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))])
}

function seedIsolatedProfile(userDataDir) {
  const now = Date.now()
  const cacheDir = path.join(userDataDir, 'artwork-v2')
  fs.mkdirSync(cacheDir, { recursive: true })

  const games = {}
  const recentGameIds = []
  const manifestEntries = {}

  for (let i = 1; i <= 8; i++) {
    const id = `local:bench-${i}`
    recentGameIds.push(id)
    games[id] = {
      id,
      provider: 'local',
      providerGameId: `bench-${i}`,
      name: `Benchmark Title ${i}`,
      installed: true,
      owned: true,
      addedAt: now - i * 86_400_000,
      lastPlayed: now - i * 3_600_000,
      playtimeMinutes: 120 * i,
      local: { executablePath: '/bin/sleep' },
      metadata: {
        genres: ['Action', 'Adventure'],
        developers: ['MT3K Bench'],
        summary: `Synthetic benchmark title ${i} for in-game performance testing.`
      }
    }
    for (const orientation of ['vertical', 'horizontal']) {
      const fileName = `bench-${i}-${orientation}.png`
      const w = orientation === 'horizontal' ? 1280 : 600
      const h = orientation === 'horizontal' ? 720 : 900
      fs.writeFileSync(
        path.join(cacheDir, fileName),
        createSolidPng(w, h, (i * 29) & 255, (i * 53) & 255, (i * 97) & 255)
      )
      manifestEntries[`${id}:${orientation}`] = {
        url: `orbit-image://${fileName}`,
        contain: false,
        width: w,
        height: h,
        resolvedAt: now,
        revision: i,
        source: 'local',
        quality: 'high',
        pipelineVersion: 11
      }
    }
  }

  fs.writeFileSync(
    path.join(userDataDir, 'orbit-settings.json'),
    JSON.stringify({
      hasCompletedOnboarding: true,
      startupAnimationMode: 'off',
      language: 'en',
      homeLayout: 'xmode',
      homeBackdropMode: 'slideshow',
      homeBackdropMotion: 'drift',
      showHomeBanners: true,
      showStoreTab: true,
      showFriendsHub: false,
      oledCareEnabled: true,
      oledCareIdleMinutes: 3,
      attractModeEnabled: true,
      attractModeIdleMinutes: 5,
      launcherMusic: false,
      gameTitleMusic: false,
      backgroundTrailers: false,
      inGameLightweightMode: true,
      storeRegion: 'us'
    }, null, 2)
  )

  fs.writeFileSync(
    path.join(userDataDir, 'orbit-library-v2.json'),
    JSON.stringify({
      schemaVersion: 9,
      accounts: {
        'orbit-default': {
          games,
          recentGameIds,
          steamRecentGameIds: [],
          sessions: [],
          loadedAt: now
        }
      }
    })
  )

  const products = {}
  const wishlistIds = []
  for (let i = 1; i <= 4; i++) {
    const pid = `steam:${100000 + i}`
    wishlistIds.push(pid)
    products[pid] = {
      id: pid,
      steamAppId: 100000 + i,
      canonicalSource: 'steam',
      sourceProductId: String(100000 + i),
      name: `Wishlist Deal ${i}`,
      discoverEligible: true,
      artworkStatus: 'available',
      headerUrl: `orbit-image://bench-${i}-horizontal.png`,
      heroUrl: `orbit-image://bench-${i}-horizontal.png`,
      steamWishlisted: true,
      orbitWishlisted: true,
      offers: [
        {
          source: 'steam',
          sourceLabel: 'Steam',
          url: `https://store.steampowered.com/app/${100000 + i}/`,
          currency: 'USD',
          priceMinor: 1999,
          regularPriceMinor: 3999,
          discountPercent: 50,
          formattedPrice: '$19.99',
          formattedRegularPrice: '$39.99'
        }
      ],
      bestOffer: {
        source: 'steam',
        sourceLabel: 'Steam',
        url: `https://store.steampowered.com/app/${100000 + i}/`,
        currency: 'USD',
        priceMinor: 1999,
        regularPriceMinor: 3999,
        discountPercent: 50,
        formattedPrice: '$19.99',
        formattedRegularPrice: '$39.99'
      },
      recommendationScore: 90 - i,
      updatedAt: now
    }
  }

  fs.writeFileSync(
    path.join(userDataDir, 'orbit-store-v1.json'),
    JSON.stringify({
      schemaVersion: 1,
      orbitWishlistIds: wishlistIds,
      steamWishlist: {},
      regions: {
        us: {
          products,
          monthlyReleases: [],
          lastSuccessfulRefreshAt: now
        }
      },
      priceHistory: {},
      priceAlerts: {}
    })
  )

  fs.writeFileSync(
    path.join(userDataDir, 'orbit-artwork-v2.json'),
    JSON.stringify({ schemaVersion: 2, entries: manifestEntries })
  )
}

seedIsolatedProfile(isolatedUserData)

// Capture live GameSessionManager instance without touching production code.
let capturedSessionManager = null
const origOn = EventEmitter.prototype.on
EventEmitter.prototype.on = function patchedOn(eventName, listener) {
  if (
    !capturedSessionManager &&
    eventName === 'updated' &&
    this &&
    this.constructor &&
    this.constructor.name === 'GameSessionManager'
  ) {
    capturedSessionManager = this
  }
  return origOn.call(this, eventName, listener)
}

// Keep benchmark window windowed (1280x720) instead of stealing a macOS fullscreen space.
const origSetFullScreen = BrowserWindow.prototype.setFullScreen
BrowserWindow.prototype.setFullScreen = function () {
  // no-op during benchmark
}
app.on('browser-window-created', (_event, win) => {
  try {
    if (win.isFullScreen()) origSetFullScreen.call(win, false)
    win.setBounds({ x: 40, y: 40, width: 1280, height: 720 })
  } catch {
    // ignore
  }
})

function stats(values) {
  if (values.length === 0) return { n: 0, min: 0, median: 0, p95: 0, max: 0, mean: 0 }
  const sorted = [...values].sort((a, b) => a - b)
  const n = sorted.length
  const mid = Math.floor(n / 2)
  const median = n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  const p95 = sorted[Math.min(n - 1, Math.floor(n * 0.95))]
  const mean = sorted.reduce((acc, v) => acc + v, 0) / n
  return {
    n,
    min: Number(sorted[0].toFixed(3)),
    median: Number(median.toFixed(3)),
    p95: Number(p95.toFixed(3)),
    max: Number(sorted[n - 1].toFixed(3)),
    mean: Number(mean.toFixed(3))
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

async function runBenchmark() {
  const entry = path.resolve(__dirname, '..', 'out', 'main', 'index.js')
  await import(pathToFileURL(entry).href)

  // Wait for mainWindow to be created and loaded.
  const deadline = Date.now() + 25_000
  let mainWindow = null
  while (Date.now() < deadline) {
    const wins = BrowserWindow.getAllWindows()
    if (wins.length > 0 && capturedSessionManager) {
      mainWindow = wins[0]
      break
    }
    await wait(150)
  }
  if (!mainWindow || !capturedSessionManager) {
    throw new Error('Timed out waiting for mainWindow or GameSessionManager')
  }
  if (mainWindow.webContents.isLoading()) {
    await new Promise((resolve) => mainWindow.webContents.once('did-finish-load', resolve))
  }
  // Ensure non-fullscreen and visible during initial Home settle so artwork decodes.
  try {
    if (mainWindow.isFullScreen()) origSetFullScreen.call(mainWindow, false)
    mainWindow.setBounds({ x: 40, y: 40, width: 1280, height: 720 })
    mainWindow.showInactive()
  } catch {
    // ignore
  }
  // Wait until HomeView mounts and decodes artwork images.
  const homeDeadline = Date.now() + 20_000
  while (Date.now() < homeDeadline) {
    const readyState = await mainWindow.webContents.executeJavaScript(`({
      hasHome: Boolean(document.querySelector('[data-view-pane="home"]')),
      imgs: document.querySelectorAll('img').length,
      completeImgs: Array.from(document.querySelectorAll('img')).filter((i) => i.complete && i.naturalWidth > 0).length
    })`).catch(() => ({ hasHome: false, imgs: 0, completeImgs: 0 }))
    if (readyState.hasHome && readyState.completeImgs > 0) break
    await wait(250)
  }
  await wait(args.settle * 1_000)

  const preRendererState = await mainWindow.webContents.executeJavaScript(`({
    href: location.href,
    hasHome: Boolean(document.querySelector('[data-view-pane="home"]')),
    imgs: document.querySelectorAll('img').length,
    completeImgs: Array.from(document.querySelectorAll('img')).filter((i) => i.complete && i.naturalWidth > 0).length,
    perfAttr: document.documentElement.dataset.orbitPerformance ?? null,
    hibernated: Boolean(document.querySelector('[data-orbit-renderer-hibernated]'))
  })`).catch((err) => ({ error: String(err) }))

  // Simulate confirmed running game session through the real GameSessionManager instance.
  const simulatedStatus = {
    phase: 'running',
    gameId: 'local:bench-1',
    gameName: 'Benchmark Title 1',
    provider: 'local',
    requestedAt: Date.now() - 2_000,
    startedAt: Date.now() - 1_000,
    detectedAt: Date.now()
  }
  capturedSessionManager.status = simulatedStatus
  capturedSessionManager.emit('updated', capturedSessionManager.getStatus())

  if (args.mode === 'hidden') {
    mainWindow.hide()
  } else {
    mainWindow.blur()
  }

  // Wait 3 s for performance mode / hibernation / cache release to settle before 60 s sampling.
  await wait(3_000)

  // Prime CPU counters (first call returns 0).
  process.getCPUUsage()
  app.getAppMetrics()
  await wait(1_000)

  const samples = []
  const startedAt = Date.now()
  for (let i = 0; i < args.duration; i++) {
    const mainCpu = process.getCPUUsage()
    const metrics = app.getAppMetrics()
    let totalCpuPct = 0
    let totalWakeups = 0
    let totalMemKb = 0
    const byType = {}
    for (const m of metrics) {
      const cpuPct = m.cpu?.percentCPUUsage ?? 0
      const wakeups = m.cpu?.idleWakeupsPerSecond ?? 0
      const memKb = m.memory?.workingSetSize ?? 0
      totalCpuPct += cpuPct
      totalWakeups += wakeups
      totalMemKb += memKb
      const bucket = byType[m.type] ?? { cpuPct: 0, wakeups: 0, memKb: 0, count: 0 }
      bucket.cpuPct += cpuPct
      bucket.wakeups += wakeups
      bucket.memKb += memKb
      bucket.count += 1
      byType[m.type] = bucket
    }
    samples.push({
      t: i + 1,
      mainCpuPct: mainCpu.percentCPUUsage,
      mainWakeups: mainCpu.idleWakeupsPerSecond,
      totalCpuPct,
      totalWakeups,
      totalMemMb: totalMemKb / 1024,
      browserMemMb: (byType.Browser?.memKb ?? 0) / 1024,
      tabCpuPct: byType.Tab?.cpuPct ?? 0,
      tabWakeups: byType.Tab?.wakeups ?? 0,
      tabMemMb: (byType.Tab?.memKb ?? 0) / 1024,
      gpuCpuPct: byType.GPU?.cpuPct ?? 0,
      gpuWakeups: byType.GPU?.wakeups ?? 0,
      gpuMemMb: (byType.GPU?.memKb ?? 0) / 1024,
      utilityCpuPct: byType.Utility?.cpuPct ?? 0,
      utilityMemMb: (byType.Utility?.memKb ?? 0) / 1024,
      processCount: metrics.length
    })
    if (i < args.duration - 1) await wait(1_000)
  }

  const postRendererState = await mainWindow.webContents.executeJavaScript(`({
    imgs: document.querySelectorAll('img').length,
    perfAttr: document.documentElement.dataset.orbitPerformance ?? null,
    hibernated: Boolean(document.querySelector('[data-orbit-renderer-hibernated]')),
    hidden: document.hidden,
    focused: document.hasFocus()
  })`).catch((err) => ({ error: String(err) }))

  const summary = {
    label: args.label,
    mode: args.mode,
    durationSeconds: args.duration,
    elapsedMs: Date.now() - startedAt,
    electron: process.versions.electron,
    platform: process.platform,
    arch: process.arch,
    preRendererState,
    postRendererState,
    metrics: {
      totalCpuPct: stats(samples.map((s) => s.totalCpuPct)),
      mainCpuPct: stats(samples.map((s) => s.mainCpuPct)),
      tabCpuPct: stats(samples.map((s) => s.tabCpuPct)),
      gpuCpuPct: stats(samples.map((s) => s.gpuCpuPct)),
      totalWakeups: stats(samples.map((s) => s.totalWakeups)),
      mainWakeups: stats(samples.map((s) => s.mainWakeups)),
      tabWakeups: stats(samples.map((s) => s.tabWakeups)),
      gpuWakeups: stats(samples.map((s) => s.gpuWakeups)),
      totalMemMb: stats(samples.map((s) => s.totalMemMb)),
      browserMemMb: stats(samples.map((s) => s.browserMemMb)),
      tabMemMb: stats(samples.map((s) => s.tabMemMb)),
      gpuMemMb: stats(samples.map((s) => s.gpuMemMb)),
      processCount: stats(samples.map((s) => s.processCount))
    }
  }

  if (args.out) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true })
    fs.writeFileSync(args.out, JSON.stringify({ summary, samples }, null, 2))
  }
  console.log('BENCH_SUMMARY_JSON=' + JSON.stringify(summary))

  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  } catch {
    // ignore
  }
  app.exit(0)
}

runBenchmark().catch((err) => {
  console.error('[bench] failed:', err)
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  } catch {
    // ignore
  }
  app.exit(1)
})
