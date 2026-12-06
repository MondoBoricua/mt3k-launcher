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
 *
 * El original JAMÁS se abre: aun con `readOnly: true`, SQLite crea `-wal` y
 * `-shm` junto a la base si el directorio es escribible (medido en la revisión
 * R2 con el Electron del proyecto). El directorio de la app no debe cambiar ni
 * un archivo ni un mtime ni un hash, así que toda lectura pasa por una copia
 * temporal desechable de la base y de los sidecars que existan.
 */

/** La app guarda la base junto a `-wal`/`-shm` cuando usa journal WAL. */
const MAX_ROWS = 4_096

/** Sidecars que acompañan a la base y viajan con la copia si existen. */
const SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'] as const

/**
 * Si la copia sale inconsistente (el cliente de Amazon estaba escribiendo a
 * medias) se reintenta una vez con copia nueva; si tampoco cuadra, error
 * visible de fuente no disponible (el servicio lo convierte en estado error
 * con issue 'source-unavailable').
 */
const COPY_ATTEMPTS = 2

/** Ruta relativa de la base dentro de LOCALAPPDATA (citada: Playnite AmazonGamesLibrary.cs). */
export function amazonInstallInfoDatabasePath(localAppData: string): string {
  return join(localAppData, ...AMAZON_INSTALL_INFO_RELATIVE)
}

export interface AmazonInstallInfoReadResult {
  rows: AmazonInstallInfoRow[]
  /** Origen de las filas: siempre una copia temporal desechable. */
  source: 'temporary-copy'
}

interface SqliteHandle {
  prepare(sql: string): { all(): unknown[] }
  close(): void
}

function openTemporaryCopyHandle(copyPath: string): SqliteHandle {
  // La copia es propia y desechable: se abre sin readOnly para que SQLite
  // recupere el journal/WAL DENTRO del temporal, nunca junto al original.
  return new DatabaseSync(copyPath) as unknown as SqliteHandle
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
 * Lee las filas instaladas sin tocar el directorio de la app. Copia la base y
 * sus sidecars (-wal, -shm, -journal) a un temporal propio, abre y lee SOLO la
 * copia y borra el temporal en finally (también si la copia o la lectura
 * fallan). El original nunca se abre ni se escribe.
 */
export function readAmazonInstallInfoRows(databasePath: string): AmazonInstallInfoReadResult {
  if (!existsSync(databasePath)) {
    throw new Error('Amazon Games install database not found')
  }

  let lastError: unknown
  for (let attempt = 0; attempt < COPY_ATTEMPTS; attempt += 1) {
    const temporaryDirectory = mkdtempSync(join(tmpdir(), 'mt3k-amazon-'))
    try {
      const copyPath = join(temporaryDirectory, 'GameInstallInfo.sqlite')
      copyFileSync(databasePath, copyPath)
      for (const suffix of SIDECAR_SUFFIXES) {
        const sidecar = `${databasePath}${suffix}`
        if (existsSync(sidecar)) copyFileSync(sidecar, `${copyPath}${suffix}`)
      }
      const handle = openTemporaryCopyHandle(copyPath)
      try {
        return { rows: readRows(handle), source: 'temporary-copy' }
      } finally {
        try {
          handle.close()
        } catch {
          // El cierre nunca debe enmascarar el resultado de la lectura.
        }
      }
    } catch (attemptError) {
      // Copia inconsistente o ilegible (cliente escribiendo a medias, base
      // corrupta): se reintenta con una copia nueva; el temporal de este
      // intento se limpia en el finally de abajo antes del siguiente intento.
      lastError = attemptError
    } finally {
      try {
        rmSync(temporaryDirectory, { recursive: true, force: true })
      } catch (cleanupError) {
        console.warn(`${AMAZON_LOG} temporary copy cleanup failed`, cleanupError)
      }
    }
  }

  const detail = lastError instanceof Error ? lastError.message : String(lastError)
  throw new Error(
    `Amazon Games install database source is unavailable after ${COPY_ATTEMPTS} copy attempts: ${detail}`
  )
}
