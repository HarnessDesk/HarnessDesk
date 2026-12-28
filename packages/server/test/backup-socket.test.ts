import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { duplexPair } from 'node:stream'
import { test, type TestContext } from 'node:test'

import { BACKUP_CHUNK_CHARS, sendBackupImport, type BackupFile, type HostMethodName, type HostParams, type HostResult, type WireResponse } from '@harnessdesk/protocol'
import WebSocket from 'ws'

import { Host, Logger, StateStore, serve } from '../src/index.js'

const MiB = 1024 * 1024

// Connect the real HTTP upgrade and WebSocket peers with duplex streams so
// the same receiver, framing and dispatcher also run in listener-free tests.
const desk = async (t: TestContext) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-backup-socket-'))
  const state = new StateStore(join(dir, 'state.json'))
  const dispose: (() => void | Promise<void>)[] = []
  t.after(async () => {
    try { for (const action of dispose.reverse()) await action() }
    finally { await rm(dir, { recursive: true, force: true }) }
  })
  const repo = join(dir, 'repo')
  const cwd = join(dir, 'checkout')
  const git = (...args: string[]) => execFileSync('git', args, { stdio: 'pipe', cwd: dir })
  git('init', '--quiet', repo)
  git('-C', repo, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '--allow-empty', '-m', 'Fixture')
  git('-C', repo, 'worktree', 'add', '--quiet', '--detach', cwd)

  const logger = new Logger('test', { level: 'error', console: false })
  const host = new Host({ state, logger, catalogRefreshMs: 0 })
  let http: Server
  t.mock.method(Server.prototype, 'listen', function (this: Server, _port: number, _address: string, ready: () => void) {
    http = this
    t.mock.method(this, 'address', () => ({ port: 12345, address: '127.0.0.1', family: 'IPv4' }))
    queueMicrotask(ready)
    return this
  })
  const server = await serve({ host, logger })
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws?token=${server.token}`, {
    perMessageDeflate: false,
    createConnection: () => {
      const [client, server] = duplexPair()
      http.emit('connection', server)
      return client
    },
  })
  const closeCodes: number[] = []
  dispose.push(async () => {
    socket.terminate()
    await server.close()
    await host.dispose()
  })
  socket.on('close', (code) => closeCodes.push(code))
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve)
    socket.once('error', reject)
  })

  let nextId = 0
  const methods: HostMethodName[] = []
  const request = <M extends HostMethodName>(method: M, params: HostParams<M>): Promise<HostResult<M>> => {
    methods.push(method)
    const id = ++nextId
    return new Promise((resolve, reject) => {
      const closed = (code: number) => {
        socket.off('message', receive)
        reject(new Error(`WebSocket closed with code ${code} before ${method} answered`))
      }
      const receive = (raw: Buffer) => {
        const message = JSON.parse(String(raw)) as WireResponse
        if (message.id !== id) return
        socket.off('message', receive)
        socket.off('close', closed)
        if (message.ok) resolve(message.result as HostResult<M>)
        else reject(new Error(message.error.message))
      }
      socket.on('message', receive)
      socket.once('close', closed)
      socket.send(JSON.stringify({ id, method, params }))
    })
  }
  return { request, closeCodes, cwd, methods }
}

const legacyBackup = (cwd: string, large: boolean): BackupFile => {
  const conversation = (id: string, text: string) => ({
    id, runtime: 'fixture',
    data: {
      id, runtime: 'fixture', version: 1, savedAt: 1, updatedAt: 1, title: id, preview: '', cwd,
      turns: [{ id: 'turn', status: 'completed', items: [{ id: 'answer', type: 'assistantMessage', text }] }],
    },
  })
  const backup: BackupFile = {
    kind: 'harnessdesk-backup', version: 1, hostVersion: '0.7.3', exportedAt: 1,
    agents: [], preferences: { theme: 'dark' }, agentFolders: [],
    goals: { version: 1, documents: [], lanes: [] },
    transcripts: [
      ...Array.from({ length: large ? 50 : 0 }, (_, i) => conversation(`body-${i}`, '🌙'.repeat(MiB / 2))),
      conversation('last', 'Keep the final conversation'),
    ],
  }
  if (!large) return backup
  const remaining = 101 * MiB - Buffer.byteLength(JSON.stringify(backup))
  const transcripts = backup.transcripts.slice()
  transcripts[0] = conversation('body-0', '🌙'.repeat(MiB / 2) + 'x'.repeat(remaining))
  return { ...backup, transcripts }
}

for (const large of [false, true]) {
  test(large ? 'a 101 MiB backup restores the final conversation and preferences' :
    'an ordinary backup restores the conversation and preferences in one request', { timeout: 60_000 }, async t => {
    const { request, closeCodes, cwd, methods } = await desk(t)
    const backup = legacyBackup(cwd, large)
    if (large) assert.equal(Buffer.byteLength(JSON.stringify(backup)), 101 * MiB)
    const report = await sendBackupImport(request, backup)
    if (!large) assert.deepEqual(methods, ['backup/import'])
    assert.deepEqual(report.transcripts, { restored: backup.transcripts.length, skipped: 0 })
    assert.equal(report.preferences, 1)
    assert.equal((await request('app/state/get', {})).theme, 'dark')
    const hits = await request('transcripts/search', { query: 'Keep the final conversation' })
    assert.equal(hits[0]?.summary.id, 'last')
    assert.deepEqual(closeCodes, [])
  })
}

test('an incomplete or invalid backup leaves the existing preferences untouched', async t => {
  const { request, cwd } = await desk(t)
  await request('app/state/set', { patch: { theme: 'light' } })
  const backup = { ...legacyBackup(cwd, false), goals: { version: 1, documents: null, lanes: [] } }
  const text = ' '.repeat(BACKUP_CHUNK_CHARS) + JSON.stringify(backup)
  const first = { upload: 'first-file', length: text.length, offset: 0, text: text.slice(0, BACKUP_CHUNK_CHARS) }
  const last = { ...first, offset: BACKUP_CHUNK_CHARS, text: text.slice(BACKUP_CHUNK_CHARS) }
  assert.equal(await request('backup/importChunk', first), null)
  assert.equal((await request('app/state/get', {})).theme, 'light')
  await assert.rejects(request('backup/importChunk', { ...last, upload: 'other-file' }), /transfer was interrupted/)
  await assert.rejects(request('backup/importChunk', last), /Goal backup cannot be read/)
  assert.equal((await request('app/state/get', {})).theme, 'light')
  assert.deepEqual(await request('transcripts/search', { query: 'Keep the final conversation' }), [])
  await assert.rejects(request('backup/importChunk', last), /transfer was interrupted/)
})
