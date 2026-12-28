import type { NativeControllerInputSnapshot, NavigationAxisValue } from './steamController'

export type NintendoDevice = 'pro' | 'joy-con' | 'licensed'

export function nintendoDeviceFromPath(path: string): NintendoDevice | undefined {
  const bluetooth = /#\{00001124-0000-1000-8000-00805f9b34fb\}_vid&[0-9a-f]{4}([0-9a-f]{4})_pid&([0-9a-f]{4})\b/i.exec(path)
  const match = bluetooth ?? /#vid_([0-9a-f]{4})&pid_([0-9a-f]{4})\b/i.exec(path)
  if (!match) return
  const vendor = match[1].toLowerCase()
  const product = match[2].toLowerCase()
  if (bluetooth && vendor === '0000' && product === '0000') return 'licensed'
  if (vendor !== '057e') return
  if (product === '2006' || product === '2007') return 'joy-con'
  if (product === '2009' || product === '200e') return 'pro'
  return undefined
}

export function isLicensedNintendoProduct(name: string): boolean {
  return /^(Lic Pro Controller|Nintendo Wireless Gamepad|Wireless Gamepad)$/i.test(name)
}

export function isLicensedNintendoGamepad(id: string): boolean {
  const match = /^(.+?) \((?:STANDARD GAMEPAD )?Vendor: 0000 Product: 0000\)$/i.exec(id)
  return !!match && isLicensedNintendoProduct(match[1])
}

export interface NintendoState {
  buttons: number
  leftTrigger: number
  rightTrigger: number
  capture: boolean
  x: number
  y: number
  rightX: number
  rightY: number
  threshold: number
}

const hats = [1, 9, 8, 10, 2, 6, 4, 5]

/** Keep centered, down-positive stick deltas until the media axis has been chosen. */
export function decodeNintendoReport(data: Uint8Array, device: NintendoDevice = 'pro'): NintendoState | undefined {
  const simple = data[0] === 0x3f
  if (!simple && data[0] !== 0x30 && data[0] !== 0x31 && data[0] !== 0x21) return
  if (data.length < 12) return
  const system = data[simple ? 2 : 4]
  let buttons = 0
  if (system & 1) buttons |= 0x20
  if (system & 2) buttons |= 0x10
  if (system & (simple ? 4 : 8)) buttons |= 0x40
  if (system & (simple ? 8 : 4)) buttons |= 0x80
  if (system & 0x10) buttons |= 0x400
  const state = {
    buttons, leftTrigger: 0, rightTrigger: 0, capture: !!(system & 0x20),
    x: 0, y: 0, rightX: 0, rightY: 0, threshold: simple ? 0x4000 : 700
  }
  if (simple && device === 'joy-con') return state

  const face = data[simple ? 1 : 3]
  if (face & (simple ? 2 : 8)) buttons |= 0x1000
  if (face & (simple ? 1 : 4)) buttons |= 0x2000
  if (face & (simple ? 8 : 2)) buttons |= 0x4000
  if (face & (simple ? 4 : 1)) buttons |= 0x8000
  if (simple) {
    if (face & 0x10) buttons |= 0x100
    if (face & 0x20) buttons |= 0x200
    state.leftTrigger = face & 0x40 ? 255 : 0
    state.rightTrigger = (face | system) & 0x80 ? 255 : 0
    buttons |= hats[data[3]] ?? 0
    const axis = (i: number) => (data[i] | (data[i + 1] << 8)) - 0x8000
    state.x = axis(4)
    state.y = axis(6)
    state.rightX = axis(8)
    state.rightY = axis(10)
  } else {
    const left = data[5]
    if (left & 2) buttons |= 1
    if (left & 1) buttons |= 2
    if (left & 8) buttons |= 4
    if (left & 4) buttons |= 8
    if (left & 0x40) buttons |= 0x100
    if (face & 0x40) buttons |= 0x200
    state.leftTrigger = left & 0x80 ? 255 : 0
    state.rightTrigger = face & 0x80 ? 255 : 0
    const x = (i: number) => (data[i] | ((data[i + 1] & 15) << 8)) - 2048
    const y = (i: number) => 2048 - ((data[i + 1] >> 4) | (data[i + 2] << 4))
    state.x = x(6)
    state.y = y(6)
    state.rightX = x(9)
    state.rightY = y(9)
  }
  state.buttons = buttons
  return state
}

export function nintendoReading({ buttons, leftTrigger, rightTrigger }: NintendoState) {
  return { buttons, leftTrigger, rightTrigger }
}

// XInput masks in STANDARD_GAMEPAD_BUTTON order, with digital triggers inserted separately.
const navigationMasks = [
  0x1000, 0x2000, 0x4000, 0x8000, 0x100, 0x200, 0, 0, 0x20, 0x10, 0x40, 0x80, 1, 2, 4, 8, 0x400
]

export function nintendoSnapshot(state?: NintendoState): NativeControllerInputSnapshot {
  let buttons = 0
  if (state) {
    navigationMasks.forEach((mask, index) => {
      if (state.buttons & mask) buttons |= 1 << index
    })
    if (state.leftTrigger) buttons |= 1 << 6
    if (state.rightTrigger) buttons |= 1 << 7
  }
  const axis = (delta: number): NavigationAxisValue =>
    !state || Math.abs(delta) < state.threshold ? 0 : delta < 0 ? -1 : 1
  return {
    family: 'nintendo', id: 'nintendo-switch', connected: !!state, buttons,
    axisX: axis(state?.x ?? 0), axisY: axis(state?.y ?? 0)
  }
}

export function nintendoMediaMask(state: NintendoState): number {
  const { x, y, threshold } = state
  let mask = state.buttons & 0xf31f
  if (state.leftTrigger) mask |= 0x10000
  if (state.rightTrigger) mask |= 0x20000
  if (Math.max(Math.abs(x), Math.abs(y)) >= threshold) {
    mask |= Math.abs(x) > Math.abs(y) ? (x < 0 ? 4 : 8) : (y < 0 ? 1 : 2)
  }
  return mask
}
