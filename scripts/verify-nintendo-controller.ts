import assert from 'node:assert/strict'
import koffi from 'koffi'
import { readFileSync } from 'node:fs'
import { setImmediate as turn } from 'node:timers/promises'
import {
  decodeNintendoReport, isLicensedNintendoProduct, nintendoDeviceFromPath,
  nintendoMediaMask, nintendoReading, nintendoSnapshot
} from '../src/shared/nintendoController.ts'
import {
  nativeControllerButtonPressed, DISCONNECTED_STEAM_CONTROLLER_SNAPSHOT,
  STANDARD_GAMEPAD_BUTTON as button
} from '../src/shared/steamController.ts'
import { IPC } from '../src/shared/ipc.ts'
import {
  NintendoHidReader, windowsNintendoHidApi, type NintendoHidPort
} from '../src/main/nintendoHidReader.ts'
import { NativeHardwareControl } from '../src/main/nativeHardwareControl.ts'
import { NintendoControllerInputService } from '../src/main/nintendoControllerInput.ts'
import { MediaControllerBridge } from '../src/main/mediaControllerBridge.ts'
import {
  CONTROLLER_BUTTON_LABELS, detectControllerFamily, gamepadButtonIndex,
  NativeControllerStates, nativeInputActive
} from '../src/renderer/src/lib/controllerProfile.ts'
import { shouldUseOrbitKeyboard } from '../src/renderer/src/lib/gamepadKeyboard.ts'

const path = String.raw`\\?\HID#{00001124-0000-1000-8000-00805f9b34fb}_VID&00020000_PID&0000#a&326a4814&0&0000#{4d1e55b2-f16f-11cf-88cb-001111000030}`
const usb = String.raw`\\?\HID#VID_057E&PID_2009#1`
const proId = 'Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)'
const generic = 'Wireless Gamepad (Vendor: 0000 Product: 0000)'
assert.equal(nintendoDeviceFromPath(path), 'licensed')
for (const pid of ['2009', '2006', '2007', '200E']) {
  const kind = ['2006', '2007'].includes(pid) ? 'joy-con' : 'pro'
  assert.equal(nintendoDeviceFromPath(usb.replace('2009', pid)), kind)
  assert.equal(nintendoDeviceFromPath(path.replace('00020000_PID&0000', '0002057E_PID&' + pid)), kind)
}
for (const ids of ['0000&PID_0000', '054C&PID_0CE6', '045E&PID_028E', '057E&PID_2069']) {
  assert.equal(nintendoDeviceFromPath(usb.replace('057E&PID_2009', ids)), undefined)
}
assert.equal(detectControllerFamily(proId), 'nintendo')
for (const name of ['Lic Pro Controller', 'Nintendo Wireless Gamepad', 'Wireless Gamepad']) {
  assert.ok(isLicensedNintendoProduct(name))
  assert.equal(detectControllerFamily(generic.replace('Wireless Gamepad', name)), 'nintendo')
}
assert.equal(detectControllerFamily(generic.replace('Wireless', 'Other')), 'xbox')
assert.equal(detectControllerFamily(generic.replace('Product: 0000', 'Product: 0001')), 'xbox')

