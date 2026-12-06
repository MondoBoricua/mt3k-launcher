import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  amazonGamesInstallUri,
  amazonGamesPlayUri,
  amazonLibraryEnabledInSnapshot,
  amazonLibraryScanAllowed,
  decideAmazonLibraryActivation,
  normalizeAmazonGames
} from '../src/main/amazon/amazonGamesPolicy'
import {
  amazonInstallInfoDatabasePath,
  readAmazonInstallInfoRows
} from '../src/main/amazon/amazonInstallInfoDatabase'

/**
 * Verificación de la biblioteca de Amazon Games (sin abrir la app real):
 * 1. política pura (normalización de filas y decisiones del interruptor),
 * 2. una base SQLite de prueba creada aquí con el esquema real investigado
 *    (DbSet: Id, ProductTitle, InstallDirectory, Installed) leída por el
 *    lector de producción en modo solo lectura,
 * 3. el camino de base bloqueada (copia temporal) y la prueba de que la
 *    base original nunca cambia.
 */

function sha256Of(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

// ───────────────────────── 1. Interruptor (apagado por defecto) ─────────────────────────

// Apagado por defecto en todas las plataformas.
assert.equal(amazonLibraryScanAllowed({ enabled: undefined, platform: 'win32' }), false)
assert.equal(amazonLibraryScanAllowed({ enabled: false, platform: 'win32' }), false)
// Encendido solo en Windows.
assert.equal(amazonLibraryScanAllowed({ enabled: true, platform: 'win32' }), true)
assert.equal(amazonLibraryScanAllowed({ enabled: true, platform: 'darwin' }), false)
assert.equal(amazonLibraryScanAllowed({ enabled: true, platform: 'linux' }), false)
// El snapshot fuerza apagado fuera de Windows.
assert.equal(amazonLibraryEnabledInSnapshot(true, 'darwin'), false)
assert.equal(amazonLibraryEnabledInSnapshot(true, 'win32'), true)
assert.equal(amazonLibraryEnabledInSnapshot(false, 'win32'), false)
// El setter rechaza encenderlo fuera de Windows y acepta lo demás.
assert.equal(decideAmazonLibraryActivation(true, 'darwin'), 'reject-non-windows')
assert.equal(decideAmazonLibraryActivation(true, 'linux'), 'reject-non-windows')
assert.equal(decideAmazonLibraryActivation(false, 'darwin'), 'accept')
assert.equal(decideAmazonLibraryActivation(true, 'win32'), 'accept')
assert.equal(decideAmazonLibraryActivation(undefined, 'win32'), 'accept')
console.log('policy switch: off by default, Windows-only enforced')

// ───────────────────────── 2. URIs documentados ─────────────────────────

assert.equal(amazonGamesPlayUri('amzn1.adg.product.0d364464'), 'amazon-games://play/amzn1.adg.product.0d364464')
assert.equal(amazonGamesInstallUri('amzn1.adg.product.abc'), 'amazon-games://install/amzn1.adg.product.abc')
console.log('documented URIs: amazon-games://play/<id> and amazon-games://install/<id>')

// ───────────────────────── 3. Normalización de filas ─────────────────────────

const fixtureRoot = mkdtempSync(join(tmpdir(), 'mt3k-amazon-normalize-'))
const installedDir = join(fixtureRoot, 'Blue Fire')
mkdirSync(installedDir, { recursive: true })
try {
  const discovery = normalizeAmazonGames(
    [
      // Instalado y válido.
      { Id: 'amzn1.adg.product.aaaa', ProductTitle: 'Blue Fire™', InstallDirectory: installedDir, Installed: 1 },
      // No instalado: fuera.
      { Id: 'amzn1.adg.product.bbbb', ProductTitle: 'Not Installed Game', InstallDirectory: installedDir, Installed: 0 },
      // Instalado pero la carpeta ya no existe: fuera (criterio Playnite Directory.Exists).
      { Id: 'amzn1.adg.product.cccc', ProductTitle: 'Vanished Game', InstallDirectory: join(fixtureRoot, 'gone'), Installed: 1 },
      // ID con formato inválido: fuera.
      { Id: 'drop table DbSet;--', ProductTitle: 'Injection', InstallDirectory: installedDir, Installed: 1 },
      // ID vacío y título vacío: fuera.
      { Id: '', ProductTitle: 'No Id', InstallDirectory: installedDir, Installed: 1 },
      { Id: 'amzn1.adg.product.dddd', ProductTitle: '   ', InstallDirectory: installedDir, Installed: 1 },
      // Ruta relativa: fuera (la app siempre registra rutas absolutas).
      { Id: 'amzn1.adg.product.eeee', ProductTitle: 'Relative', InstallDirectory: 'Library\\Game', Installed: 1 },
      // installed llega como texto '1' (tolerante) y limpie el dir final.
      { Id: 'amzn1.adg.product.ffff', ProductTitle: 'String Flag', InstallDirectory: `${installedDir}\\`, Installed: '1' },
      // Filas basura no rompen el escaneo.
      null,
      'garbage',
      42
    ],
    (installDir) => existsSync(installDir)
  )
  assert.equal(discovery.complete, true)
  assert.equal(discovery.games.size, 2)
  const blueFire = discovery.games.get('amzn1.adg.product.aaaa')
  assert.ok(blueFire)
  assert.equal(blueFire.name, 'Blue Fire')
  assert.equal(blueFire.installDir, installedDir)
  assert.deepEqual(blueFire.metadata.platforms, ['windows'])
  assert.equal(blueFire.metadata.launchUri, amazonGamesPlayUri('amzn1.adg.product.aaaa'))
  assert.ok(discovery.games.get('amzn1.adg.product.ffff'))
  console.log('row normalization: installed/uninstalled/missing-dir/bad-id/relative/trademarks filtered')
} finally {
  rmSync(fixtureRoot, { recursive: true, force: true })
}

// ───────────────────────── 4. Base SQLite real de prueba ─────────────────────────

assert.equal(typeof DatabaseSync, 'function', 'node:sqlite must be available for this check')

const dbRoot = mkdtempSync(join(tmpdir(), 'mt3k-amazon-db-'))
const localAppData = join(dbRoot, 'LocalAppData')
const gameOneDir = join(dbRoot, 'Library', 'Blue Fire')
const gameTwoDir = join(dbRoot, 'Library', 'Concrete Jungle')
mkdirSync(localAppData, { recursive: true })
mkdirSync(gameOneDir, { recursive: true })
mkdirSync(gameTwoDir, { recursive: true })

// Esquema real investigado (Playnite InstallGameInfo + Vortex game-detection):
// DbSet(Id, ProductTitle, InstallDirectory, Installed). Se añaden dos columnas
// extra porque la base de la app tiene más campos; el lector debe seleccionar
// por nombre y no asumir el orden.
const databasePath = amazonInstallInfoDatabasePath(localAppData)
mkdirSync(join(databasePath, '..'), { recursive: true })
const db = new DatabaseSync(databasePath)
db.exec(`
  CREATE TABLE "DbSet" (
    "Id" TEXT NOT NULL PRIMARY KEY,
    "ProductTitle" TEXT,
    "InstallDirectory" TEXT,
    "Installed" INTEGER NOT NULL DEFAULT 0,
    "VersionId" TEXT,
    "LastInstallUpdateCheckTime" TEXT
  );
`)
const insert = db.prepare(
  'INSERT INTO "DbSet" ("Id", "ProductTitle", "InstallDirectory", "Installed", "VersionId", "LastInstallUpdateCheckTime") VALUES (?, ?, ?, ?, ?, ?)'
)
insert.run('amzn1.adg.product.0d364464-032c-40c9-a6da-c633a53e3374', 'Blue Fire™', gameOneDir, 1, 'v1', '2026-12-01T00:00:00Z')
insert.run('amzn1.adg.product.11111111-2222-3333-4444-555555555555', 'Concrete Jungle', gameTwoDir, 1, 'v2', '2026-12-02T00:00:00Z')
insert.run('amzn1.adg.product.99999999-9999-9999-9999-999999999999', 'Uninstalled Title', gameOneDir, 0, 'v3', '2026-12-03T00:00:00Z')
db.close()

try {
  const before = sha256Of(databasePath)
  const result = readAmazonInstallInfoRows(databasePath)
  assert.equal(result.source, 'database')
  assert.equal(result.rows.length, 2)
  const discovery = normalizeAmazonGames(result.rows, (installDir) => existsSync(installDir))
  assert.equal(discovery.games.size, 2)
  const first = discovery.games.get('amzn1.adg.product.0d364464-032c-40c9-a6da-c633a53e3374')
  assert.ok(first, 'the Vortex example id must survive the full round trip')
  assert.equal(first.name, 'Blue Fire')
  assert.equal(first.installDir, gameOneDir)
  assert.equal(first.metadata.launchUri, 'amazon-games://play/amzn1.adg.product.0d364464-032c-40c9-a6da-c633a53e3374')
  assert.ok(discovery.games.get('amzn1.adg.product.11111111-2222-3333-4444-555555555555'))
  const after = sha256Of(databasePath)
  assert.equal(after, before, 'reading must never modify the app database (read-only)')
  console.log('sqlite round trip: real DbSet schema read via node:sqlite, original bytes unchanged (sha256 match)')

  // ───────────────── 5. Base bloqueada: copia temporal ─────────────────
  const lock = new DatabaseSync(databasePath)
  lock.exec('BEGIN EXCLUSIVE')
  lock.prepare('UPDATE "DbSet" SET "ProductTitle" = ? WHERE "Id" = ?').run('Locked Blue Fire', 'amzn1.adg.product.0d364464-032c-40c9-a6da-c633a53e3374')
  const lockedDigestBefore = sha256Of(databasePath)
  try {
    // Con la conexión exclusiva abierta, el modo readOnly falla y el lector
    // debe recuperar las filas desde una copia temporal.
    const locked = readAmazonInstallInfoRows(databasePath)
    assert.equal(locked.source, 'temporary-copy')
    assert.equal(locked.rows.length, 2)
    assert.equal(sha256Of(databasePath), lockedDigestBefore, 'the locked original must stay untouched')
    console.log('locked database: fallback to temporary copy worked, original untouched')
  } finally {
    lock.exec('ROLLBACK')
    lock.close()
  }

  // La fila desinstalada sigue sin aparecer tras liberar la base.
  const unlocked = readAmazonInstallInfoRows(databasePath)
  assert.equal(unlocked.source, 'database')
  assert.equal(unlocked.rows.length, 2)
} finally {
  rmSync(dbRoot, { recursive: true, force: true })
}

// ───────────────────────── 6. Estado "no instalado" en vivo ─────────────────────────

// Sin base, el lector falla con error descriptivo; el servicio convierte ese
// caso en cero juegos (estado ready + no-games-found), no en error.
assert.throws(
  () => readAmazonInstallInfoRows(join(dbRoot, 'missing', 'GameInstallInfo.sqlite')),
  /Amazon Games install database not found/
)

const localAppDataEnv = process.env.LOCALAPPDATA
const liveDatabasePath = localAppDataEnv ? amazonInstallInfoDatabasePath(localAppDataEnv) : undefined
const liveExists = liveDatabasePath ? existsSync(liveDatabasePath) : false
console.log(
  `live check: platform=${process.platform} LOCALAPPDATA=${localAppDataEnv ? 'set' : 'unset'} database=${liveExists ? 'found' : 'not found'} (app not installed ⇒ provider stays not-connected with 0 games)`
)

console.log('Amazon Games library verification passed.')
