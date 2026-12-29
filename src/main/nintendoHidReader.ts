import { createRequire } from 'node:module'
import {
  decodeNintendoReport, isLicensedNintendoProduct, nintendoDeviceFromPath,
  type NintendoDevice, type NintendoState
} from '../shared/nintendoController'

export interface NintendoHidPort {
  usagePage: number
  usage: number
  product: string
  // null means the outstanding read has not completed yet.
  readonly pending: boolean
  read(): Uint8Array | null
  cancel(): void
  wait(): Promise<void>
  close(): void
  free(): void
}

export interface NintendoHidApi {
  list(): Promise<string[]>
  open(path: string, device: NintendoDevice): Promise<NintendoHidPort>
}

interface Device {
  path: string
  kind: NintendoDevice
  state?: NintendoState
}
interface Connection extends Device {
  port: NintendoHidPort
}

const warnings = new Set<string>()
export function warnNintendo(error: unknown): void {
  const message = String(error)
  if (warnings.has(message)) return
  warnings.add(message)
  console.warn('[nintendo-hid]', message)
}

async function release(port: NintendoHidPort): Promise<void> {
  if (port.pending) {
    try { port.cancel() } catch (error) { warnNintendo(error) }
    // A failed cancel can also mean completion won the race. Never free early.
    await port.wait()
  }
  port.close()
  port.free()
}

export class NintendoHidReader {
  private api?: NintendoHidApi
  private readonly licensedOnly: boolean
  private readonly devices = new Map<string, Connection>()
  private readonly rejected = new Set<string>()
  private disposed = false
  private nextScan = 0
  private scanning?: Promise<boolean>

  get discovery(): Promise<boolean> | undefined {
    return this.scanning
  }

  constructor(api?: NintendoHidApi, licensedOnly = false) {
    this.api = api
    this.licensedOnly = licensedOnly
  }

  private remove(device: Connection): void {
    this.devices.delete(device.path)
    void release(device.port).catch(warnNintendo)
  }

  private async scan(): Promise<boolean> {
    const api = this.api ??= windowsNintendoHidApi()
    const paths = new Set(await api.list())
    for (const path of this.rejected) {
      if (!paths.has(path)) this.rejected.delete(path)
    }
    for (const device of this.devices.values()) {
      if (!paths.has(device.path)) this.remove(device)
    }
    for (const path of paths) {
      if (this.disposed || this.devices.size >= 8) break
      if (this.devices.has(path) || this.rejected.has(path)) continue
      const kind = nintendoDeviceFromPath(path)
      if (!kind || (this.licensedOnly && kind !== 'licensed')) continue
      try {
        const port = await api.open(path, kind)
        const rejected = kind === 'licensed' &&
          (port.usagePage !== 1 || port.usage !== 5 || !isLicensedNintendoProduct(port.product))
        if (this.disposed || rejected) {
          if (rejected && !this.disposed) this.rejected.add(path)
          await release(port)
          continue
        }
        this.devices.set(path, { path, kind, port })
      } catch (error) { warnNintendo(error) }
    }
    return true
  }

  poll(now = performance.now()): Device[] {
    if (this.disposed || (!this.api && process.platform !== 'win32')) return []
    if (!this.scanning && now >= this.nextScan) {
      this.nextScan = now + 2000
      this.scanning = this.scan().catch((error) => {
        warnNintendo(error)
        return false
      }).finally(() => { this.scanning = undefined })
    }
    const result: Device[] = []
    for (const device of this.devices.values()) {
      try {
        for (let i = 0; i < 32; i++) {
          const report = device.port.read()
          if (!report) break
          const state = decodeNintendoReport(report, device.kind)
          if (state) device.state = state
        }
        result.push({ path: device.path, kind: device.kind, state: device.state })
      } catch (error) {
        warnNintendo(error)
        this.remove(device)
      }
    }
    return result
  }

  dispose(): void {
    this.disposed = true
    this.rejected.clear()
    for (const device of this.devices.values()) this.remove(device)
  }
}