function simple(face = 0, system = 0, hat = 8): Buffer {
  return Buffer.from([0x3f, face, system, hat, 0, 128, 0, 128, 0, 128, 0, 128])
}
function full(face = 0, system = 0, left = 0): Buffer {
  return Buffer.from([0x30, 0, 0, face, system, left, 0, 8, 128, 0, 8, 128])
}
const decode = (report: Uint8Array) => {
  const state = decodeNintendoReport(report)
  assert.ok(state)
  return state
}
const idle = decode(simple())
const sample = Buffer.alloc(362)
for (const hex of ['3F000008B07D2F88207F6F8400', '3F000008C07D3F88007F6F8400']) {
  Buffer.from(hex, 'hex').copy(sample)
  for (const data of [sample, sample.subarray(0, 13)]) {
    assert.deepEqual(nintendoReading(decode(data)), nintendoReading(idle))
    assert.deepEqual(nintendoSnapshot(decode(data)), nintendoSnapshot(idle))
    assert.equal(nintendoMediaMask(decode(data)), 0)
  }
}
for (const id of [0x3f, 0x30, 0x31, 0x21]) {
  for (let size = 0; size < 12; size++) {
    assert.equal(decodeNintendoReport(Buffer.alloc(size, id)), undefined)
  }
  if (id !== 0x3f) {
    const report = full(8, 16)
    report[0] = id
    assert.equal(decode(report).buttons, 0x1400)
  }
}
assert.equal(decodeNintendoReport(Buffer.alloc(362, 0xff)), undefined)
const cases: [string, number, Buffer, Buffer][] = [
  ['HOME', 0x400, simple(0, 16), full(0, 16)],
  ['A', 0x1000, simple(2), full(8)], ['B', 0x2000, simple(1), full(4)],
  ['X', 0x4000, simple(8), full(2)], ['Y', 0x8000, simple(4), full(1)],
  ['L', 0x100, simple(16), full(0, 0, 64)], ['R', 0x200, simple(32), full(64)],
  ['ZL', 0x10000, simple(64), full(0, 0, 128)], ['ZR', 0x20000, simple(128), full(128)],
  ['−', 0x20, simple(0, 1), full(0, 1)], ['+', 0x10, simple(0, 2), full(0, 2)],
  ['LS', 0x40, simple(0, 4), full(0, 8)], ['RS', 0x80, simple(0, 8), full(0, 4)]
]
for (const [label, mask, basic, extended] of cases) {
  for (const report of [basic, extended]) {
    const state = decode(report)
    assert.deepEqual(nintendoReading(state), {
      buttons: mask & 0xffff, leftTrigger: mask === 0x10000 ? 255 : 0,
      rightTrigger: mask === 0x20000 ? 255 : 0
    }, label)
    const role = Object.entries(CONTROLLER_BUTTON_LABELS.nintendo).find(([, name]) => name === label)![0]
    assert.equal(nintendoSnapshot(state).buttons, 1 << button[role as keyof typeof button], label)
    assert.equal(nintendoMediaMask(state), mask & 0x3f31f, label)
  }
}
for (const report of [simple(0x80), simple(0, 0x80), simple(0x80, 0x80)]) {
  for (const kind of ['pro', 'licensed'] as const) {
    assert.deepEqual(decodeNintendoReport(report, kind), { ...idle, rightTrigger: 255 }, 'ZR only')
  }
  assert.deepEqual(decodeNintendoReport(report, 'joy-con'), idle)
}
for (const data of [simple(0, 32), full(0, 32)]) {
  assert.ok(decode(data).capture)
  assert.deepEqual(nintendoSnapshot(decode(data)), nintendoSnapshot(idle))
  assert.equal(nintendoMediaMask(decode(data)), 0)
  assert.deepEqual(nintendoReading(decode(data)), nintendoReading(idle))
}
assert.deepEqual(decodeNintendoReport(simple(255, 16, 0), 'joy-con'), decode(simple(0, 16)))
assert.deepEqual(decodeNintendoReport(full(8), 'joy-con'), decode(full(8)))
for (const [hat, mask] of [1, 9, 8, 10, 2, 6, 4, 5, 0, 0].entries()) {
  const bits = [2, 6, 4, 5, 1, 9, 8, 10, 0, 0][hat]
  for (const report of [simple(0, 0, hat), full(0, 0, bits)]) {
    assert.equal(decode(report).buttons, mask)
    assert.equal(nintendoSnapshot(decode(report)).buttons, mask << 12)
  }
}
for (const threshold of [700, 0x4000]) {
  for (const delta of [threshold - 1, threshold, threshold + 1]) {
    for (const sign of [-1, 1]) {
      for (const vertical of [false, true]) {
        const report = threshold === 700 ? full() : simple()
        const x = vertical ? 0 : sign * delta
        const y = vertical ? sign * delta : 0
        if (threshold === 700) {
          report.writeUIntLE((2048 + x) + ((2048 - y) << 12), 6, 3)
        } else {
          report.writeUInt16LE(32768 + x, 4)
          report.writeUInt16LE(32768 + y, 6)
        }
        const state = decode(report)
        const expected = delta < threshold ? 0 : sign
        assert.equal(nintendoSnapshot(state).axisX, vertical ? 0 : expected)
        assert.equal(nintendoSnapshot(state).axisY, vertical ? expected : 0)
        assert.equal(nintendoMediaMask(state), !expected ? 0 : vertical ? sign < 0 ? 1 : 2 : sign < 0 ? 4 : 8)
      }
    }
  }
}
assert.equal(nintendoMediaMask({ ...idle, x: 23000, y: -22000 }), 8)
assert.equal(nintendoMediaMask({ ...idle, x: 22000, y: -23000 }), 1)
console.log('HID identity, real idle reports, buttons, axes and report bounds passed')

