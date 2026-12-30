#!/usr/bin/env node
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { accountCloudUrl, accountStayCloudUrl, runsFromCheckout } from './cloud-origin.js'
import { acquireDeskWriter, type DeskWriter } from './goals/writer-lease.js'
import { ASSISTANTS_USAGE } from './managed-assistants.js'
import { ACCOUNT_USAGE, PHONE_USAGE, managedCommand } from './managed-commands.js'
import type { ManagedDoor } from './managed-host.js'
import { STEPS_USAGE } from './managed-steps.js'
import { SERVICE_USAGE, serviceCommand, serviceIo } from './managed-service.js'
import { askLine, askSecret, interactive } from './terminal-input.js'

const usage = `Usage: harnessdesk-host [command] [options]

Start, inspect or stop one background host in its data directory.
Run without a command to serve a foreground development host.
Requires Node.js 22.19 or later.

Commands:
  start | status | stop     The background host
${SERVICE_USAGE}
${STEPS_USAGE}
${PHONE_USAGE}
${ACCOUNT_USAGE}
${ASSISTANTS_USAGE}

Options:
  -h, --help             Print this usage and exit
  --port <number>        Listen on this port (default: HARNESSDESK_PORT or 0)
  --ui <directory>       Serve this UI directory
  --log-level <level>    Log level (debug or info; default: info)
  --codex-binary <path>  Use this runtime binary
  --unlock               With start: ask for this host's passphrase, which opens its encrypted storage
  --phone-link           Listen for paired phones (foreground only; use "phone on" for a background host)
  --phone-port <number>  Port for the phone link (default: HARNESSDESK_PHONE_PORT, or the last one used)
  --phone-loopback       Also offer 127.0.0.1 in pairing codes
`

const options = {
  help: { type: 'boolean', short: 'h' },
  port: { type: 'string' }, ui: { type: 'string' },
  'log-level': { type: 'string' }, 'codex-binary': { type: 'string' },
  unlock: { type: 'boolean' }, 'local-only': { type: 'boolean' },
  'phone-link': { type: 'boolean' }, 'phone-port': { type: 'string' }, 'phone-loopback': { type: 'boolean' },
} as const

/** Asks for the passphrase on the terminal, or takes one line of standard input where there is none. */
const askPassphrase = async (home: string, signal: AbortSignal): Promise<string> => {
  const { PASSPHRASE_MIN, hasHostKey } = await import('./host-key.js')
  if (await hasHostKey(home)) return askSecret('Passphrase for this host: ', signal)
  if (process.stdin.isTTY) {
    process.stderr.write(`Set a passphrase for this host's encrypted storage, at least ${PASSPHRASE_MIN} characters.\n` +
      'You type it at each unlocked start. It is not kept anywhere, so it cannot be recovered.\n')
  }
  const passphrase = await askSecret('New passphrase: ', signal)
  if (process.stdin.isTTY && await askSecret('The same again: ', signal) !== passphrase) throw new Error('The two passphrases differ. Nothing was set.')
  return passphrase
}

/** One paired device's id in 64 begins with a dash. It is still an id, not an option. */
const withDeviceId = (args: readonly string[]): string[] => {
  const id = args.findIndex((arg, index) => index > 1 && ['phone', 'assistants'].includes(args[index - 2]!) && /^-[\w-]{21}$/.test(arg))
  return id < 0 ? [...args] : [...args.slice(0, id), '--', ...args.slice(id)]
}

/** Everything a start loads. One list, so that `__can-start` cannot pass an archive a start would fail in. */
const startModules = () => Promise.all([import('./bootstrap.js'), import('./crash.js'), import('./client-door.js'),
  import('./server.js'), import('./host-key.js')])

