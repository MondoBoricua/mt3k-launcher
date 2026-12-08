import './legacyUserDataPath'
import { app } from 'electron'
import { diagnosticLog } from './diagnosticLogStartup'
import { runStartupDataBackup, type DataBackupReport } from './dataBackup'
import {
  ORBIT_AGENT_ARGUMENT,
  ORBIT_AGENT_SHUTDOWN_ARGUMENT,
  hasOrbitProcessArgument
} from './orbitServiceProtocol'

// Imported before any module that opens a store, and only in the launcher
// itself: the background agent shares the same data folder.
const isAgentProcess =
  hasOrbitProcessArgument(process.argv, ORBIT_AGENT_ARGUMENT) ||
  hasOrbitProcessArgument(process.argv, ORBIT_AGENT_SHUTDOWN_ARGUMENT)

export const startupDataBackup: DataBackupReport | undefined = isAgentProcess
  ? undefined
  : runStartupDataBackup(app.getPath('userData'), new Date())

if (startupDataBackup) {
  const { restored, setAside, snapshot, pruned, errors } = startupDataBackup
  const needsAttention = restored.length > 0 || setAside.length > 0 || errors.length > 0
  void diagnosticLog.write(
    needsAttention ? 'warn' : 'info',
    `[backup] ${JSON.stringify({ restored, setAside, snapshot, pruned, errors })}`
  )
}