const events: string[] = []
let queue: (Buffer | Error)[] = []
let paths = [path]
let opens = 0
let finishWait: (() => void) | undefined
let pauseWait = false
function port(): NintendoHidPort {
  return {
    usagePage: 1, usage: 5, product: 'Wireless Gamepad', pending: false,
    read() {
      const item = queue.shift()
      Object.assign(this, { pending: !item })
      if (item instanceof Error) throw item
      return item ?? null
    },
    cancel() { events.push('cancel') },
    async wait() {
      events.push('wait')
      if (pauseWait) await new Promise<void>((resolve) => { finishWait = resolve })
    },
    close() { events.push('close') },
    free() { events.push('free') }
  }
}
const api = { async list() { return paths }, async open() { opens++; return port() } }
assert.deepEqual(Object.keys(port()).sort(), ['cancel', 'close', 'free', 'pending', 'product', 'read', 'usage', 'usagePage', 'wait'])
const source = readFileSync(new URL('../src/main/nintendoHidReader.ts', import.meta.url), 'utf8')
assert.doesNotMatch(source, /WriteFile|SetOutputReport|SetFeature|GENERIC_WRITE|hookWindowMessage|RegisterRawInputDevices/i)
assert.match(source, /create, path, 0x80000000, 3, null, 3, 0x40000000, null/)
for (const invalid of [{ usagePage: 2 }, { usage: 4 }, { product: 'Another pad' }]) {
  let attempts = 0
  const reader = new NintendoHidReader({
    ...api, async open() { attempts++; return { ...port(), ...invalid } }
  })
  for (const now of [0, 2000, 4000]) {
    reader.poll(now)
    await reader.discovery
    assert.deepEqual(reader.poll(now + 1), [])
  }
  assert.equal(attempts, 1, 'rejected identity must not be reopened while present')
  paths = []
  reader.poll(6000)
  await reader.discovery
  paths = [path]
  reader.poll(8000)
  await reader.discovery
  assert.equal(attempts, 2, 'recheck identity after reconnect')
  reader.dispose()
}
let attempts = 0
const retry = new NintendoHidReader({
  ...api, async open() {
    if (++attempts === 1) throw new Error('simulated sharing violation')
    return port()
  }
})
const warn = console.warn
const openWarnings: unknown[] = []
try {
  console.warn = (...args) => openWarnings.push(args)
  retry.poll(0)
  await retry.discovery
} finally { console.warn = warn }
assert.equal(openWarnings.length, 1)
assert.equal(retry.poll(1999).length, 0)
retry.poll(2000)
await retry.discovery
assert.equal(retry.poll(2001).length, 1, 'retry failed opens on the next scan')
assert.equal(attempts, 2)
retry.dispose()
await turn()
console.log('Rejected identities: 1 open in 3 scans, 2 after reconnect. Transient open retried.')
events.length = 0
const reader = new NintendoHidReader(api)
reader.poll(0)
await turn()
assert.equal(reader.poll(1)[0].state, undefined)
queue = [simple(1), simple(2), simple(0, 16)]
assert.equal(reader.poll(2)[0].state?.buttons, 0x400)
assert.equal(reader.poll(1300)[0].state?.buttons, 0x400, 'no report is not a release')
queue = [...Array(32).fill(simple(1)), simple(2)]
assert.equal(reader.poll(1301)[0].state?.buttons, 0x2000)
assert.equal(queue.length, 1)
assert.equal(reader.poll(1302)[0].state?.buttons, 0x1000)
const warnings: unknown[] = []
const previousWarn = console.warn
try {
  console.warn = (...args) => warnings.push(args)
  for (const now of [1400, 3400]) {
    queue = [new Error('test disconnect')]
    assert.equal(reader.poll(now).length, 0)
    assert.deepEqual(events.slice(-2), ['close', 'free'])
    assert.equal(reader.poll(now + 599).length, 0)
    reader.poll(now + 600)
    await turn()
    assert.equal(reader.poll(now + 601).length, 1)
  }
} finally { console.warn = previousWarn }
assert.equal(warnings.length, 1)
assert.equal(opens, 3)
paths = []
reader.poll(6000)
await turn()
assert.equal(reader.poll(6001).length, 0)
assert.deepEqual(events.slice(-4), ['cancel', 'wait', 'close', 'free'])
paths = Array.from({ length: 10 }, (_, i) => usb + i)
reader.poll(8000)
await turn()
assert.equal(reader.poll(8001).length, 8)
reader.dispose()
await turn()
paths = [usb, path]
const licensed = new NintendoHidReader(api, true)
licensed.poll(0)
await turn()
assert.deepEqual(licensed.poll(10).map((pad) => pad.path), [path])
events.length = 0
pauseWait = true
licensed.dispose()
assert.deepEqual(events, ['cancel', 'wait'])
finishWait!()
await turn()
assert.deepEqual(events, ['cancel', 'wait', 'close', 'free'])
pauseWait = false
events.length = 0
let finishOpen: ((value: NintendoHidPort) => void) | undefined
const opening = new NintendoHidReader({
  async list() { return [path] },
  open() { return new Promise<NintendoHidPort>((resolve) => { finishOpen = resolve }) }
})
opening.poll(0)
const discovery = opening.discovery
await turn()
assert.ok(finishOpen)
opening.dispose()
assert.deepEqual(events, [])
finishOpen(port())
assert.equal(await discovery, true)
assert.deepEqual(events, ['close', 'free'])
assert.equal(opening['devices'].size, 0, 'a late open must not register after disposal')
console.log('Alternate ZR and disposal during pending open passed')
console.log('Pending reads, bounded drain, retry, disconnect and ordered teardown passed')

