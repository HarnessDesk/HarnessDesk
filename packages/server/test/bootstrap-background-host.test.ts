import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { tempDir } from './scratch.js'

// The production bootstrap as a background host has it, not only Host's constructor options. The home is throwaway, no
// runtime is started, and the account service is scripted.
const script = `
import assert from 'node:assert/strict'
const { createDefaultHost } = await import(process.env.HD_BOOTSTRAP)
const { HostConnection, managedCommand } = await import(process.env.HD_COMMANDS)
const { hostKeyCipher, lockedHostCipher, openHostKey } = await import(process.env.HD_KEY)
const { serve } = await import(process.env.HD_SERVER)
const home = process.env.HARNESSDESK_HOME
let asked = 0
let approved = false
globalThis.fetch = async input => {
  asked++
  const url = new URL(String(input))
  assert.equal(url.origin, 'https://cloud.example.com')
  const expiresAt = Math.floor(Date.now() / 1000) + 600
  if (url.pathname === '/v1/desk/challenge') return Response.json({ challenge: 'A'.repeat(43), expiresAt })
  if (url.pathname === '/v1/desk-link/poll') return Response.json(approved ? { status: 'denied' } : { status: 'pending' })
  assert.equal(url.pathname, '/v1/desk-link/start')
  return Response.json({ userCode: 'ABCD-EFGH', pollSecret: 'p'.repeat(43), verifyUrl: 'https://cloud.example.com/link#code=ABCD-EFGH', expiresAt, intervalSeconds: 1 })
}
const open = async credentialCipher => {
  const { host, logger, pathReady } = createDefaultHost({ stateDir: home, codexHome: home + '/codex', codexBinaryPath: null, console: false, logLevel: 'error',
    headlessMachine: true, phoneLink: { host: '127.0.0.1', port: 0, includeLoopback: true }, accountCloudUrl: 'https://cloud.example.com',
    accountOpenExternal: () => Promise.reject(new Error('No browser.')), ...(credentialCipher ? { credentialCipher } : {}) })
  await pathReady
  return { host, logger }
}
const refuses = async (cipher, said) => {
  const { host } = await open(cipher)
  try {
    assert.equal((await host.call('app/features/read', {})).mobile, false, 'phone access is off until the person turns it on')
    await assert.rejects(host.call('account/signIn', {}), said)
    assert.equal(asked, 0, 'a refused sign-in asks the account service nothing')
    assert.equal((await host.call('account/status', {})).status, 'signedOut')
    // The network path needs no encrypted storage.
    await host.call('app/features/set', { feature: 'mobile', enabled: true })
    assert.equal((await host.call('phone/state', {})).enabled, true)
    await host.call('app/features/set', { feature: 'mobile', enabled: false })
    // A backup from a computer that phones reach does not open this one to them.
    await host.call('backup/import', { backup: { kind: 'harnessdesk-backup', version: 1, exportedAt: 1, hostVersion: 'test', agents: [], transcripts: [], agentFolders: [],
      preferences: { accountReachable: true, theme: 'dark' }, features: { version: 1, choices: { mobile: true } } } })
    const { preferences } = await host.call('backup/export', {})
    assert.deepEqual([(await host.call('app/features/read', {})).mobile, preferences.accountReachable, preferences.theme], [false, undefined, 'dark'])
  } finally { await host.dispose() }
}
if (process.env.HD_CASE === 'refused') {
  await refuses(undefined, /Encrypted credential storage is not available/)
  await refuses(await lockedHostCipher(home), /no passphrase for encrypted storage/)
  await openHostKey(home, 'placeholder words for a test')
  await refuses(await lockedHostCipher(home), /This host is locked/)
} else {
  const { host, logger } = await open(hostKeyCipher(await openHostKey(home, 'placeholder words for a test')))
  const server = await serve({ host, logger, uiRoot: home, port: 0 })
  try {
    let said = ''
    const io = { interactive: false, write: text => { said += text }, ask: async () => '' }
    const command = managedCommand({ host: { port: server.port, token: server.token }, command: 'account', args: ['sign-in'], io })
    command.catch(() => {})
    for (let tries = 0; !said.includes('ABCD-EFGH') && tries < 200; tries++) await new Promise(resolve => setTimeout(resolve, 25))
    assert.match(said, /https:\\/\\/cloud\\.example\\.com\\/link#code=ABCD-EFGH/)
    assert.equal((await host.call('account/status', {})).status, 'pending')
    // The command waits for the person's answer and says how it ended.
    approved = true
    await assert.rejects(command)
    assert.equal((await host.call('account/status', {})).status, 'signedOut')
  } finally { await server.close(); await host.dispose() }
}
`

const run = async (which: 'refused' | 'unlocked'): Promise<string> => {
  const root = tempDir('hd-background-bootstrap-')
  const home = join(root, 'host')
  await mkdir(home, { mode: 0o700 })
  const at = (name: string) => new URL(`../src/${name}.js`, import.meta.url).href
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, HARNESSDESK_HOME: home, HARNESSDESK_NO_UPDATE_CHECK: '1', HD_CASE: which,
    HD_BOOTSTRAP: at('bootstrap'), HD_COMMANDS: at('managed-commands'), HD_KEY: at('host-key'), HD_SERVER: at('server') }
  delete env['SHELL']; delete env['CODEX_HOME']; delete env['HARNESSDESK_CLOUD_URL']
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let error = ''
  child.stdout.resume()
  child.stderr.on('data', (chunk: Buffer) => { error += chunk.toString() })
  const code = await new Promise<number | null>(resolve => {
    const deadline = setTimeout(() => child.kill('SIGKILL'), 40_000)
    child.on('exit', ended => { clearTimeout(deadline); resolve(ended) })
  })
  assert.equal(code, 0, error)
  return home
}

test('a background host without its passphrase refuses an account sign-in and still pairs phones nearby', { timeout: 60_000 }, async () => {
  const home = await run('refused')
  assert.ok(!(await readdir(home)).some(name => name.endsWith('.sealed')), 'no account key was made')
})

test('a background host started with its passphrase takes an account sign-in from its command line', { timeout: 60_000 }, async () => {
  await run('unlocked')
})