let windowsApi: NintendoHidApi | undefined
export function windowsNintendoHidApi(): NintendoHidApi {
  if (process.platform !== 'win32') throw new Error('Windows HID unavailable')
  if (windowsApi) return windowsApi
  const koffi: typeof import('koffi').default = createRequire(import.meta.url)('koffi')
  const kernel = koffi.load('kernel32.dll')
  const hid = koffi.load('hid.dll')
  const cm = koffi.load('cfgmgr32.dll')
  const listSize = cm.func('uint32_t __stdcall CM_Get_Device_Interface_List_SizeW(_Out_ uint32_t *, void *, void *, uint32_t)')
  const list = cm.func('uint32_t __stdcall CM_Get_Device_Interface_ListW(void *, void *, void *, uint32_t, uint32_t)')
  const create = kernel.func('intptr_t __stdcall CreateFileW(const char16_t *, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)')
  const preparsed = hid.func('uint8_t __stdcall HidD_GetPreparsedData(intptr_t, _Out_ void **)')
  const capsFor = hid.func('int32_t __stdcall HidP_GetCaps(void *, void *)')
  const freeData = hid.func('uint8_t __stdcall HidD_FreePreparsedData(void *)')
  const productFor = hid.func('uint8_t __stdcall HidD_GetProductString(intptr_t, void *, uint32_t)')
  const eventFor = kernel.func('intptr_t __stdcall CreateEventW(void *, int, int, void *)')
  const reset = kernel.func('int __stdcall ResetEvent(intptr_t)')
  const wait = kernel.func('uint32_t __stdcall WaitForSingleObject(intptr_t, uint32_t)')
  const cancel = kernel.func('int __stdcall CancelIoEx(intptr_t, void *)')
  const close = kernel.func('int __stdcall CloseHandle(intptr_t)')
  // NtReadFile returns NTSTATUS directly. No thread-local last error crosses the FFI.
  const read = koffi.load('ntdll.dll').func('int32_t __stdcall NtReadFile(intptr_t, intptr_t, void *, void *, void *, void *, uint32_t, void *, void *)')
  const pointerSize = koffi.sizeof('uintptr_t')
  const guid = Buffer.from('b2551e4d6ff1cf1188cb001111000030', 'hex')
  const background = (fn: typeof create, ...args: unknown[]): Promise<number | bigint> =>
    new Promise((resolve, reject) => {
      fn.async(...args, (error: unknown, value: number | bigint) => error ? reject(error) : resolve(value))
    })

  windowsApi = {
    async list() {
      const size = [0]
      if (await background(listSize, size, guid, null, 0) || size[0] > 4_194_304) {
        throw new Error('HID interface list size failed')
      }
      if (!size[0]) return []
      const buffer = Buffer.alloc(size[0] * 2)
      if (await background(list, guid, null, buffer, size[0], 0)) throw new Error('HID interface list failed')
      return buffer.toString('utf16le').split('\0').filter(Boolean)
    },
    async open(path, kind) {
      // GENERIC_READ, shared read/write, OPEN_EXISTING, FILE_FLAG_OVERLAPPED.
      const file = await background(create, path, 0x80000000, 3, null, 3, 0x40000000, null)
      if (BigInt(file) === -1n) throw new Error('HID open failed')
      let event: number | bigint = 0
      let status: unknown
      let buffer: unknown
      let byteOffset: unknown
      try {
        const data = [null]
        if (!await background(preparsed, file, data)) throw new Error('HID descriptor failed')
        const caps = Buffer.alloc(64)
        try {
          if (capsFor(data[0], caps) !== 0x110000) throw new Error('HID caps failed')
        } finally { freeData(data[0]) }
        const length = caps.readUInt16LE(4)
        if (length < 12) throw new Error('HID input too short')
        const name = Buffer.alloc(256)
        if (kind === 'licensed' && !await background(productFor, file, name, name.length)) {
          throw new Error('HID product failed')
        }
        event = eventFor(null, 1, 0, null)
        if (!event) throw new Error('HID event failed')
        // IO_STATUS_BLOCK is the two pointer-sized completion fields of OVERLAPPED.
        status = koffi.alloc('uintptr_t', 2)
        buffer = koffi.alloc('uint8_t', length)
        byteOffset = koffi.alloc('int64_t', 1)
        let pending = false
        return {
          usage: caps.readUInt16LE(0), usagePage: caps.readUInt16LE(2),
          product: name.toString('utf16le').split('\0')[0],
          get pending() { return pending },
          read() {
            let code = 0x103 // STATUS_PENDING
            if (!pending) {
              if (!reset(event)) throw new Error('HID event reset failed')
              code = read(file, event, null, null, status, buffer, length, byteOffset, null)
              pending = code === 0x103
            }
            if (pending) {
              const result = wait(event, 0)
              if (result === 258) return null // WAIT_TIMEOUT
              if (result !== 0) throw new Error('HID wait failed')
              pending = false
              code = koffi.decode(status, 'int32_t')
            }
            if (code !== 0) throw new Error(`HID read NTSTATUS ${code >>> 0}`)
            const bytes = Number(koffi.decode(status, pointerSize, 'uintptr_t'))
            if (!bytes || bytes > length) throw new Error('Invalid HID byte count')
            return koffi.decode(buffer, 'uint8_t', bytes)
          },
          cancel() { if (pending) cancel(file, null) },
          async wait() {
            if (pending && await background(wait, event, 0xffffffff) !== 0) throw new Error('HID cancellation wait failed')
          },
          close() { close(file); close(event) },
          free() { koffi.free(byteOffset); koffi.free(buffer); koffi.free(status) }
        }
      } catch (error) {
        close(file)
        if (event) close(event)
        if (byteOffset) koffi.free(byteOffset)
        if (buffer) koffi.free(buffer)
        if (status) koffi.free(status)
        throw error
      }
    }
  }
  return windowsApi
}
