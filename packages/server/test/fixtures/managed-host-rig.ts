import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Logger } from '../../src/log.js'
import { serve } from '../../src/server.js'

const [, , home = '', command = ''] = process.argv
const { managedHostCommand } = await import('../../src/managed-host.js')
process.exitCode = await managedHostCommand({
  command, home, version: '1.2.3', entry: fileURLToPath(import.meta.url), args: [home],
  serveHost: async management => {
    await writeFile(join(home, 'index.html'), 'Fake host')
    const running = await serve({
      // Only what a window needs to connect.
      host: { addBroadcaster: () => () => {}, syncPayload: () => ({}), editorPlaneNotification: () => ({}),
        teamNotifications: () => [], pendingApprovalEvents: () => [] } as unknown as Parameters<typeof serve>[0]['host'],
      logger: new Logger('fixture', { console: false }),
      uiRoot: home,
      management,
    })
    return running
  },
})
