import koffi from 'koffi'

// AllowSetForegroundWindow(ASFW_ANY): lets the app the launcher is about to open come to the
// front. Without it Windows can leave a browser or Notepad window behind the launcher, which
// in a full-screen launcher looks like the button did nothing.
const ASFW_ANY = 0xffffffff

let allowSetForegroundWindow: ((processId: number) => number) | null | undefined

/** Returns whether Windows accepted the request; false elsewhere or when it was refused. */
export function allowForegroundHandoff(): boolean {
  if (process.platform !== 'win32') return false
  try {
    if (allowSetForegroundWindow === undefined) {
      allowSetForegroundWindow = koffi
        .load('user32.dll')
        .func('int __stdcall AllowSetForegroundWindow(uint32_t)') as (processId: number) => number
    }
    return allowSetForegroundWindow !== null && allowSetForegroundWindow(ASFW_ANY) !== 0
  } catch {
    allowSetForegroundWindow = null
    return false
  }
}
