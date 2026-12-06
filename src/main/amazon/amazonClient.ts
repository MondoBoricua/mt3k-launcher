import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { win32 as path } from 'node:path'
import { promisify } from 'node:util'
import { AMAZON_LOG } from './amazonGamesPolicy'

/**
 * Localiza el ejecutable del cliente de Amazon Games para delegarle acciones
 * del usuario (p. ej. desinstalar un juego).
 *
 * No existe un URI documentado para desinstalar: el esquema público de la app
 * solo documenta `amazon-games://play/<id>` y `amazon-games://install/<id>`
 * (fuente: Playnite AmazonGameController.cs; su AmazonUninstallController no
 * usa URI, arranca el cliente y observa la base hasta que la fila desaparece).
 * Se sigue el mismo criterio: abrir `Amazon Games.exe`. Playnite resuelve ese
 * ejecutable desde las entradas de desinstalación del registro de Windows con
 * DisplayName "Amazon Games" y UninstallString que contiene
 * "Uninstall Amazon Games.exe", y lo une con InstallLocation
 * (fuente: Playnite AmazonGames.cs → ClientExecPath / InstallationPath).
 */

const execFileAsync = promisify(execFile)

/** Ejecutable principal del cliente (Playnite AmazonGames.cs → ClientExecPath). */
const AMAZON_CLIENT_EXECUTABLE = 'Amazon Games.exe'
/** Marcador del desinstalador en UninstallString (Playnite AmazonGames.cs). */
const AMAZON_CLIENT_UNINSTALL_MARKER = 'Uninstall Amazon Games.exe'
/** DisplayName exacto de la entrada de desinstalación (Playnite AmazonGames.cs). */
const AMAZON_CLIENT_DISPLAY_NAME = 'Amazon Games'

/** Raíces de desinstalación por máquina y por usuario (patrón remotePlay.ts). */
const UNINSTALL_REGISTRY_ROOTS = [
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
] as const

export interface AmazonClientRegistryEntry {
  displayName?: string
  uninstallString?: string
  installLocation?: string
}

async function runRegistry(args: readonly string[]): Promise<string> {
  if (process.platform !== 'win32') return ''
  try {
    const result = await execFileAsync('reg.exe', [...args], {
      windowsHide: true,
      timeout: 5_000,
      maxBuffer: 2 * 1024 * 1024
    })
    return result.stdout
  } catch {
    // La clave puede no existir o reg.exe puede fallar: sin candidatos.
    return ''
  }
}

/** Claves HKEY_* listadas por `reg query … /s /f … /d` (patrón remotePlay.ts). */
export function amazonUninstallRegistryKeys(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^HKEY_(?:CURRENT_USER|LOCAL_MACHINE)\\/i.test(line))
}

/** Valores REG_SZ de una consulta puntual de clave (patrón remotePlay.ts). */
export function amazonRegistryValue(output: string, name: string): string | undefined {
  const pattern = new RegExp(`^\\s*${name}\\s+REG_(?:SZ|EXPAND_SZ)\\s+(.+)$`, 'im')
  return pattern.exec(output)?.[1]?.trim().replace(/^"|"$/g, '')
}

/** Entrada de desinstalación a partir de la consulta puntual de su clave. */
export function amazonClientRegistryEntryFromDetail(output: string): AmazonClientRegistryEntry {
  return {
    displayName: amazonRegistryValue(output, 'DisplayName'),
    uninstallString: amazonRegistryValue(output, 'UninstallString'),
    installLocation: amazonRegistryValue(output, 'InstallLocation')
  }
}

/**
 * Ruta del cliente a partir de una entrada de desinstalación. Solo las
 * entradas de Amazon Games con su desinstalador documentado cuentan
 * (mismo filtro que Playnite AmazonGames.cs → InstallationPath).
 */
export function amazonClientExecutableFromEntry(
  entry: AmazonClientRegistryEntry
): string | undefined {
  if (entry.displayName?.trim() !== AMAZON_CLIENT_DISPLAY_NAME) return undefined
  if (!entry.uninstallString?.includes(AMAZON_CLIENT_UNINSTALL_MARKER)) return undefined
  const installLocation = entry.installLocation?.trim()
  // Las rutas del registro son Windows con independencia del host que las
  // componga (el launcher ya usa node:path/win32 para esto).
  return installLocation ? path.join(installLocation, AMAZON_CLIENT_EXECUTABLE) : undefined
}

/**
 * Ruta del cliente instalado buscando en el registro de Windows (HKCU y
 * HKLM/WOW6432Node). Devuelve undefined fuera de Windows o si la app no
 * está instalada; el llamador decide el error visible.
 */
export async function findAmazonGamesClientExecutable(): Promise<string | undefined> {
  const searches = await Promise.all(
    UNINSTALL_REGISTRY_ROOTS.map((root) =>
      runRegistry(['query', root, '/s', '/f', AMAZON_CLIENT_UNINSTALL_MARKER, '/d'])
    )
  )
  const keys = [...new Set(searches.flatMap(amazonUninstallRegistryKeys))].slice(0, 12)
  if (keys.length === 0) return undefined
  const details = await Promise.all(keys.map((key) => runRegistry(['query', key])))
  const candidates = details
    .map(amazonClientRegistryEntryFromDetail)
    .map(amazonClientExecutableFromEntry)
    .filter((executable): executable is string => Boolean(executable))
  const executable = candidates.find((candidate) => existsSync(candidate))
  if (!executable && candidates.length > 0) {
    console.warn(`${AMAZON_LOG} client candidates exist but none is on disk`)
  }
  return executable
}
