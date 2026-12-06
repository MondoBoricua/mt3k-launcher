import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { register, syncBuiltinESMExports } from 'node:module'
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
  PROVIDER_INSTALLATION_CAPABILITIES,
  canRequestGameUninstall,
  delegatesGameUninstallToProvider
} from '../src/shared/gameInstallation'
import {
  amazonInstallInfoDatabasePath,
  isAmazonSqliteReaderAvailable,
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
  assert.equal(result.source, 'temporary-copy')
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
  assert.equal(after, before, 'reading must never modify the app database (the original is never opened)')
  console.log('sqlite round trip: real DbSet schema read from a temporary copy, original bytes unchanged (sha256 match)')

  // ───────────────── 5. Base bloqueada: copia temporal ─────────────────
  const lock = new DatabaseSync(databasePath)
  lock.exec('BEGIN EXCLUSIVE')
  lock.prepare('UPDATE "DbSet" SET "ProductTitle" = ? WHERE "Id" = ?').run('Locked Blue Fire', 'amzn1.adg.product.0d364464-032c-40c9-a6da-c633a53e3374')
  const lockedDigestBefore = sha256Of(databasePath)
  try {
    // El lector ya no abre el original jamás (ni siquiera en readOnly:
    // crearía sidecars): toda lectura pasa por copia temporal, base
    // bloqueada incluida.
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
  assert.equal(unlocked.source, 'temporary-copy')
  assert.equal(unlocked.rows.length, 2)
} finally {
  rmSync(dbRoot, { recursive: true, force: true })
}

// ───────────────── 5b. El temporal se limpia aunque la copia falle ─────────────────

/**
 * Los bloques que cuentan fugas de temporales escanean `tmpdir()`, que es
 * GLOBAL: si esta suite se lanza dos veces en paralelo (o convive con otra
 * que use el mismo prefijo), los temporales del otro proceso parecerían
 * fugas propias. `os.tmpdir()` vuelve a leer TMPDIR en cada llamada (medido
 * en node 24 y en el Electron del proyecto), así que estos bloques corren
 * con un TMPDIR privado del proceso y el conteo no se cruza.
 */
function withIsolatedTmpdir<T>(run: () => T): T {
  const sharedTmpdir = tmpdir()
  const privateTmpdir = mkdtempSync(join(sharedTmpdir, 'mt3k-amazon-private-tmp-'))
  const previousTmpdir = process.env.TMPDIR
  const previousTemp = process.env.TEMP
  process.env.TMPDIR = privateTmpdir
  process.env.TEMP = privateTmpdir
  try {
    return run()
  } finally {
    if (previousTmpdir === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previousTmpdir
    if (previousTemp === undefined) delete process.env.TEMP
    else process.env.TEMP = previousTemp
    rmSync(privateTmpdir, { recursive: true, force: true })
  }
}

// La apertura y las copias viven dentro del try/finally del ciclo de vida
// temporal: si copyFileSync falla (p. ej. sidecars a medias durante el cierre
// del cliente), el directorio temporal no queda huérfano.
withIsolatedTmpdir(() => {
  const brokenDatabaseRoot = mkdtempSync(join(tmpdir(), 'mt3k-amazon-broken-'))
  const databasePath = join(brokenDatabaseRoot, 'GameInstallInfo.sqlite')
  // existsSync pasa (es un directorio) y copyFileSync falla (ENOTSUP en
  // macOS medido; el errno exacto depende del sistema).
  mkdirSync(databasePath)
  const amazonTemporaryPrefix = 'mt3k-amazon-'
  const temporaryDirectoriesBefore = new Set(
    readdirSync(tmpdir()).filter((name) => name.startsWith(amazonTemporaryPrefix))
  )
  // El errno exacto depende del sistema (ENOTSUP en macOS medido); lo que
  // importa es que el fallo deje el temporal limpio.
  assert.throws(() => readAmazonInstallInfoRows(databasePath))
  const leaked = readdirSync(tmpdir()).filter(
    (name) =>
      name.startsWith(amazonTemporaryPrefix) && !temporaryDirectoriesBefore.has(name)
  )
  assert.equal(
    leaked.length,
    0,
    `failed copies must not leak temporary directories (leaked: ${JSON.stringify(leaked)})`
  )
  rmSync(brokenDatabaseRoot, { recursive: true, force: true })
  console.log('temporary copy cleanup: copy failures leave no temporary directories behind')
})

// ───────────────── 5c. WAL: el directorio origen no cambia NUNCA ─────────────────
//
// Requisito estricto (revisión R2, medido con el Electron del proyecto):
// abrir el original incluso con readOnly:true crea -wal/-shm junto a la base
// de la app. El lector debe copiar la base y sus sidecars a un temporal propio
// y abrir SOLO la copia: el inventario de nombres + SHA-256 + mtime de TODO el
// directorio origen debe quedar idéntico antes y después de cada lectura.

interface SourceInventoryEntry {
  readonly name: string
  readonly sha256: string
  readonly mtimeMs: number
}

function sourceInventory(directory: string): SourceInventoryEntry[] {
  return readdirSync(directory)
    .sort()
    .map((name) => ({
      name,
      sha256: sha256Of(join(directory, name)),
      mtimeMs: statSync(join(directory, name)).mtimeMs
    }))
}

/** Base WAL limpia: cliente cerrado (checkpoint al cierre, sin sidecars). */
function createWalFixtureDatabase(directory: string, id: string, title: string): string {
  const fixturePath = join(directory, 'GameInstallInfo.sqlite')
  mkdirSync(directory, { recursive: true })
  const fixture = new DatabaseSync(fixturePath)
  fixture.exec('PRAGMA journal_mode=WAL')
  fixture.exec(
    'CREATE TABLE "DbSet" ("Id" TEXT NOT NULL PRIMARY KEY, "ProductTitle" TEXT, "InstallDirectory" TEXT, "Installed" INTEGER NOT NULL DEFAULT 0)'
  )
  fixture
    .prepare('INSERT INTO "DbSet" ("Id", "ProductTitle", "InstallDirectory", "Installed") VALUES (?, ?, ?, ?)')
    .run(id, title, directory, 1)
  fixture.close()
  return fixturePath
}

// (a) Base en modo WAL sin sidecars.
{
  const walRoot = mkdtempSync(join(tmpdir(), 'mt3k-amazon-wal-clean-'))
  const walDatabasePath = createWalFixtureDatabase(
    join(walRoot, 'Amazon Games'),
    'amzn1.adg.product.wa1e0001',
    'Wal Clean'
  )
  // Header bytes 18/19 = 2 marca journal_mode WAL persistido (sin abrir la base).
  const header = readFileSync(walDatabasePath)
  assert.equal(header[18], 2, 'fixture must be a persisted WAL-mode database')
  assert.equal(header[19], 2, 'fixture must be a persisted WAL-mode database')
  assert.equal(existsSync(`${walDatabasePath}-wal`), false, 'fixture must have no sidecars')
  assert.equal(existsSync(`${walDatabasePath}-shm`), false, 'fixture must have no sidecars')
  const walSourceDirectory = join(walRoot, 'Amazon Games')
  const before = sourceInventory(walSourceDirectory)
  const walRead = readAmazonInstallInfoRows(walDatabasePath)
  assert.deepEqual(
    sourceInventory(walSourceDirectory),
    before,
    'reading a WAL database must leave the source directory identical (names + sha256 + mtime)'
  )
  assert.equal(walRead.source, 'temporary-copy')
  assert.equal(walRead.rows.length, 1)
  rmSync(walRoot, { recursive: true, force: true })
  console.log('wal (a): clean WAL database read via temporary copy, source inventory identical (after == before)')
}

// (b) Filas SOLO en el -wal (cliente escribiendo, sin checkpoint): deben leerse.
{
  const liveRoot = mkdtempSync(join(tmpdir(), 'mt3k-amazon-wal-live-'))
  const liveDatabasePath = createWalFixtureDatabase(
    join(liveRoot, 'Amazon Games'),
    'amzn1.adg.product.wa1e0002',
    'Wal Live'
  )
  const liveClient = new DatabaseSync(liveDatabasePath)
  liveClient
    .prepare('INSERT INTO "DbSet" ("Id", "ProductTitle", "InstallDirectory", "Installed") VALUES (?, ?, ?, ?)')
    .run('amzn1.adg.product.wa1e0003', 'Wal Only Row', liveRoot, 1)
  // Sin checkpoint ni cierre: la fila nueva vive en el -wal de la app.
  assert.equal(existsSync(`${liveDatabasePath}-wal`), true, 'fixture must keep an un-checkpointed -wal')
  const liveSourceDirectory = join(liveRoot, 'Amazon Games')
  const before = sourceInventory(liveSourceDirectory)
  const liveRead = readAmazonInstallInfoRows(liveDatabasePath)
  assert.deepEqual(
    sourceInventory(liveSourceDirectory),
    before,
    'reading must not touch the source directory while the client is writing'
  )
  const walRow = liveRead.rows.find((row) => row.Id === 'amzn1.adg.product.wa1e0003')
  assert.ok(walRow, 'rows committed only to the -wal must be read from the recovered copy')
  assert.equal(walRow.ProductTitle, 'Wal Only Row')
  liveClient.close()
  rmSync(liveRoot, { recursive: true, force: true })
  console.log('wal (b): rows living only in the -wal are read; source directory untouched with the client open')
}

// (c) Copia inconsistente dos veces → error visible de fuente no disponible.
// El conteo de fugas corre con TMPDIR privado (ver helper arriba) para no
// cruzarse con temporales de otras ejecuciones de esta suite.
withIsolatedTmpdir(() => {
  const garbageRoot = mkdtempSync(join(tmpdir(), 'mt3k-amazon-wal-garbage-'))
  const garbagePath = join(garbageRoot, 'GameInstallInfo.sqlite')
  writeFileSync(garbagePath, Buffer.from('not a sqlite database'.repeat(64)))
  const temporaryDirectoriesBefore = new Set(
    readdirSync(tmpdir()).filter((name) => name.startsWith('mt3k-amazon-'))
  )
  assert.throws(
    () => readAmazonInstallInfoRows(garbagePath),
    /unavailable/u,
    'a consistently unreadable source must fail visibly as source-unavailable'
  )
  const leaked = readdirSync(tmpdir()).filter(
    (name) => name.startsWith('mt3k-amazon-') && !temporaryDirectoriesBefore.has(name)
  )
  assert.equal(
    leaked.length,
    0,
    `retry attempts must clean their temporary copies (leaked: ${JSON.stringify(leaked)})`
  )
  rmSync(garbageRoot, { recursive: true, force: true })
  console.log('wal (c): inconsistent copies retry once and then fail visibly as source-unavailable')
})

// ───────────── 5d. Carrera de checkpoint del cliente dentro de la ventana de copia ─────────────
//
// Revisión R3 (hallazgo ALTO, sonda independiente /tmp/orbit-r3-race.mts):
// un checkpoint TRUNCATE del cliente ENTRE la copia del .sqlite y la del
// -wal dejaba una copia de SQLite VÁLIDA pero VIEJA (la fila comprometida
// solo en el -wal desaparecía del resultado) que se devolvía como éxito.
// Regresión: la huella del conjunto origen antes/después de copiar debe
// detectar la inestabilidad, descartar la copia y reintentar una vez. El
// resultado aceptable es AMBAS filas (si el segundo intento es estable) o
// el error visible source-unavailable; NUNCA éxito parcial con solo la
// fila vieja. Como la sonda del revisor, el checkpoint del cliente se
// dispara SOLO en la primera copia del principal: el segundo intento es
// estable y debe devolver ambas filas (la variante que nunca se estabiliza
// es el bloque siguiente). El hook de copyFileSync es solo de este proceso
// (patrón de la sonda del revisor) y se restaura en finally.
withIsolatedTmpdir(() => {
  const raceRoot = mkdtempSync(join(tmpdir(), 'mt3k-amazon-wal-race-'))
  const raceDatabasePath = join(raceRoot, 'GameInstallInfo.sqlite')
  const raceClient = new DatabaseSync(raceDatabasePath)
  const originalCopyFileSync = fs.copyFileSync
  let mainCopies = 0
  const temporaryDirectoriesBefore = new Set(
    readdirSync(tmpdir()).filter((name) => name.startsWith('mt3k-amazon-'))
  )
  try {
    raceClient.exec(
      'PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE "DbSet" ("Id" TEXT NOT NULL PRIMARY KEY, "ProductTitle" TEXT, "InstallDirectory" TEXT, "Installed" INTEGER NOT NULL DEFAULT 0)'
    )
    const raceInsert = raceClient.prepare(
      'INSERT INTO "DbSet" ("Id", "ProductTitle", "InstallDirectory", "Installed") VALUES (?, ?, ?, ?)'
    )
    raceInsert.run('amzn1.adg.product.ra3e0001', 'Race Old', raceRoot, 1)
    raceClient.exec('PRAGMA wal_checkpoint(TRUNCATE)') // la fila vieja queda comprometida en el principal
    raceInsert.run('amzn1.adg.product.ra3e0002', 'Race New', raceRoot, 1) // vive SOLO en el -wal
    assert.ok(
      existsSync(`${raceDatabasePath}-wal`) && statSync(`${raceDatabasePath}-wal`).size > 0,
      'fixture must keep the new row un-checkpointed in the -wal'
    )
    fs.copyFileSync = (...args: Parameters<typeof fs.copyFileSync>) => {
      originalCopyFileSync(...args)
      if (args[0] === raceDatabasePath) {
        mainCopies += 1
        if (mainCopies === 1) {
          // Checkpoint REAL del cliente dentro de la ventana de copia (solo
          // en la primera copia del principal, como la sonda del revisor):
          // el -wal se vacía DESPUÉS de que el lector ya copió el principal,
          // de modo que el primer intento es inestable y el segundo estable.
          raceClient.exec('PRAGMA wal_checkpoint(TRUNCATE)')
        }
      }
    }
    syncBuiltinESMExports()
    try {
      const raced = readAmazonInstallInfoRows(raceDatabasePath)
      assert.equal(raced.source, 'temporary-copy')
      assert.deepEqual(
        raced.rows.map((row) => row.Id).sort(),
        ['amzn1.adg.product.ra3e0001', 'amzn1.adg.product.ra3e0002'],
        'the only acceptable success is BOTH rows (committed + WAL-only), never the stale-only snapshot'
      )
      assert.equal(
        mainCopies,
        2,
        'the unstable first attempt must be discarded and retried exactly once'
      )
      console.log(
        'checkpoint race (R3 ALTO): inconsistent copy discarded and retried; retry returned both rows (old + WAL-only new)'
      )
    } catch (raceError) {
      const message = raceError instanceof Error ? raceError.message : String(raceError)
      assert.match(
        message,
        /unavailable/u,
        'if the retry is also unstable the failure must be the visible source-unavailable error'
      )
      assert.equal(mainCopies, 2, 'both copy attempts must have run before failing')
      console.log(
        'checkpoint race (R3 ALTO): source unstable across both attempts → visible source-unavailable (never stale-only success)'
      )
    }
    const leaked = readdirSync(tmpdir()).filter(
      (name) => name.startsWith('mt3k-amazon-') && !temporaryDirectoriesBefore.has(name)
    )
    assert.equal(
      leaked.length,
      0,
      `race attempts must clean their temporary copies (leaked: ${JSON.stringify(leaked)})`
    )
  } finally {
    fs.copyFileSync = originalCopyFileSync
    syncBuiltinESMExports()
    raceClient.close()
    rmSync(raceRoot, { recursive: true, force: true })
  }
})

// Variante determinista de la misma carrera: el cliente escribe Y hace
// checkpoint en TODOS los intentos (la fuente nunca se estabiliza dentro de
// la ventana de copia) → error visible source-unavailable tras exactamente
// los dos intentos, nunca éxito parcial.
withIsolatedTmpdir(() => {
  const churnRoot = mkdtempSync(join(tmpdir(), 'mt3k-amazon-wal-churn-'))
  const churnDatabasePath = join(churnRoot, 'GameInstallInfo.sqlite')
  const churnClient = new DatabaseSync(churnDatabasePath)
  const originalCopyFileSync = fs.copyFileSync
  let churnedMainCopies = 0
  const temporaryDirectoriesBefore = new Set(
    readdirSync(tmpdir()).filter((name) => name.startsWith('mt3k-amazon-'))
  )
  try {
    churnClient.exec(
      'PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE "DbSet" ("Id" TEXT NOT NULL PRIMARY KEY, "ProductTitle" TEXT, "InstallDirectory" TEXT, "Installed" INTEGER NOT NULL DEFAULT 0)'
    )
    churnClient
      .prepare('INSERT INTO "DbSet" ("Id", "ProductTitle", "InstallDirectory", "Installed") VALUES (?, ?, ?, ?)')
      .run('amzn1.adg.product.ra3e0003', 'Churn Seed', churnRoot, 1)
    churnClient.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    const churnInsert = churnClient.prepare(
      'INSERT INTO "DbSet" ("Id", "ProductTitle", "InstallDirectory", "Installed") VALUES (?, ?, ?, ?)'
    )
    fs.copyFileSync = (...args: Parameters<typeof fs.copyFileSync>) => {
      originalCopyFileSync(...args)
      if (args[0] === churnDatabasePath) {
        churnedMainCopies += 1
        // Escritura + checkpoint en CADA intento: el principal y el -wal
        // cambian dentro de la ventana de copia siempre.
        churnInsert.run(
          `amzn1.adg.product.ra3e000${3 + churnedMainCopies}`,
          `Churn ${churnedMainCopies}`,
          churnRoot,
          1
        )
        churnClient.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      }
    }
    syncBuiltinESMExports()
    assert.throws(
      () => readAmazonInstallInfoRows(churnDatabasePath),
      /unavailable/u,
      'a source that changes during BOTH copy attempts must fail visibly as source-unavailable, never succeed with a partial snapshot'
    )
    assert.equal(
      churnedMainCopies,
      2,
      'the reader must make exactly the two attempts before failing'
    )
    const leaked = readdirSync(tmpdir()).filter(
      (name) => name.startsWith('mt3k-amazon-') && !temporaryDirectoriesBefore.has(name)
    )
    assert.equal(
      leaked.length,
      0,
      `failed churn attempts must clean their temporary copies (leaked: ${JSON.stringify(leaked)})`
    )
    console.log(
      'checkpoint churn: source unstable in both attempts fails visibly as source-unavailable after exactly two attempts'
    )
  } finally {
    fs.copyFileSync = originalCopyFileSync
    syncBuiltinESMExports()
    churnClient.close()
    rmSync(churnRoot, { recursive: true, force: true })
  }
})

// ───────────── 5f. Checkpoint + escritura con tamaño y mtime idénticos ─────────────
//
// Revisión R4 (sonda /tmp/orbit-r4-extra-other.mts): tras un checkpoint
// TRUNCATE y una escritura en otra tabla, tamaño y mtime de principal, -wal y
// -shm pueden coincidir con la primera captura (aquí se fijan a propósito con
// utimesSync). La huella compara además el contenido del principal y del -wal,
// así que el primer intento debe descartarse y el segundo devolver ambas filas.
withIsolatedTmpdir(() => {
  const root = mkdtempSync(join(tmpdir(), 'mt3k-amazon-wal-same-meta-'))
  const databasePath = join(root, 'GameInstallInfo.sqlite')
  const client = new DatabaseSync(databasePath)
  const originalCopyFileSync = fs.copyFileSync
  const fixedSeconds = 1_700_000_000
  const pinTimes = (): void => {
    for (const path of [databasePath, `${databasePath}-wal`, `${databasePath}-shm`]) {
      fs.utimesSync(path, fixedSeconds, fixedSeconds)
    }
  }
  // Lo que veía la huella anterior: tamaño y mtime de los tres archivos y los
  // marcadores 24-27 y 92-99 del encabezado del principal.
  const metadataOnly = (): string =>
    JSON.stringify(
      [databasePath, `${databasePath}-wal`, `${databasePath}-shm`].map((path) => {
        const stats = statSync(path)
        const header = fs.readFileSync(path).subarray(0, 100)
        return path === databasePath
          ? [stats.size, stats.mtimeMs, header.subarray(24, 28).toString('hex'), header.subarray(92, 100).toString('hex')]
          : [stats.size, stats.mtimeMs]
      })
    )
  let metadataBefore = ''
  let metadataUnchanged = false
  let mainCopies = 0
  try {
    client.exec(
      'PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE "DbSet" ("Id" TEXT, "ProductTitle" TEXT, "InstallDirectory" TEXT, "Installed" INT); CREATE TABLE "Other" ("v" TEXT)'
    )
    const insert = client.prepare(
      'INSERT INTO "DbSet" ("Id", "ProductTitle", "InstallDirectory", "Installed") VALUES (?, ?, ?, ?)'
    )
    insert.run('amzn1.adg.product.5f000001', 'Same Meta Old', root, 1)
    client.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    insert.run('amzn1.adg.product.5f000002', 'Same Meta New', root, 1) // solo en el -wal
    pinTimes()
    metadataBefore = metadataOnly()
    fs.copyFileSync = (...args: Parameters<typeof fs.copyFileSync>) => {
      originalCopyFileSync(...args)
      if (args[0] === databasePath && ++mainCopies === 1) {
        client.exec('PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO "Other" VALUES (\'third\')')
        pinTimes()
        metadataUnchanged = metadataOnly() === metadataBefore
      }
    }
    syncBuiltinESMExports()
    const result = readAmazonInstallInfoRows(databasePath)
    assert.ok(metadataUnchanged, 'fixture premise: the checkpoint + write must leave size, mtime and header markers identical')
    assert.deepEqual(
      result.rows.map((row) => row.Id).sort(),
      ['amzn1.adg.product.5f000001', 'amzn1.adg.product.5f000002'],
      'same size and mtime must not hide a checkpoint: never return the stale-only snapshot'
    )
    assert.equal(mainCopies, 2, 'the first attempt must be discarded by the content digest and retried once')
    console.log('checkpoint race with identical size/mtime (R4): content digest discarded the stale copy; retry returned both rows')
  } finally {
    fs.copyFileSync = originalCopyFileSync
    syncBuiltinESMExports()
    client.close()
    rmSync(root, { recursive: true, force: true })
  }
})


// ───────────────────────── 6. Estado "no instalado" en vivo ─────────────────────────

// Sin base, el lector falla con error descriptivo; el servicio convierte ese
// caso en cero juegos (estado ready + no-games-found), no en error.
assert.throws(
  () => readAmazonInstallInfoRows(join(dbRoot, 'missing', 'GameInstallInfo.sqlite')),
  /Amazon Games install database not found/
)

// Sonda puramente factual de la máquina actual: NO extrapola el estado del
// proveedor (ese lo decide el servicio en tiempo de ejecución con el
// interruptor y el escaneo, no la existencia del archivo).
const localAppDataEnv = process.env.LOCALAPPDATA
const liveDatabasePath = localAppDataEnv ? amazonInstallInfoDatabasePath(localAppDataEnv) : undefined
const liveExists = liveDatabasePath ? existsSync(liveDatabasePath) : undefined
console.log(
  `live check: platform=${process.platform} reader=${isAmazonSqliteReaderAvailable() ? 'available' : 'unavailable'} LOCALAPPDATA=${localAppDataEnv ? 'set' : 'unset'} database=${liveExists === undefined ? 'unknown (LOCALAPPDATA unset)' : liveExists ? 'found' : 'not found'} (existence-only probe; provider state is decided by the service at runtime)`
)

// ───────────────── 7. Adaptador del servicio (lector → política → repositorio) ─────────────────

/**
 * El camino de producción del proveedor (settingsStore → amazonLibraryService
 * → gameRepository) importa electron/electron-store; aquí se sustituyen por
 * stubs de memoria vía hooks de resolución (patrón de verify-background-service)
 * y se ejercita el adaptador real contra bases SQLite temporales. Se simula
 * win32 porque la función es Windows-only (en el runner darwin/linux el
 * servicio no escanea por diseño).
 */
{
  const serviceUserDir = mkdtempSync(join(tmpdir(), 'mt3k-amazon-user-'))
  const electronStubSource = `
const unavailable = (name) => () => { throw new Error(name + ' is not available in verification') }
const app = {
  on() { return app },
  once() { return app },
  getPath() { return ${JSON.stringify(serviceUserDir)} },
  setPath() { return undefined },
  isReady: () => false,
  isPackaged: false,
  getName: () => 'MT3K Launcher verification',
  getVersion: () => '0.0.0-verify'
}
const BrowserWindow = unavailable('BrowserWindow')
const Menu = { buildFromTemplate: () => ({}), setApplicationMenu: () => undefined }
const ipcMain = { handle: () => undefined, on: () => undefined }
const clipboard = { writeText: unavailable('clipboard.writeText'), readText: () => '' }
const dialog = { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }
const nativeImage = {
  createEmpty: () => ({}),
  createFromPath: () => { throw new Error('nativeImage is not available in verification') }
}
const net = { request: () => { throw new Error('net is not available in verification') } }
const powerMonitor = { on: () => undefined }
const protocol = { handle: () => undefined }
const safeStorage = { isEncryptionAvailable: () => false }
const screen = { on: () => undefined }
const session = { defaultSession: {} }
const shell = { openPath: async () => '', openExternal: async () => undefined, beep: () => {} }
const utilityProcess = { fork: unavailable('utilityProcess.fork') }
const electronAutoUpdater = { on: () => undefined }
export { app, BrowserWindow, Menu, ipcMain, clipboard, dialog, nativeImage, net, powerMonitor, protocol, safeStorage, screen, session, shell, utilityProcess }
export { electronAutoUpdater as autoUpdater }
export default { app, nativeImage, net, safeStorage, shell }
`
  const electronStoreStubSource = `
export default class Store {
  constructor(options = {}) {
    this.__data = structuredClone(options.defaults ?? {})
  }
  get store() { return this.__data }
  set store(value) { this.__data = value }
  get(key) { return this.__data[key] }
  set(key, value) { if (typeof key === 'object' && key !== null) Object.assign(this.__data, key); else this.__data[key] = value }
  delete(key) { delete this.__data[key] }
  has(key) { return key in this.__data }
  clear() { this.__data = {} }
  onDidChange() { return () => {} }
  onDidAnyChange() { return () => {} }
}
`
  const sharedRootHref = new URL('../src/shared/', import.meta.url).href
  const resolverSource = `
const stubbedModules = {
  'electron': 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(electronStubSource)}),
  'electron-store': 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(electronStoreStubSource)})
}
const diagnosticLogStub = 'data:text/javascript,' + encodeURIComponent(
  "const noop = new Proxy({}, { get: () => async () => undefined });" +
  "export const diagnosticLog = noop; export const diagnosticLogDirectory = ''; export async function logReadyDiagnostics() {}"
)
export async function resolve(specifier, context, nextResolve) {
  const stub = stubbedModules[specifier]
  if (stub) return { url: stub, shortCircuit: true }
  // El escritor de diagnóstico real fija rutas de userData al importarse.
  if (specifier.endsWith('/diagnosticLogStartup') || specifier.endsWith('/diagnosticLogStartup.ts')) return { url: diagnosticLogStub, shortCircuit: true }
  if (specifier.startsWith('@shared/')) {
    return { url: ${JSON.stringify(sharedRootHref)} + specifier.slice(8) + '.ts', shortCircuit: true }
  }
  return nextResolve(specifier, context)
}
`
  register(`data:text/javascript,${encodeURIComponent(resolverSource)}`, import.meta.url)

  // Sin red ni IPC: el adaptador no debe necesitarlas para reconciliar.
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('network disabled in verification')
  }) as typeof fetch

  const { amazonLibraryService } = await import('../src/main/amazon/amazonLibrary.ts')
  const { gameRepository } = await import('../src/main/library/gameRepository.ts')
  const { settingsStore } = await import('../src/main/settingsStore.ts')

  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  const originalLocalAppData = process.env.LOCALAPPDATA
  // La función es Windows-only; el runner no es Windows y el servicio debe
  // ejercitarse igual (la decisión de plataforma ya está probada arriba).
  Object.defineProperty(process, 'platform', { value: 'win32' })
  settingsStore.set('amazonLibraryEnabled', true)

  interface AdapterRow {
    readonly id: string
    readonly title: string
    readonly dir: string
    readonly installed: number
  }

  function createServiceInstallDatabase(localAppData: string, rows: readonly AdapterRow[]): string {
    const serviceDatabasePath = amazonInstallInfoDatabasePath(localAppData)
    mkdirSync(join(serviceDatabasePath, '..'), { recursive: true })
    const database = new DatabaseSync(serviceDatabasePath)
    database.exec(
      'CREATE TABLE "DbSet" ("Id" TEXT NOT NULL PRIMARY KEY, "ProductTitle" TEXT, "InstallDirectory" TEXT, "Installed" INTEGER NOT NULL DEFAULT 0)'
    )
    const insert = database.prepare(
      'INSERT INTO "DbSet" ("Id", "ProductTitle", "InstallDirectory", "Installed") VALUES (?, ?, ?, ?)'
    )
    for (const row of rows) insert.run(row.id, row.title, row.dir, row.installed)
    database.close()
    return serviceDatabasePath
  }

  try {
    // 7a. UNA fila → UN juego: el adaptador completo (no solo la política).
    const adapterRoot = mkdtempSync(join(tmpdir(), 'mt3k-amazon-adapter-'))
    const adapterGameDir = join(adapterRoot, 'Library', 'Adapted Game')
    mkdirSync(adapterGameDir, { recursive: true })
    const adapterLocalAppData = join(adapterRoot, 'LocalAppData')
    createServiceInstallDatabase(adapterLocalAppData, [
      { id: 'amzn1.adg.product.aaaa0001', title: 'Adapted Game™', dir: adapterGameDir, installed: 1 }
    ])
    process.env.LOCALAPPDATA = adapterLocalAppData
    await amazonLibraryService.refreshInstalledGames()
    const adapted = gameRepository.getGame('amazon:amzn1.adg.product.aaaa0001')
    assert.ok(adapted, 'the service adapter must import the installed row')
    assert.equal(adapted.installed, true)
    assert.equal(adapted.name, 'Adapted Game')
    assert.equal(adapted.installDir, adapterGameDir)
    assert.equal(adapted.metadata.launchUri, 'amazon-games://play/amzn1.adg.product.aaaa0001')
    assert.equal(gameRepository.getProviderCounts('amazon').installedCount, 1)
    const readyStatus = amazonLibraryService.getProviderStatus()
    assert.equal(readyStatus.state, 'ready')
    assert.equal(readyStatus.connection, 'automatic')
    assert.equal(readyStatus.issue, undefined)
    assert.equal(typeof readyStatus.lastCheckedAt, 'number')
    console.log('service adapter: one installed row → one imported game, provider ready')

    // 7b. Base vacía → ready + no-games-found.
    const emptyRoot = mkdtempSync(join(tmpdir(), 'mt3k-amazon-empty-'))
    createServiceInstallDatabase(join(emptyRoot, 'LocalAppData'), [])
    process.env.LOCALAPPDATA = join(emptyRoot, 'LocalAppData')
    await amazonLibraryService.refreshInstalledGames()
    const emptyStatus = amazonLibraryService.getProviderStatus()
    assert.equal(emptyStatus.state, 'ready')
    assert.equal(emptyStatus.issue, 'no-games-found')
    console.log('service adapter: empty database → ready with no-games-found issue')

    // 7c. Base inválida → error + source-unavailable (visible, no tragado).
    const corruptRoot = mkdtempSync(join(tmpdir(), 'mt3k-amazon-corrupt-'))
    const corruptDatabasePath = amazonInstallInfoDatabasePath(join(corruptRoot, 'LocalAppData'))
    mkdirSync(join(corruptDatabasePath, '..'), { recursive: true })
    writeFileSync(corruptDatabasePath, Buffer.from('not a sqlite database at all'.repeat(16)))
    process.env.LOCALAPPDATA = join(corruptRoot, 'LocalAppData')
    await amazonLibraryService.refreshInstalledGames()
    const corruptStatus = amazonLibraryService.getProviderStatus()
    assert.equal(corruptStatus.state, 'error')
    assert.equal(corruptStatus.issue, 'source-unavailable')
    console.log('service adapter: invalid database → error with source-unavailable issue')

    // 7d. Desinstalación externa: fuera de la BD → no instalado e invisible.
    const deltaRoot = mkdtempSync(join(tmpdir(), 'mt3k-amazon-delta-'))
    const deltaDirA = join(deltaRoot, 'Library', 'Delta A')
    const deltaDirB = join(deltaRoot, 'Library', 'Delta B')
    mkdirSync(deltaDirA, { recursive: true })
    mkdirSync(deltaDirB, { recursive: true })
    const deltaLocalAppData = join(deltaRoot, 'LocalAppData')
    const deltaDatabasePath = createServiceInstallDatabase(deltaLocalAppData, [
      { id: 'amzn1.adg.product.bbbb0001', title: 'Delta A', dir: deltaDirA, installed: 1 },
      { id: 'amzn1.adg.product.bbbb0002', title: 'Delta B', dir: deltaDirB, installed: 1 }
    ])
    process.env.LOCALAPPDATA = deltaLocalAppData
    await amazonLibraryService.refreshInstalledGames()
    assert.equal(gameRepository.getGame('amazon:amzn1.adg.product.bbbb0002')?.installed, true)
    rmSync(deltaDirB, { recursive: true, force: true })
    const deltaDatabase = new DatabaseSync(deltaDatabasePath)
    deltaDatabase.prepare('UPDATE "DbSet" SET "Installed" = 0 WHERE "Id" = ?').run('amzn1.adg.product.bbbb0002')
    deltaDatabase.close()
    await amazonLibraryService.refreshInstalledGames()
    const removed = gameRepository.getGame('amazon:amzn1.adg.product.bbbb0002')
    assert.equal(removed?.installed, false, 'a game removed from the database must drop to not-installed')
    assert.equal(
      gameRepository.getSnapshot().games.some(
        (entry) => entry.provider === 'amazon' && entry.providerGameId === 'amzn1.adg.product.bbbb0002'
      ),
      false,
      'a game removed from the database must leave the visible snapshot'
    )
    console.log('service adapter: external uninstall reconciles to not-installed (delta)')

    // 7e. Desactivar: activar → importar → apagar deja nada visible/lanzable.
    const disableRoot = mkdtempSync(join(tmpdir(), 'mt3k-amazon-disable-'))
    const disableGameDir = join(disableRoot, 'Library', 'Disable Me')
    mkdirSync(disableGameDir, { recursive: true })
    createServiceInstallDatabase(join(disableRoot, 'LocalAppData'), [
      { id: 'amzn1.adg.product.cccc0001', title: 'Disable Me', dir: disableGameDir, installed: 1 }
    ])
    process.env.LOCALAPPDATA = join(disableRoot, 'LocalAppData')
    await amazonLibraryService.refreshInstalledGames()
    assert.equal(gameRepository.getGame('amazon:amzn1.adg.product.cccc0001')?.installed, true)
    assert.ok(gameRepository.getSnapshot().games.some((entry) => entry.provider === 'amazon'))
    amazonLibraryService.reportDisabled()
    const disabledStatus = amazonLibraryService.getProviderStatus()
    assert.equal(disabledStatus.state, 'idle')
    assert.equal(disabledStatus.connection, 'not-connected')
    assert.equal(
      gameRepository.getSnapshot().games.filter((entry) => entry.provider === 'amazon').length,
      0,
      'disabled provider games must not stay visible'
    )
    const disabledGame = gameRepository.getGame('amazon:amzn1.adg.product.cccc0001')
    assert.equal(disabledGame?.installed, false, 'disabled provider games must not stay launchable')
    console.log('service adapter: disable reconciles imported games to invisible/not-launchable')
  } finally {
    if (originalPlatformDescriptor) Object.defineProperty(process, 'platform', originalPlatformDescriptor)
    if (originalLocalAppData === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = originalLocalAppData
    settingsStore.set('amazonLibraryEnabled', false)
    globalThis.fetch = realFetch
  }
}

// ───────────────── 8. Desinstalar delegando al cliente de Amazon Games ─────────────────

// No hay URI documentado para desinstalar (el esquema público solo documenta
// play/install; Playnite AmazonGameController.cs → AmazonUninstallController
// se limita a abrir el cliente). La capacidad deja de ser 'unavailable'.
const amazonCapability = PROVIDER_INSTALLATION_CAPABILITIES.find((capability) => capability.provider === 'amazon')
assert.ok(amazonCapability)
assert.equal(amazonCapability.uninstall, 'provider')

// El estado 'provider-opened' tras pedir desinstalar se deriva de la
// CAPACIDAD de desinstalación delegada, no de una condición exclusiva de
// Steam: Steam y Amazon delegan en su cliente; Xbox completa en el proceso.
assert.equal(delegatesGameUninstallToProvider('steam'), true)
assert.equal(delegatesGameUninstallToProvider('amazon'), true, 'amazon delegates to its client just like steam')
assert.equal(delegatesGameUninstallToProvider('xbox'), false, 'xbox completes in-process (idle)')
assert.equal(delegatesGameUninstallToProvider('epic'), false)
assert.equal(delegatesGameUninstallToProvider('ubisoft'), false)
console.log('uninstall state: provider-opened derives from the delegated capability for steam AND amazon')

// El panel de detalles debe usar la capacidad delegada y no una comparación
// exclusiva con Steam (revisión R2, hallazgo MEDIO).
const panelSource = readFileSync(
  fileURLToPath(new URL('../src/renderer/src/components/GameDetailPanel.tsx', import.meta.url)),
  'utf8'
)
assert.match(panelSource, /delegatesGameUninstallToProvider\(game\.provider\)/u)
assert.doesNotMatch(
  panelSource,
  /game\.provider === 'steam' \? 'provider-opened'/u,
  "uninstall 'provider-opened' must not depend on a steam-only comparison"
)

// El texto de desinstalación NO promete abrir la página del juego: lo que se
// abre es el cliente genérico del proveedor (compromiso de producto aceptado
// en la revisión R2: no hay URI documentado de desinstalación por juego).
// Guardia en los cuatro idiomas del renderer.
for (const [language, translationFile] of [
  ['en', 'en.ts'],
  ['de', 'translations.ts'],
  ['es', 'es.ts'],
  ['ru', 'ru.ts']
] as const) {
  const translationSource = readFileSync(
    fileURLToPath(new URL(`../src/renderer/src/i18n/${translationFile}`, import.meta.url)),
    'utf8'
  )
  for (const key of [
    'details.uninstall',
    'details.uninstallConfirm',
    'details.uninstalling',
    'details.uninstallProviderOpened',
    'details.uninstallRetry'
  ]) {
    const quoted = translationSource.match(new RegExp(`['"]${key.replace('.', '\\.')}['"]:\\s*['"]([^'"]+)['"]`, 'u'))
    assert.ok(quoted, `${key} must exist in the ${language} translations`)
    if (key === 'details.uninstallProviderOpened') {
      assert.match(
        quoted[1],
        /launcher|lanzador|лаунчер/iu,
        `${language} must say the request continues in the provider client/launcher`
      )
      assert.doesNotMatch(
        quoted[1],
        /\b(juego|game|spiel|игр)/iu,
        `${language} must not promise opening the game's own page`
      )
    }
  }
}
console.log('uninstall copy: 4 languages say "continue in the launcher", none promises the game page')

const uninstallGateGame = {
  id: 'amazon:amzn1.adg.product.aaaa0001',
  provider: 'amazon',
  providerGameId: 'amzn1.adg.product.aaaa0001',
  name: 'Adapted Game',
  installed: true,
  owned: false,
  metadata: {}
} as unknown as Parameters<typeof canRequestGameUninstall>[0]
assert.equal(canRequestGameUninstall(uninstallGateGame), true)
assert.equal(
  canRequestGameUninstall({ ...uninstallGateGame, installed: false }),
  false,
  'uninstalled games stay un-uninstallable'
)
console.log('uninstall: capability provider, gate accepts installed amazon games')

// Resolución del ejecutable del cliente desde el registro (Playnite
// AmazonGames.cs: DisplayName "Amazon Games" + UninstallString con
// "Uninstall Amazon Games.exe" → <InstallLocation>\Amazon Games.exe).
{
  const { amazonClientExecutableFromEntry, findAmazonGamesClientExecutable } = await import(
    '../src/main/amazon/amazonClient.ts'
  )
  assert.equal(
    amazonClientExecutableFromEntry({
      displayName: 'Amazon Games',
      uninstallString: '"C:\\Program Files\\Amazon Games\\Uninstall Amazon Games.exe"',
      installLocation: 'C:\\Program Files\\Amazon Games'
    }),
    'C:\\Program Files\\Amazon Games\\Amazon Games.exe'
  )
  assert.equal(
    amazonClientExecutableFromEntry({ displayName: 'Other App', uninstallString: 'unins000.exe', installLocation: 'C:\\Other' }),
    undefined,
    'registry entries of other apps must not produce candidates'
  )
  assert.equal(
    amazonClientExecutableFromEntry({ displayName: 'Amazon Games', uninstallString: 'unins000.exe', installLocation: 'C:\\Amazon Games' }),
    undefined,
    'entries without the documented uninstaller marker are ignored'
  )
  assert.equal(await findAmazonGamesClientExecutable(), undefined, 'outside Windows there is no client candidate')

  // El launcher delega en el cliente: apertura del exe resuelto y error
  // visible si el cliente no está (estructura, ya que shell es de electron).
  const launcherSource = readFileSync(fileURLToPath(new URL('../src/main/gameLauncher.ts', import.meta.url)), 'utf8')
  const uninstallSlice = launcherSource.slice(
    launcherSource.indexOf('export async function requestGameUninstall'),
    launcherSource.indexOf('export async function launchGame')
  )
  assert.ok(uninstallSlice.length > 0, 'requestGameUninstall must exist')
  assert.match(uninstallSlice, /provider === 'amazon'/u)
  assert.match(uninstallSlice, /findAmazonGamesClientExecutable/u)
  assert.match(uninstallSlice, /shell\.openPath\(/u)
  console.log('uninstall: client resolution from registry + launcher delegation wired')
}

console.log('Amazon Games library verification passed.')
