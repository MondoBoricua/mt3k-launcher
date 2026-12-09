import './legacyUserDataPath'
import { app } from 'electron'
import { diagnosticLog } from './diagnosticLogStartup'
import { runStartupDataBackup } from './dataBackup'

let done = false

/**
 * Called by the process that won the single-instance lock, before it opens any
 * store: that process is the only one that goes on to open the launcher, also
 * when Windows started it as the background agent. A second process never
 * reaches this, so two of them cannot repair the same file at once.
 */
export function runStartupDataBackupAfterLock(): void {
  if (done) return
  done = true
  const { restored, setAside, snapshot, pruned, errors } = runStartupDataBackup(app.getPath('userData'), new Date())
  const needsAttention = restored.length > 0 || setAside.length > 0 || errors.length > 0
  void diagnosticLog.write(
    needsAttention ? 'warn' : 'info',
    `[backup] ${JSON.stringify({ restored, setAside, snapshot, pruned, errors })}`
  )
}
