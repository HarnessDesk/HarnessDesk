#!/usr/bin/env node
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { accountCloudUrl, accountStayCloudUrl, runsFromCheckout } from './cloud-origin.js'
import type { ManagedDoor } from './managed-host.js'

const usage = `Usage: harnessdesk-host [start|status|stop] [options]

Start, inspect or stop one background host in its data directory.
Run without a command to serve a foreground development host.
Requires Node.js 22.19 or later.

Options:
  -h, --help             Print this usage and exit
  --port <number>        Listen on this port (default: HARNESSDESK_PORT or 0)
  --ui <directory>       Serve this UI directory
  --log-level <level>    Log level (debug or info; default: info)
  --codex-binary <path>  Use this runtime binary
  --phone-link           Listen for paired phones (foreground only)
  --phone-port <number>  Port for the phone link (default: HARNESSDESK_PHONE_PORT or 0)
  --phone-loopback       Also offer 127.0.0.1 in pairing codes
`

const options = {
  help: { type: 'boolean', short: 'h' },
  port: { type: 'string' }, ui: { type: 'string' },
  'log-level': { type: 'string' }, 'codex-binary': { type: 'string' },
  'phone-link': { type: 'boolean' }, 'phone-port': { type: 'string' }, 'phone-loopback': { type: 'boolean' },
} as const

const here = dirname(fileURLToPath(import.meta.url))
const main = async (): Promise<number> => {
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 19)) {
    process.stderr.write('HarnessDesk host requires Node.js 22.19 or later.\n')
    return 69
  }
  let parsed
  try { parsed = parseArgs({ options, allowPositionals: true, tokens: true }) }
  catch (error) { process.stderr.write(`${String(error)}\n\n${usage}`); return 2 }
  const { values, positionals, tokens } = parsed
  if (values.help) { process.stdout.write(usage); return 0 }
  const command = positionals[0]
  if (positionals.length > 1 || (command && !['start', 'status', 'stop', '__managed-serve'].includes(command))) {
    throw new Error(usage)
  }
  const managed = command !== undefined
  if (managed && process.platform !== 'darwin' && process.platform !== 'linux') {
    throw new Error('The background host is available on Linux and macOS.')
  }
  if (managed && (values['phone-link'] || values['phone-port'] || values['phone-loopback'])) {
    throw new Error('Mobile is not available on this machine in background host mode.')
  }
  const uiRoot = resolve(values.ui ?? (await stat(resolve(here, '../../ui')).catch(() => null)
    ? resolve(here, '../../ui') : resolve(here, '../../../ui/dist')))
  const version = managed ? await readFile(resolve(here, '../../host-version'), 'utf8').then(value => value.trim(),
    async () => (JSON.parse(await readFile(resolve(here, '../../../desktop/package.json'), 'utf8')) as { version: string }).version) : '0.1.0'
  const home = resolve(process.env['HARNESSDESK_HOME'] ?? join(homedir(), managed ? '.harnessdesk-host' : '.harnessdesk'))
  if (managed) process.env['HARNESSDESK_HOME'] = home

  const serveHost = async (management?: ManagedDoor) => {
    if (managed && !await stat(join(uiRoot, 'index.html')).then(info => info.isFile(), () => false)) {
      throw new Error('The host interface is missing. Install the complete archive.')
    }
    const { createDefaultHost, loadBuiltinPlugins } = await import('./bootstrap.js')
    const { recordCrash } = await import('./crash.js')
    const { openClientDoor } = await import('./client-door.js')
    const { serve } = await import('./server.js')
    process.on('uncaughtException', error => {
      try { recordCrash('uncaughtException', error) }
      finally { process.exit(1) }
    })
    process.on('unhandledRejection', reason => recordCrash('unhandledRejection', reason))

    const { host, logger, extensions } = createDefaultHost({
      stateDir: home, version, headlessMachine: managed,
      logLevel: values['log-level'] === 'debug' ? 'debug' : 'info',
      codexBinaryPath: values['codex-binary'] ?? null,
      leadEnabled: process.env['HARNESSDESK_LEAD'] === '1',
      mobileEnabled: !managed && (values['phone-link'] === true || process.env['HARNESSDESK_PHONE_LINK'] === '1'),
      phoneLink: { port: Number(values['phone-port'] ?? process.env['HARNESSDESK_PHONE_PORT'] ?? 0),
        includeLoopback: values['phone-loopback'] === true || process.env['HARNESSDESK_PHONE_LOOPBACK'] === '1' },
      syntheticScreen: !managed && process.env['HD_SCREEN_SYNTHETIC'] === '1',
      // The installed host service is a release; a run from a checkout is not.
      packaged: managed,
      // A host run out of a checkout signs in to staging, and keeps a production sign-in it already has; one installed
      // from the archive, to production.
      accountCloudUrl: accountCloudUrl({ source: runsFromCheckout(here), env: process.env }),
      accountStayCloudUrl: accountStayCloudUrl({ source: runsFromCheckout(here), env: process.env }),
    })
    let running
    let door
    try {
      await loadBuiltinPlugins({ host, extensions })
      await host.start()
      running = await serve({ host, logger, port: Number(values.port ?? process.env['HARNESSDESK_PORT'] ?? 0), uiRoot,
        ...(management ? { management } : {}) })
      door = await openClientDoor({ host, logger, home, hostVersion: version })
    } catch (error) {
      logger.error('Host startup failed', { error: String(error) })
      await Promise.allSettled([host.dispose(), extensions.dispose(), running?.close()])
      await logger.flush()
      throw error
    }
    const close = async () => {
      try { await Promise.allSettled([door?.close(), running.close()]) }
      finally {
        try { await host.dispose() }
        finally { try { await extensions.dispose() } finally { await logger.flush() } }
      }
    }
    const phone = managed ? null : await host.call('phone/state', {})
    return { ...running, close, phone }
  }
  if (managed) {
    const { managedHostCommand } = await import('./managed-host.js')
    const commandIndex = tokens.find(token => token.kind === 'positional')?.index
    const args = process.argv.slice(2).filter((_argument, index) => index !== commandIndex)
    return managedHostCommand({ command, home, version, entry: fileURLToPath(import.meta.url), args, serveHost })
  }

  const running = await serveHost()
  process.stdout.write(`\nHarnessDesk host ready\n  ${running.url}/?token=${running.token}\n${running.phone?.enabled ? `  phone link on port ${running.phone.port}\n` : ''}`)
  const shutdown = () => { void running.close().finally(() => process.exit(0)) }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  return 0
}

try { process.exitCode = await main() }
catch (error) {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n')
  process.exitCode = 1
}
