/**
 * Amazon Games: decisiones puras (sin disco, red ni Electron).
 * La app de Amazon Games registra sus juegos instalados en una base SQLite
 * local que se abre en solo lectura; aquí solo se valida y normaliza lo que
 * contiene. Fuentes citadas en el informe (Playnite AmazonGamesLibrary y
 * Vortex game-detection).
 */

export const AMAZON_LOG = '[amazon]'

/** Ruta relativa de la base dentro de LOCALAPPDATA (citada: Playnite AmazonGamesLibrary.cs). */
export const AMAZON_INSTALL_INFO_RELATIVE = ['Amazon Games', 'Data', 'Games', 'Sql', 'GameInstallInfo.sqlite'] as const

/** URI público de la app para lanzar un juego instalado (citado: AmazonGamesLibrary.cs L80). */
export const AMAZON_PLAY_URI_PREFIX = 'amazon-games://play/'
/** URI público para abrir la app en la instalación del juego (citado: AmazonGameController.cs). */
export const AMAZON_INSTALL_URI_PREFIX = 'amazon-games://install/'

/**
 * IDs observados: `amzn1.adg.product.<uuid>` (citado: Vortex game-detection).
 * La validación es deliberadamente tolerante: prefijo alfanumérico con
 * separadores `.`, `-`, `_`, `:` y tope de longitud.
 */
const AMAZON_GAME_ID_PATTERN = /^[a-z0-9][a-z0-9._:-]{3,511}$/i

/** Nombres de proceso del cliente citados (AmazonGames.cs / AmazonGameController.cs). */
export const AMAZON_CLIENT_PROCESS_NAMES = [
  'amazon games.exe',
  'amazon games ui.exe',
  'amazon games services.exe'
] as const

export interface AmazonInstallInfoRow {
  Id?: unknown
  ProductTitle?: unknown
  InstallDirectory?: unknown
  Installed?: unknown
}

export interface AmazonLibraryGame {
  providerGameId: string
  name: string
  installDir: string
  metadata: {
    platforms: ['windows']
    launchUri: string
  }
}

export interface AmazonGamesDiscovery {
  games: Map<string, AmazonLibraryGame>
  complete: boolean
}

function safeText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text || text.length > 2_048 || /[\u0000-\u001f\u007f-\u009f]/.test(text)) return undefined
  return text
}

export function amazonGameId(value: unknown): string | undefined {
  const id = safeText(value)
  return id && AMAZON_GAME_ID_PATTERN.test(id) ? id : undefined
}

/** Misma limpieza de marcas ™®© que el resto de proveedores (Playnite: RemoveTrademarks). */
export function amazonGameTitle(value: unknown): string | undefined {
  const title = safeText(value)?.replace(/[™®©]/g, '').trim()
  return title || undefined
}

export function amazonGamesPlayUri(providerGameId: string): string {
  return `${AMAZON_PLAY_URI_PREFIX}${encodeURIComponent(providerGameId)}`
}

export function amazonGamesInstallUri(providerGameId: string): string {
  return `${AMAZON_INSTALL_URI_PREFIX}${encodeURIComponent(providerGameId)}`
}

import { isAbsolute } from 'node:path'

/**
 * Normaliza las filas crudas de `DbSet`. `directoryExists` se inyecta para
 * mantener la política pura: una fila instalada cuya carpeta ya no existe
 * no entra a la biblioteca (mismo criterio que Playnite `Directory.Exists`).
 */
export function normalizeAmazonGames(
  value: unknown,
  directoryExists: (installDir: string) => boolean
): AmazonGamesDiscovery {
  const games = new Map<string, AmazonLibraryGame>()
  const rows = Array.isArray(value) ? value : []

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const record = row as AmazonInstallInfoRow
    // La app marca la fila con Installed = 1; cualquier otro valor no cuenta.
    if (record.Installed !== 1 && record.Installed !== '1') continue
    const providerGameId = amazonGameId(record.Id)
    const name = amazonGameTitle(record.ProductTitle)
    const rawInstallDir = safeText(record.InstallDirectory)
    if (!providerGameId || !name || !rawInstallDir) continue
    // La app registra rutas absolutas (Windows en producción); se rechaza
    // cualquier ruta relativa que llegue a la base. El separador final se
    // quita antes de validar la carpeta.
    const installDir = rawInstallDir.replace(/[\\/]+$/, '')
    if (!isAbsolute(installDir)) continue
    if (!directoryExists(installDir)) continue
    games.set(providerGameId, {
      providerGameId,
      name,
      installDir,
      metadata: {
        platforms: ['windows'],
        launchUri: amazonGamesPlayUri(providerGameId)
      }
    })
  }

  return { games, complete: true }
}

/**
 * La función es Windows-only: en otros sistemas el snapshot la lee apagada y
 * el setter rechaza encenderla (mismo contrato que fsr4LiteEnabled).
 */
export function amazonLibraryEnabledInSnapshot(enabled: unknown, platform: NodeJS.Platform): boolean {
  return platform === 'win32' && enabled === true
}

export type AmazonLibraryActivationDecision = 'accept' | 'reject-non-windows'

export function decideAmazonLibraryActivation(enabled: unknown, platform: NodeJS.Platform): AmazonLibraryActivationDecision {
  if (enabled === true && platform !== 'win32') return 'reject-non-windows'
  return 'accept'
}

/** Estado del proveedor: la función apagada no escanea y se reporta no conectada. */
export function amazonLibraryScanAllowed(input: { enabled: unknown; platform: NodeJS.Platform }): boolean {
  return input.platform === 'win32' && input.enabled === true
}