const home = decode(simple(0, 16))
const a = decode(simple(2))
const b = decode(simple(1))
let devices = [{ path, kind: 'licensed', state: idle }]
let closed = 0
const fake = { poll: () => devices, dispose() { closed++ } }
const settings = { hardwareControlEnabled: true, hardwareControlHoldSeconds: 1, hardwareControlButton: 'guide' }
const monitor = new NativeHardwareControl({} as never, settings as never)
const control = monitor as unknown as { poll(now: number): void }
Object.assign(monitor, { nintendo: fake, nextEnumeration: Infinity })
let triggers = 0
monitor.on('trigger', () => triggers++)
const hold = (start: number, end: number, state: typeof idle) => {
  devices = [{ path, kind: 'licensed', state }]
  for (let now = start; now <= end; now += 100) control.poll(now)
}
hold(0, 0, idle)
assert.equal(monitor.getStatus().connectedControllers, 1)
hold(100, 1000, home)
assert.equal(triggers, 0)
hold(1100, 1100, home)
assert.equal(triggers, 1)
hold(1200, 2300, home)
assert.equal(triggers, 1)
hold(2400, 2400, idle)
hold(2500, 2700, home)
hold(2800, 3000, idle)
assert.equal(triggers, 1, 'short tap')
hold(3100, 3700, home)
devices = []
control.poll(3800)
assert.equal(monitor.getStatus().connectedControllers, 0)
hold(3900, 5100, home)
assert.equal(triggers, 1, 'disconnect cancels hold and reconnect must rearm')
let xinput = 0
Object.assign(monitor, {
  nintendo: { ...fake, poll() { throw new Error('injected reader failure') } },
  getState(index: number, buffer: Buffer) {
    buffer.writeUInt16LE(xinput, 4)
    return index === 0 ? 0 : 1
  }
})
try {
  console.warn = (...args) => warnings.push(args)
  control.poll(5200)
  xinput = 0x400
  for (let now = 5300; now <= 6400; now += 100) control.poll(now)
} finally { console.warn = previousWarn }
assert.equal(warnings.length, 2)
assert.equal(monitor.getStatus().connectedControllers, 1)
assert.equal(triggers, 2, 'XInput survives Nintendo reader failure')
monitor.dispose()
assert.equal(closed, 1)
console.log('Hardware shortcut hold, tap, disconnect and XInput isolation passed')

