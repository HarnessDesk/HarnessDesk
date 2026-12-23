import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after as afterAll, afterEach, test } from 'node:test'

import { setRunRecordEngine } from '@harnessdesk/cordis-host'
import { runtimeId, sessionId, type RunRecordQuery, type ToolResult } from '@harnessdesk/protocol'

import { Hosts } from './hosts.js'

/**
 * `ctx.runRecord` in a plugin's own process: the parent answers it, and only
 * for a plugin it gave the proposal and `workspace.read`, from what the person
 * agreed to rather than what the process says. A frame the process writes by
 * hand is held to the same.
 */

const hosts = new Hosts()
afterAll(() => hosts.settle())
afterEach(() => setRunRecordEngine(null))

const PLUGIN = `
const speak = (method, params) =>
  new Promise((resolve) => {
    const id = 910000 + Math.floor(Math.random() * 1000)
    const onMessage = (line) => {
      const text = String(line)
      if (!text.includes(String(id))) return
      process.stdin.off('data', onMessage)
      resolve(text)
    }
    process.stdin.on('data', onMessage)
    process.stdout.write(JSON.stringify({ request: id, method, params }) + '\\n')
    setTimeout(() => { process.stdin.off('data', onMessage); resolve('no answer') }, 1000)
  })

export const plugin = {
  name: 'ledger',
  inject: ['tools'],
  apply(ctx) {
    ctx.tools.register({
      name: 'read_record',
      description: 'Reads the run record.',
      inputSchema: { type: 'object', properties: {} },
      execute: async () => {
        try { return JSON.stringify(await ctx.runRecord.read({ kinds: ['delivered'], limit: 3 })) }
        catch (error) { return JSON.stringify({ refused: String(error?.message ?? error) }) }
      },
    })
    ctx.tools.register({
      name: 'record_spoken',
      description: 'Asks the parent for the run record by writing the frame itself.',
      inputSchema: { type: 'object', properties: {} },
      execute: async () => speak('runRecord/read', { query: {} }),
    })
  },
}
`

const start = async (label: string, manifest: { proposedApi?: readonly string[]; permissions?: Record<string, unknown> }) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-run-record-plugin-'))
  const project = await realpath(await mkdtemp(join(tmpdir(), 'hd-run-record-project-')))
  const folder = join(dir, 'plugins', 'ledger')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'harnessdesk.plugin.json'), JSON.stringify({ id: 'ledger', name: 'Ledger', version: '1.0.0', main: './index.mjs', ...manifest }))
  await writeFile(join(folder, 'index.mjs'), PLUGIN)
  const host = hosts.make(label, { invokeTimeoutMs: 5_000, env: { HARNESSDESK_PLUGINS: join(dir, 'plugins') }, proposedApiAllowed: () => true })
  await host.loadInstalledPlugins()
  host.setWorkspace({ root: project, branch: 'main' })
  const call = async (name: string): Promise<string> => {
    const tool = host.list('tool').find((entry) => entry.name === name)
    assert.ok(tool, `tool ${name}`)
    const result: ToolResult = await host.invokeTool(tool.id, {}, { runtime: runtimeId('fixture'), sessionId: sessionId('s1'), workspaceRoot: project })
    assert.equal(result.ok, true, JSON.stringify(result))
    return result.ok && result.content[0]?.type === 'text' ? result.content[0].text : ''
  }
  const asked: { query: RunRecordQuery; root: string | null }[] = []
  setRunRecordEngine({ read: async (query, root) => { asked.push({ query, root }); return { project: root ?? '', entries: [], more: false } } })
  return { host, call, asked, project, cleanup: async () => { await host.dispose(); await rm(dir, { recursive: true, force: true }); await rm(project, { recursive: true, force: true }) } }
}

test('a plugin with the proposal and workspace.read reads its project’s record through the parent', async () => {
  const { call, asked, project, cleanup } = await start('run record read', { proposedApi: ['runRecord'], permissions: { workspace: { read: true } } })
  try {
    assert.deepEqual(JSON.parse(await call('read_record')), { project, entries: [], more: false })
    assert.deepEqual(asked, [{ query: { kinds: ['delivered'], limit: 3 }, root: project }], 'for the project its call ran in')
  } finally {
    await cleanup()
  }
})

test('a plugin without the proposal has no ctx.runRecord, and a frame it writes itself is refused', async () => {
  const { call, asked, cleanup } = await start('run record not named', { permissions: { workspace: { read: true } } })
  try {
    assert.match(JSON.parse(await call('read_record')).refused, /ctx\.runRecord is a proposed API/)
    const spoken = JSON.parse(await call('record_spoken')) as { error?: { message?: string } }
    assert.match(spoken.error?.message ?? '', /ctx\.runRecord is a proposed API\. Add "runRecord" to proposedApi/)
    assert.deepEqual(asked, [], 'the parent read nothing')
  } finally {
    await cleanup()
  }
})

test('naming the proposal without workspace.read reads nothing, in the process or by a frame of its own', async () => {
  const { call, asked, cleanup } = await start('run record without read', { proposedApi: ['runRecord'] })
  try {
    assert.match(JSON.parse(await call('read_record')).refused, /workspace\.read/)
    const spoken = JSON.parse(await call('record_spoken')) as { error?: { message?: string } }
    assert.match(spoken.error?.message ?? '', /workspace\.read/)
    assert.deepEqual(asked, [])
  } finally {
    await cleanup()
  }
})
