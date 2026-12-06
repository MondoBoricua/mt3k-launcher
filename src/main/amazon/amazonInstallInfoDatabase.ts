import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  AMAZON_INSTALL_INFO_RELATIVE,
  AMAZON_LOG,
  type AmazonInstallInfoRow
} from './amazonGamesPolicy'

/**
 * Lector de la base de juegos instalados de la app de Amazon Games.
 *
 * Electron 43 trae Node 24 con `node:sqlite` estable (medido con un probe:
 * `ELECTRON_RUN_AS_NODE=1 electron -e "require('node:sqlite')"` → OK,
 * process.versions.node = 24.18.1). No se añade ninguna dependencia nueva.
 * El `--experimental-sqlite` solo hace falta para el `node` de sistema 22.x
 * que usan los scripts de verificación.
 */

/** La app guarda la base junto a `-wal`/`-shm` cuando usa journal WAL. */
const MAX_ROWS = 4_096

/** Ruta relativa de la base dentro de LOCALAPPDATA (citada: Playnite AmazonGamesLibrary.cs). */
export function amazonInstallInfoDatabasePath(localAppData: string): string {
  return join(localAppData, ...AMAZON_INSTALL_INFO_RELATIVE)
}

export interface AmazonInstallInfoReadResult {
  rows: AmazonInstallInfoRow[]
  /** Ruta realmente leída (la original o la copia temporal). Para diagnóstico. */
  source: 'database' | 'temporary-copy'
}

interface SqliteHandle {
  prepare(sql: string): { all(): unknown[] }
  close(): void
}

function openHandle(path: string, readOnly: boolean): SqliteHandle {
  // `options` debe omitirse (no `undefined`) en los runtimes estrictos.
  return (
    readOnly
      ? new DatabaseSync(path, { readOnly: true })
      : new DatabaseSync(path)
  ) as unknown as SqliteHandle
}

function readRows(handle: SqliteHandle): AmazonInstallInfoRow[] {
  const rows = handle
    .prepare(
      'SELECT "Id", "ProductTitle", "InstallDirectory", "Installed" FROM "DbSet" WHERE "Installed" = 1'
    )
    .all()
  if (rows.length > MAX_ROWS) throw new Error(`Amazon install database exceeds ${MAX_ROWS} rows`)
  return rows as AmazonInstallInfoRow[]
}

export function isAmazonSqliteReaderAvailable(): boolean {
  return typeof DatabaseSync === 'function'
}

/**
 * Lee las filas instaladas en SOLO LECTURA. Si la base está bloqueada por la
 * app (SQLITE_BUSY o recuperación WAL), copia la base y sus archivos de
 * journal a un directorio temporal y lee la copia: la original nunca se
 * escribe. Lanza un error descriptivo si la base no existe o no es válida.
 */
export function readAmazonInstallInfoRows(databasePath: string): AmazonInstallInfoReadResult {
  if (!existsSync(databasePath)) {
    throw new Error('Amazon Games install database not found')
  }

  // SQLite difiere el bloqueo hasta la primera lectura: el fallo puede llegar
  // al abrir o al leer. Ambos caminos caen en la copia temporal.
  try {
    const handle = openHandle(databasePath, true)
    try {
      return { rows: readRows(handle), source: 'database' }
    } finally {
      try {
        handle.close()
      } catch {
        // El cierre nunca debe enmascarar el resultado de la lectura.
      }
    }
  } catch {
    // La base está bloqueada o necesita recuperación: se lee una copia.
  }

  // Todo el ciclo de vida del temporal vive dentro de un try/finally: si
  // falla una copia (cierre del cliente con sidecars a medias) o la apertura
  // de la copia, el directorio temporal se limpia igualmente.
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'mt3k-amazon-'))
  try {
    const copyPath = join(temporaryDirectory, 'GameInstallInfo.sqlite')
    copyFileSync(databasePath, copyPath)
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${databasePath}${suffix}`
      if (existsSync(sidecar)) copyFileSync(sidecar, `${copyPath}${suffix}`)
    }
    // La copia es desechable: se permite que SQLite recupere el journal en
    // ella. La base original permanece intacta y sin escrituras.
    const handle = openHandle(copyPath, false)
    try {
      return { rows: readRows(handle), source: 'temporary-copy' }
    } finally {
      try {
        handle.close()
      } catch {
        // El cierre nunca debe enmascarar el resultado de la lectura.
      }
    }
  } finally {
    try {
      rmSync(temporaryDirectory, { recursive: true, force: true })
    } catch (error) {
      console.warn(`${AMAZON_LOG} temporary copy cleanup failed`, error)
    }
  }
}