const standard = { id: proId, mapping: 'standard' } as const
for (const [role, printed] of [[button.south, 1], [button.east, 0], [button.west, 3], [button.north, 2]]) {
  assert.equal(gamepadButtonIndex(standard, role), printed, 'Chromium Nintendo face button')
  assert.equal(gamepadButtonIndex({ id: generic, mapping: '' }, role), role)
  assert.equal(gamepadButtonIndex({ id: 'Xbox', mapping: 'standard' }, role), role)
}
assert.equal(gamepadButtonIndex(standard, button.menu), button.menu)
assert.ok(shouldUseOrbitKeyboard('nintendo'))
const states = new NativeControllerStates()
assert.ok(states.acceptsGamepad(generic))
const steam = { ...DISCONNECTED_STEAM_CONTROLLER_SNAPSHOT, connected: true, buttons: 1 << button.menu }
states.update(steam)
const sent: ReturnType<typeof nintendoSnapshot>[] = []
let focused = true
const win = {
  isDestroyed: () => false, isFocused: () => focused, off() {},
  webContents: { isDestroyed: () => false, send(channel: string, state: ReturnType<typeof nintendoSnapshot>) {
    assert.equal(channel, IPC.controllerInputState)
    sent.push(state)
    states.update(state)
  } }
}
const service = new NintendoControllerInputService(win as never)
const navigation = service as unknown as { poll(): void }
Object.assign(service, { started: true, reader: fake })
devices = [{ path: usb, kind: 'pro', state: b }]
navigation.poll()
assert.equal(sent.length, 0)
devices.push({ path, kind: 'licensed', state: a })
navigation.poll()
navigation.poll()
assert.equal(sent.length, 1, 'publish only changes')
assert.equal(sent[0].id, 'nintendo-switch')
assert.equal(sent[0].family, 'nintendo')
assert.equal(states.acceptsGamepad(generic), false)
assert.ok(states.acceptsGamepad(proId))
assert.ok(states.acceptsGamepad('Generic (Vendor: 0000 Product: 0000)'))
const pressed = (index: number) => states.connected.some((pad) => nativeControllerButtonPressed(pad, index))
assert.ok(pressed(button.south) && !pressed(button.east) && pressed(button.menu))
devices[1].state = b
navigation.poll()
assert.ok(!pressed(button.south) && pressed(button.east) && pressed(button.menu))
states.update(DISCONNECTED_STEAM_CONTROLLER_SNAPSHOT)
assert.ok(pressed(button.east) && !pressed(button.menu))
assert.ok(states.connected.some(nativeInputActive))
service.setPaused(true)
assert.ok(states.acceptsGamepad(generic))
assert.equal(sent.at(-1)?.connected, false)
assert.equal(closed, 2)
Object.assign(service, { reader: fake })
service.setPaused(false)
assert.ok(pressed(button.east))
focused = false
navigation.poll()
assert.equal(closed, 3)
assert.equal(states.connected.length, 0)
service.dispose()
console.log('Chromium and native letters, focus/pause, deduplication and simultaneous Steam input passed')

const bridge = new MediaControllerBridge()
Object.assign(bridge, { nintendo: fake })
const media = bridge as unknown as {
  startInputTimer(handlers: object): void
  mask: number
  backHoldTimer: unknown
  setSourceMask(source: string, mask: number): void
}
const calls: string[] = []
let tick!: () => void
const interval = globalThis.setInterval
try {
  globalThis.setInterval = ((fn: () => void, delay: number) => {
    assert.equal(delay, 32)
    tick = fn
    return null
  }) as unknown as typeof setInterval
  media.startInputTimer({
    back: () => calls.push('back'), backHold: () => calls.push('hold'),
    confirm: () => calls.push('confirm'), direction: (key: string) => calls.push(key),
    search: () => calls.push('search'), playPause: () => calls.push('play')
  })
} finally { globalThis.setInterval = interval }
devices = [{ path, kind: 'licensed', state: { ...a, x: -18000, y: 20000 } }]
media.setSourceMask('xinput', 0x4000)
media.setSourceMask('dualsense', 0x8000)
tick()
assert.equal(media.mask, 0xd002)
assert.deepEqual(calls, ['down', 'confirm', 'play', 'search'])
devices[0].state = b
devices.push({ path: usb, kind: 'pro', state: idle })
tick()
assert.ok(media.backHoldTimer)
devices.shift()
tick()
assert.equal(media.backHoldTimer, null)
assert.ok(!calls.includes('back'))
devices[0].state = b
tick()
devices[0].state = idle
tick()
assert.equal(calls.filter((action) => action === 'back').length, 1)
bridge.dispose()
assert.equal(closed, 4)
console.log('Media bridge masks, real release and disappearing Back source passed')

