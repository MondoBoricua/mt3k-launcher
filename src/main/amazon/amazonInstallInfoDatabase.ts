import { closeSync, copyFileSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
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
 * temporal desechable de la base y de los sidecars que existan, validada con
 * una huella del conjunto origen antes y después de copiar (revisión R3): si
 * el conjunto cambió dentro de la ventana de copia, la copia se descarta y se
 * reintenta una vez; si vuelve a moverse, error visible de fuente no
 * disponible.
 */

/** La app guarda la base junto a `-wal`/`-shm` cuando usa journal WAL. */
const MAX_ROWS = 4_096

/** Sidecars que acompañan a la base y viajan con la copia si existen. */
const SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'] as const

/**
 * Si la copia sale inconsistente (el cliente de Amazon estaba escribiendo a
 * medias, o el conjunto principal+sidecars cambió DENTRO de la ventana de
 * copia: p. ej. un checkpoint TRUNCATE entre la copia del .sqlite y la del
 * -wal deja una copia válida pero VIEJA) se descarta y se reintenta una vez
 * con copia nueva; si tampoco cuadra, error visible de fuente no disponible
 * (el servicio lo convierte en estado error con issue 'source-unavailable').
 * Nunca se devuelve como éxito una copia que no retrate un mismo instante.
 */
const COPY_ATTEMPTS = 2

/**
 * Huella del conjunto origen en un instante (principal + sidecars que
 * existan): existencia, tamaño y mtimeMs de cada archivo, y para el
 * principal además los bytes del encabezado SQLite que cambian con cada
 * escritura comprometida: file change counter (24-27) y
 * version-valid-for + versión (92-99). La copia solo es válida si la huella
 * ANTES de copiar coincide EXACTAMENTE con la DESPUÉS: un tamaño o un mtime
 * puede quedar igual por coincidencia de granularidad, pero si algún campo
 * difiere la fuente se movió a mitad de la copia y el retrato es de dos
 * instantes distintos. Ante la duda (archivo que desaparece u encabezado
 * ilegible durante la propia observación) la entrada se marca inestable con
 * un token único por captura, que nunca coincide consigo misma → reintento.
 */

/** Bytes del encabezado SQLite que se leen para los marcadores (0-99). */
const SQLITE_HEADER_BYTES = 100

/** Rangos del encabezado: change counter (24-27) y version-valid-for (92-99). */
const SQLITE_HEADER_MARKER_RANGES: ReadonlyArray<readonly [number, number]> = [
  [24, 28],
  [92, 100]
]

/** Lee del principal (solo lectura, el original no se modifica nunca) los
 * bytes 24-27 y 92-99 del encabezado, como hex estable para la huella. */
function sqliteHeaderMarkers(databasePath: string): string {
  const fd = openSync(databasePath, 'r')
  try {
    const header = Buffer.alloc(SQLITE_HEADER_BYTES)
    const bytesRead = readSync(fd, header, 0, SQLITE_HEADER_BYTES, 0)
    const markers = SQLITE_HEADER_MARKER_RANGES.map(([start, end]) =>
      header.subarray(start, end).toString('hex')
    ).join('-')
    return `${bytesRead}:${markers}`
  } finally {
    closeSync(fd)
  }
}

/** SHA-256 del contenido completo, leído en solo lectura. Hace que la huella
 * no dependa de mtime: un checkpoint seguido de una escritura cambia el
 * contenido del principal o del WAL aunque tamaño y mtime coincidan. */
function contentDigest(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/** El -shm es un índice que cambia con cada lector y SQLite lo reconstruye
 * desde el WAL al abrir la copia, así que no se compara su contenido. */
const CONTENT_HASHED_SUFFIXES: ReadonlySet<string> = new Set(['-wal', '-journal'])

/** Huella serializada del conjunto origen; dos capturas iguales = el
 * conjunto completo (principal y sidecars) quedó estable entre ambas. */
function captureSourceFingerprint(databasePath: string, instabilityToken: string): string {
  const files: ReadonlyArray<readonly [string, boolean, boolean]> = [
    [databasePath, true, true],
    ...SIDECAR_SUFFIXES.map((suffix): readonly [string, boolean, boolean] => [
      `${databasePath}${suffix}`,
      false,
      CONTENT_HASHED_SUFFIXES.has(suffix)
    ])
  ]
  const entries: string[] = []
  for (const [path, includeHeader, hashContent] of files) {
    if (!existsSync(path)) {
      entries.push('absent')
      continue
    }
    let stats: { size: number; mtimeMs: number }
    try {
      stats = statSync(path)
    } catch {
      // Desapareció entre existsSync y statSync: inestable por definición.
      entries.push(`unstable:${instabilityToken}`)
      continue
    }
    let markers = ''
    if (includeHeader) {
      try {
        markers = `:${sqliteHeaderMarkers(path)}`
      } catch {
        // Ante la duda, conservador: encabezado ilegible = inestable.
        entries.push(`unstable:${instabilityToken}`)
        continue
      }
    }
    let digest = ''
    if (hashContent) {
      try {
        digest = `:${contentDigest(path)}`
      } catch {
        // Ante la duda, conservador: contenido ilegible = inestable.
        entries.push(`unstable:${instabilityToken}`)
        continue
      }
    }
    entries.push(`${stats.size}:${stats.mtimeMs}${markers}${digest}`)
  }
  return entries.join('|')
}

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
 * sus sidecars (-wal, -shm, -journal) a un temporal propio SOLO si el
 * conjunto origen completa la copia sin cambiar (huella antes/después:
 * existencia, tamaño, mtime y, para el principal, los bytes 24-27 y 92-99
 * del encabezado), abre y lee SOLO la copia y borra el temporal en finally
 * (también si la copia o la lectura fallan). El original nunca se abre ni se
 * escribe.
 */
export function readAmazonInstallInfoRows(databasePath: string): AmazonInstallInfoReadResult {
  if (!existsSync(databasePath)) {
    throw new Error('Amazon Games install database not found')
  }

  let lastError: unknown
  for (let attempt = 0; attempt < COPY_ATTEMPTS; attempt += 1) {
    const temporaryDirectory = mkdtempSync(join(tmpdir(), 'mt3k-amazon-'))
    try {
      // Huella ANTES de copiar: el principal y los sidecars deben pertenecer
      // al MISMO instante lógico. Si la huella DESPUÉS de copiar difiere
      // (checkpoint TRUNCATE del cliente dentro de la ventana, escritura a
      // medias…), la copia puede ser una base SQLite válida pero VIEJA: se
      // descarta y se reintenta; nunca se devuelve como éxito parcial.
      const fingerprintBefore = captureSourceFingerprint(databasePath, `attempt-${attempt}-before`)
      const copyPath = join(temporaryDirectory, 'GameInstallInfo.sqlite')
      copyFileSync(databasePath, copyPath)
      for (const suffix of SIDECAR_SUFFIXES) {
        const sidecar = `${databasePath}${suffix}`
        if (existsSync(sidecar)) copyFileSync(sidecar, `${copyPath}${suffix}`)
      }
      const fingerprintAfter = captureSourceFingerprint(databasePath, `attempt-${attempt}-after`)
      if (fingerprintBefore !== fingerprintAfter) {
        throw new Error(
          `Amazon install database changed while it was copied (main and sidecars are not from a single instant): before [${fingerprintBefore}] != after [${fingerprintAfter}]`
        )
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
