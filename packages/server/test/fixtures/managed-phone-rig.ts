import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hostKeyCipher, lockedHostCipher } from '../../src/host-key.js'
import { Host } from '../../src/host.js'
import { Logger } from '../../src/log.js'
import { managedCommand } from '../../src/managed-commands.js'
import { managedHostCommand, runningManagedHost } from '../../src/managed-host.js'
import { serve } from '../../src/server.js'
import { StateStore } from '../../src/state.js'
import { askLine, askSecret } from '../../src/terminal-input.js'
import { FakeRuntime } from './fake-runtime.js'

/** The background host's own command line over a whole Host with a fake agent: `<home> [--unlock] <command> …`. */
const [, , home = '', ...rest] = process.argv
const unlock = rest.includes('--unlock')
const [command = '', ...args] = rest.filter(word => !word.startsWith('--'))

const run = async (): Promise<number> => {
  if (command === 'phone' || command === 'account' || command === 'assistants' || command === 'steps') {
    return managedCommand({ host: await runningManagedHost(home), command, args,
      io: { write: text => { process.stdout.write(text) }, interactive: false, ask: askLine } })
  }
  return managedHostCommand({
    command, home, version: '1.2.3', entry: fileURLToPath(import.meta.url), args: [home, ...(unlock ? ['--unlock'] : [])],
    ...(unlock ? { unlock: (signal: AbortSignal) => askSecret('Passphrase: ', signal) } : {}),
    serveHost: async (management, key, deskWriter) => {
      await writeFile(join(home, 'index.html'), 'Fake host')
      const logger = new Logger('fixture', { level: 'error', console: false })
      const host = new Host({
        logger, state: new StateStore(join(home, 'state.json')), deskWriter, version: '1.2.3',
        credentialCipher: key ? hostKeyCipher(key) : await lockedHostCipher(home),
        accountCloudUrl: process.env.HARNESSDESK_CLOUD_URL ?? 'https://cloud.example.com', accountOpenExternal: () => Promise.reject(new Error('No browser.')),
        mobileEnabled: false, phoneLink: { host: '127.0.0.1', port: 0, includeLoopback: true },
      })
      host.register(new FakeRuntime())
      await host.start()
      const running = await serve({ host, logger, uiRoot: home, management })
      return { ...running, close: async () => { await running.close(); await host.dispose() } }
    },
  })
}
try { process.exitCode = await run() }
catch (error) {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n')
  process.exitCode = 1
}
