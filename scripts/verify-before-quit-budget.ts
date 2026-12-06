// Guards the app-level EventEmitter limit against the number of before-quit hooks.
// mt3k.18 logged "MaxListenersExceededWarning: 21 before-quit listeners" at startup.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const mainDir = path.join(root, 'src', 'main')
const HEADROOM = 10

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return sourceFiles(full)
    return /\.(ts|tsx)$/.test(name) && !/\.test\./.test(name) ? [full] : []
  })
}

const registration = /app\.(on|once|addListener|prependListener|prependOnceListener)\(\s*'before-quit'/g
const registrations = sourceFiles(mainDir).reduce(
  (total, file) => total + (readFileSync(file, 'utf8').match(registration)?.length ?? 0),
  0
)

const indexSource = readFileSync(path.join(mainDir, 'index.ts'), 'utf8')
const constant = indexSource.match(/const APP_MAX_LISTENERS = (\d+)/)
const literal = indexSource.match(/app\.setMaxListeners\((\d+)\)/)
const limit = Number(constant?.[1] ?? literal?.[1])
assert.ok(Number.isFinite(limit), 'src/main/index.ts must call app.setMaxListeners with a numeric limit')

assert.ok(
  registrations + HEADROOM <= limit,
  `${registrations} before-quit registrations need app.setMaxListeners >= ${registrations + HEADROOM} (current ${limit})`
)
console.log(`before-quit budget: ${registrations} registrations, limit ${limit}, headroom ${limit - registrations}`)
