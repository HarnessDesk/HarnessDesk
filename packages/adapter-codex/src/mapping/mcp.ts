import type { CodexProtocol } from '@harnessdesk/codex'
import type { RuntimeItemStatus } from '@harnessdesk/protocol'

/** A cached tool catalog is not evidence that the server process has started. */
export const mcpStatus = (server: Pick<CodexProtocol.v2.McpServerStatus, 'runtimeStatus' | 'toolsError'>): RuntimeItemStatus | undefined => {
  const id = server.runtimeStatus
  // Older app-servers omit the state; null also means it is unavailable.
  if (id == null) return undefined
  switch (id) {
    case 'notStarted': return { id, label: 'Not started yet', description: 'Starts when first used.' }
    case 'starting': return { id, label: 'Starting' }
    case 'connected': return { id, label: 'Connected' }
    case 'authenticationRequired': return { id, label: 'Sign in needed' }
    case 'failed': return { id, label: 'Failed', ...(server.toolsError ? { description: server.toolsError } : {}) }
    case 'cancelled': return { id, label: 'Cancelled' }
    case 'disabled': return { id, label: 'Disabled' }
  }
}
