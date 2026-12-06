import { safeStorage } from 'electron'
import Store from 'electron-store'
import type { RommCredentialInput, RommCredentialStatus } from '@shared/ipc'
import type { RommAuthCredentials } from '@shared/rommPolicy'
import { RommCredentialVault } from './rommCredentialVault'

interface EncryptedRommCredentialStore {
  payload?: string
}

const credentialStore = new Store<EncryptedRommCredentialStore>({
  name: 'orbit-romm-auth',
  defaults: {}
})

const vault = new RommCredentialVault({
  encryptionAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: (value) => safeStorage.encryptString(value).toString('base64'),
  decrypt: (payload) => safeStorage.decryptString(Buffer.from(payload, 'base64')),
  readEncrypted: () => credentialStore.get('payload'),
  writeEncrypted: (payload) => credentialStore.set('payload', payload),
  clearEncrypted: () => credentialStore.delete('payload')
})

export const rommCredentials = {
  getCredentials(): RommAuthCredentials | undefined {
    try {
      return vault.getCredentials()
    } catch {
      return undefined
    }
  },

  getStatus(): RommCredentialStatus {
    try {
      return vault.getStatus()
    } catch {
      return { configured: false, secureStorageAvailable: false }
    }
  },

  setCredentials(input: RommCredentialInput | unknown): RommCredentialStatus {
    return vault.setCredentials(input)
  },

  clear(): RommCredentialStatus {
    return vault.clear()
  }
}