const here = dirname(fileURLToPath(import.meta.url))
const main = async (): Promise<number> => {
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 19)) {
    process.stderr.write('HarnessDesk host requires Node.js 22.19 or later.\n')
    return 69
  }
  let parsed
  try { parsed = parseArgs({ args: withDeviceId(process.argv.slice(2)), options, allowPositionals: true, tokens: true }) }
  catch (error) { process.stderr.write(`${String(error)}\n\n${usage}`); return 2 }
  const { values, positionals, tokens } = parsed
  if (values.help) { process.stdout.write(usage); return 0 }
  const command = positionals[0]
  const asking = command === 'phone' || command === 'account' || command === 'assistants' || command === 'steps'
  const service = command === 'service'
  if ((positionals.length > 1 && !asking && !service) || (command && !asking && !service && !['start', 'status', 'stop', '__managed-serve', '__can-start'].includes(command)) ||
    (values.unlock && command !== 'start' && command !== '__managed-serve') || (values['local-only'] && command !== 'account')) {
    throw new Error(usage)
  }
  if (service && tokens.some(token => token.kind === 'option')) {
    throw new Error('The host starts by itself with no options, so "harnessdesk-host service" takes none.')
  }
  const managed = command !== undefined
  if (managed && process.platform !== 'darwin' && process.platform !== 'linux') {
    throw new Error('The background host is available on Linux and macOS.')
  }
  if (managed && values['phone-link']) throw new Error('Start the host, then turn phone access on with "harnessdesk-host phone on".')
  if (managed && values['phone-port'] !== undefined && !/^\d{1,5}$/.test(values['phone-port']) || Number(values['phone-port'] ?? 0) > 65535) {
    throw new Error('Give --phone-port a number up to 65535.')
  }
  const uiRoot = resolve(values.ui ?? (await stat(resolve(here, '../../ui')).catch(() => null)
    ? resolve(here, '../../ui') : resolve(here, '../../../ui/dist')))
  const version = managed ? await readFile(resolve(here, '../../host-version'), 'utf8').then(value => value.trim(),
    async () => (JSON.parse(await readFile(resolve(here, '../../../desktop/package.json'), 'utf8')) as { version: string }).version) : '0.1.0'
  const home = resolve(process.env['HARNESSDESK_HOME'] || join(homedir(), managed ? '.harnessdesk-host' : '.harnessdesk'))
  if (managed) process.env['HARNESSDESK_HOME'] = home
  // Asked by the archive's installer before it takes another one's place: that a start would find what it loads, and
  // that no host has this home.
  if (command === '__can-start') {
    await startModules()
    if (!(await import('./managed-host.js')).managedHomeInUse(home)) return 0
    throw new Error(`A host is running with its data in ${home}. Stopping it ends its work.`)
  }
  if (service) return serviceCommand(positionals.slice(1), await serviceIo(here, home))
  if (asking) {
    const { runningManagedHost } = await import('./managed-host.js')
    return managedCommand({ host: await runningManagedHost(home), command, args: positionals.slice(1), localOnly: values['local-only'] === true,
      io: { write: text => { process.stdout.write(text) }, interactive: interactive(), ask: askLine, get columns() { return process.stdout.columns } } })
  }

  const serveHost = async (writer: DeskWriter, management?: ManagedDoor, key?: Buffer) => {
    if (managed && !await stat(join(uiRoot, 'index.html')).then(info => info.isFile(), () => false)) {
      throw new Error('The host interface is missing. Install the complete archive.')
    }
    const [{ createDefaultHost, loadBuiltinPlugins }, { recordCrash }, { openClientDoor }, { serve }, { hostKeyCipher, lockedHostCipher }] =
      await startModules()
    process.on('uncaughtException', error => {
      try { recordCrash('uncaughtException', error) }
      finally { process.exit(1) }
    })
    process.on('unhandledRejection', reason => recordCrash('unhandledRejection', reason))

    const { host, logger, extensions } = createDefaultHost({
      stateDir: home, deskWriter: writer, version, headlessMachine: managed,
      // No keychain and no browser here: secrets need the person's passphrase, and a sign-in page is opened elsewhere.
      ...(managed ? { credentialCipher: key ? hostKeyCipher(key) : await lockedHostCipher(home),
        accountOpenExternal: () => Promise.reject(new Error('This host has no browser.')) } : {}),
      logLevel: values['log-level'] === 'debug' ? 'debug' : 'info',
      codexBinaryPath: values['codex-binary'] ?? null,
      leadEnabled: process.env['HARNESSDESK_LEAD'] === '1',
      // Off on a background host until the person runs "phone on", which is remembered.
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
    let phone
    try {
      await loadBuiltinPlugins({ host, extensions })
      await host.start()
      running = await serve({ host, logger, port: Number(values.port ?? process.env['HARNESSDESK_PORT'] ?? 0), uiRoot,
        ...(management ? { management } : {}) })
      door = await openClientDoor({ host, logger, home, hostVersion: version })
      phone = managed ? null : await host.call('phone/state', {})
    } catch (error) {
      logger.error('Host startup failed', { error: String(error) })
      await Promise.allSettled([door?.close(), host.dispose(), extensions.dispose(), running?.close()])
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
    return { ...running, close, phone }
  }
  if (managed) {
    const { managedHostCommand } = await import('./managed-host.js')
    const { hasHostKey } = await import('./host-key.js')
    const commandIndex = tokens.find(token => token.kind === 'positional')?.index
    const args = process.argv.slice(2).filter((_argument, index) => index !== commandIndex)
    return managedHostCommand({ command, home, version, entry: fileURLToPath(import.meta.url), args,
      serveHost: (management, key, writer) => serveHost(writer, management, key),
      ...(values.unlock ? { unlock: (signal: AbortSignal) => askPassphrase(home, signal) } : {}),
      started: async () => values.unlock || !await hasHostKey(home).catch(() => true) ? undefined
        : 'It is locked: its encrypted storage stays closed until it is started with --unlock.' })
  }

  const writer = await acquireDeskWriter(home)
  const running = await serveHost(writer).catch(async (error: unknown) => {
    await writer.release()
    throw error
  })
  process.stdout.write(`\nHarnessDesk host ready\n  ${running.url}/?token=${running.token}\n${running.phone?.enabled ? `  phone link on port ${running.phone.port}\n` : ''}`)
  let closing = false
  const shutdown = () => {
    if (closing) return
    closing = true
    void running.close().finally(() => writer.release()).finally(() => process.exit(0))
  }
  // Both signals must remain handled until the save and writer release finish.
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
  return 0
}

try { process.exitCode = await main() }
catch (error) {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n')
  process.exitCode = 1
}