// Exercise the real start/stop path without starting PowerShell or using host HID.
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const originalPoll = NintendoHidReader.prototype.poll
try {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  NintendoHidReader.prototype.poll = function (now) {
    Object.assign(this, { api })
    return originalPoll.call(this, now)
  }
  for (const connected of [false, true]) {
    paths = connected ? [path] : []
    const startup = new MediaControllerBridge()
    const stopped: string[] = []
    Object.assign(startup, {
      async startMonitor(source: string) {
        const key = source === 'xinput' ? 'xinputChild' : 'dualSenseChild'
        Object.assign(startup, { [key]: { kill() { stopped.push(source) } } })
        return false
      }
    })
    const resources = startup as unknown as {
      inputTimer: unknown, nintendo?: NintendoHidReader, xinputChild: unknown, dualSenseChild: unknown
    }
    try {
      const available = await startup.start({} as never)
      assert.equal(available, connected, 'failed monitors require an open Nintendo controller')
      assert.equal(!!resources.inputTimer, connected)
      assert.equal(!!resources.nintendo, connected)
      if (!connected) {
        assert.equal(resources.xinputChild, null)
        assert.equal(resources.dualSenseChild, null)
        assert.deepEqual(stopped.sort(), ['dualsense', 'xinput'])
      }
    } finally { startup.dispose() }
  }
} finally {
  Object.defineProperty(process, 'platform', platform)
  NintendoHidReader.prototype.poll = originalPoll
}
console.log('Both monitors failed: no Nintendo => unavailable and closed, open Nintendo => active')

// Simulate 68 Hz at 16 ms intervals. Include the stable Koffi buffer copy,
// decoding and navigation conversion, excluding the OS driver and IPC.
const memory = koffi.alloc('uint8_t', sample.length)
let remaining = 0
let decoded = 0
const replay = new NintendoHidReader({
  async list() { return [path] },
  async open() {
    return {
      ...port(),
      read() {
        if (!remaining) return null
        remaining--
        decoded++
        return koffi.decode(memory, 'uint8_t', sample.length)
      }
    }
  }
})
try {
  koffi.encode(memory, 'uint8_t', sample, sample.length)
  replay.poll(0)
  await replay.discovery
  const times = []
  for (let i = 1; i <= 10_000; i++) {
    remaining = Math.floor(i * 16 * 68 / 1000) - decoded
    const start = performance.now()
    const [device] = replay.poll(i * 16)
    const snapshot = nintendoSnapshot(device.state)
    times.push(performance.now() - start)
    assert.ok(snapshot.connected)
    assert.equal(remaining, 0)
    if (replay.discovery) await replay.discovery
  }
  assert.equal(decoded, 10880)
  times.sort((a, b) => a - b)
  console.log(`Simulated 68 Hz, 362 bytes: ${decoded} reports, ${times.length} polls, ` +
    `median=${times[5000].toFixed(4)} p99=${times[9900].toFixed(4)} max=${times.at(-1)!.toFixed(4)} ms (no driver or IPC)`)
} finally {
  replay.dispose()
  koffi.free(memory)
}

if (process.platform === 'win32') {
  const real = windowsNintendoHidApi()
  const present = await real.list()
  const smoke = new NintendoHidReader(real)
  smoke.poll()
  assert.equal(await smoke.discovery, true)
  const count = smoke.poll().length
  smoke.dispose()
  console.log(`Win32 HID smoke: ${present.length} interfaces, ${count} Nintendo controllers`)
} else {
  console.log(`Win32 HID smoke skipped on ${process.platform}`)
}
