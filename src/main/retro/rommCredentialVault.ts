import type { RommAuthCredentials, RommAuthMode } from '../../shared/rommPolicy'

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/u
const MAX_TOKEN_LENGTH = 4096
const MAX_USERNAME_LENGTH = 256
const MAX_PASSWORD_LENGTH = 1024

export function normalizeRommCredentials(value: unknown): RommAuthCredentials {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Invalid RomM credentials')
  }
  const candidate = value as Record<string, unknown>
  const authMode = candidate.authMode
  if (authMode === 'token') {
    if (typeof candidate.token !== 'string') throw new Error('Invalid RomM API token')
    const token = candidate.token.trim()
    if (!token || token.length > MAX_TOKEN_LENGTH || CONTROL_CHARS.test(token)) {
      throw new Error('Invalid RomM API token')
    }
    return { authMode: 'token', token }
  }
  if (authMode === 'basic') {
    if (typeof candidate.username !== 'string' || typeof candidate.password !== 'string') {
      throw new Error('Invalid RomM username or password')
    }
    const username = candidate.username.trim()
    const password = candidate.password
    if (
      !username ||
      username.length > MAX_USERNAME_LENGTH ||
      CONTROL_CHARS.test(username) ||
      username.includes(':')
    ) {
      throw new Error('Invalid RomM username')
    }
    if (!password || password.length > MAX_PASSWORD_LENGTH || CONTROL_CHARS.test(password)) {
      throw new Error('Invalid RomM password')
    }
    return { authMode: 'basic', username, password }
  }
  throw new Error('Unsupported RomM authentication mode')
}

export interface RommCredentialVaultStatus {
  configured: boolean
  authMode?: RommAuthMode
  username?: string
  secureStorageAvailable: boolean
}

export interface RommCredentialVaultDependencies {
  encryptionAvailable: () => boolean
  encrypt: (value: string) => string
  decrypt: (payload: string) => string
  readEncrypted: () => unknown
  writeEncrypted: (payload: string) => void
  clearEncrypted: () => void
}

/**
 * Pure fail-closed credential vault for RomM (mirrors RetroAchievementsCredentialVault).
 * Keeps encryption/decryption and validation testable without Electron or touching
 * the real OS keychain.
 */
export class RommCredentialVault {
  private readonly dependencies: RommCredentialVaultDependencies

  constructor(dependencies: RommCredentialVaultDependencies) {
    this.dependencies = dependencies
  }

  private encryptionAvailable(): boolean {
    try {
      return this.dependencies.encryptionAvailable()
    } catch {
      return false
    }
  }

  getCredentials(): RommAuthCredentials | undefined {
    const encryptionAvailable = this.encryptionAvailable()
    const encrypted = this.dependencies.readEncrypted()
    if (!encryptionAvailable || typeof encrypted !== 'string' || !encrypted) {
      return undefined
    }
    try {
      const decrypted = this.dependencies.decrypt(encrypted)
      const parsed: unknown = JSON.parse(decrypted)
      return normalizeRommCredentials(parsed)
    } catch {
      this.dependencies.clearEncrypted()
      return undefined
    }
  }

  getStatus(): RommCredentialVaultStatus {
    const secureStorageAvailable = this.encryptionAvailable()
    const credentials = this.getCredentials()
    if (!credentials) {
      return { configured: false, secureStorageAvailable }
    }
    return {
      configured: true,
      authMode: credentials.authMode,
      username: credentials.authMode === 'basic' ? credentials.username : undefined,
      secureStorageAvailable
    }
  }

  setCredentials(value: unknown): RommCredentialVaultStatus {
    const credentials = normalizeRommCredentials(value)
    if (!this.encryptionAvailable()) {
      throw new Error('Secure credential storage is unavailable')
    }
    this.dependencies.writeEncrypted(this.dependencies.encrypt(JSON.stringify(credentials)))
    return {
      configured: true,
      authMode: credentials.authMode,
      username: credentials.authMode === 'basic' ? credentials.username : undefined,
      secureStorageAvailable: true
    }
  }

  clear(): RommCredentialVaultStatus {
    this.dependencies.clearEncrypted()
    return {
      configured: false,
      secureStorageAvailable: this.encryptionAvailable()
    }
  }
}
