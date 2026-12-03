#!/usr/bin/env node
// Installed by the test under each supported CLI name. Every invocation is local.
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'

const dir = dirname(process.argv[1])
const args = process.argv.slice(2)
const verb = args.join(' ')
const record = entry => appendFileSync(join(dir, 'calls'), JSON.stringify(entry) + '\n')
record({ args, binary: basename(process.argv[1]) })
switch (verb) {
  case '--version':
  case 'version':
    console.log(readFileSync(process.argv[1] + '.version', 'utf8'))
    break
  case 'agent stdio':
    record({ keyPresent: Boolean(process.env.XAI_API_KEY), bridgeEnv: process.env.CURSOR_ACP_COMMAND ?? null })
    createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line)
      record({ method, ...(method === 'authenticate' ? { methodId: params.methodId } : {}) })
      if (id === undefined) return
      const result = method === 'initialize' ? {
        protocolVersion: 1, agentInfo: { name: 'Grok Build', version: '2.0.6' },
        agentCapabilities: {}, authMethods: [{ id: 'grok.com', name: 'Cursor', description: 'Sign in with Cursor' }],
      } : method === 'session/new' ? { sessionId: 'sample' } : {}
      const reply = () => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
      if (method === 'authenticate') {
        const timer = setInterval(() => {
          if (existsSync(join(dir, 'signed-in'))) { clearInterval(timer); reply() }
        }, 10)
      } else reply()
    })
    break
  case 'whoami --format json':
    if (process.env.FAKE_ACCOUNT === 'out') {
      console.log(JSON.stringify({ status: 'unauthenticated', isAuthenticated: false, userInfo: { email: 'old@example.com' } }))
      process.exitCode = 1
    } else if (process.env.FAKE_ACCOUNT === 'fallback') {
      // Older CLIs may lack whoami but still implement status.
      console.error('unknown command whoami')
      process.exitCode = 1
    } else if (process.env.FAKE_ACCOUNT === 'unknown') console.log('{}')
    else console.log(JSON.stringify({ status: 'authenticated', isAuthenticated: true, userInfo: { email: 'dev@example.com' } }))
    break
  case 'status --format json':
    console.log(process.env.FAKE_ACCOUNT === 'unknown' ? '{}' : JSON.stringify({ status: 'authenticated', isAuthenticated: true, userInfo: { email: 'fallback@example.com' } }))
    break
  case 'login --device-auth':
    console.log('Open https://example.com/device')
    setTimeout(() => process.stdout.write('Code: ABCD-EFG'), 30)
    setTimeout(() => console.log('H'), 50)
    setTimeout(() => process.exit(0), 500)
    break
  case 'logout':
    break
  default:
    process.exitCode = 2
}
