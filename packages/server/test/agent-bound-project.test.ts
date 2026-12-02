import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { AgentEntry, AuthoringDocument, AuthoringSavePreview, AuthoringSaveResult, WorkspaceEntry } from '@harnessdesk/protocol'
import { readWorkspaceFolder, WORKSPACE_FOLDER_TIMEOUT_MS } from '../src/workspace.js'
import { evidenceDesk, writeAgent } from './fixtures/evidence-desk.js'

for (const operation of ['Agent start preflight', 'Agent seating'] as const) {
  test(`${operation} waits for a slow selected folder through repository admission and the final identity checks`, async t => {
    const { host, repo, runtime, stateDir } = await evidenceDesk(t)
    await writeAgent(stateDir)
    const root = await realpath(repo.dir)
    const selected = operation === 'Agent start preflight' ? join(root, 'package') : root
    if (selected !== root) {
      await mkdir(selected)
      await host.call('workspace/open', { path: selected })
      await host.call('workspace/forget', { path: repo.dir })
    }
    const scope = { project: selected, expectedFolder: await readWorkspaceFolder(selected) }
    const active = new AsyncLocalStorage<boolean>()
    const files = createRequire(import.meta.url)('node:fs/promises') as typeof import('node:fs/promises')
    const stat = files.stat
    const slow = t.mock.method(files, 'stat', async (...args: Parameters<typeof stat>) => {
      if (active.getStore() && args[0] === selected && args[1]?.bigint) await delay(WORKSPACE_FOLDER_TIMEOUT_MS + 150)
      return stat(...args)
    })
    syncBuiltinESMExports()
    try {
      if (operation === 'Agent start preflight') {
        await assert.rejects(active.run(true, () => host.call('agent/seat/dry', { ...scope, ids: ['scout'] })), /volume did not answer in time/)
        const request = { ...scope, ids: ['scout'], intent: 'start' as const }
        const plans = await active.run(true, () => host.call('agent/seat/dry', request))
        assert.equal(plans[0]?.winner, 0)
        assert.equal(runtime.sessions.size, 0)
      } else {
        const session = await active.run(true, () => host.call('agent/seat', { ...scope, cwd: root, id: 'scout' }))
        assert.equal(session.cwd, root)
        assert.equal(session.settings?.agent, 'scout')
      }
    } finally {
      slow.mock.restore()
      syncBuiltinESMExports()
    }
  })
}

test('a checkout Agent and its save preview require the selected package to retain its directory identity', async t => {
  const reveals: string[] = []
  const { host, repo } = await evidenceDesk(t, { revealPath: async path => { reveals.push(path) }, trashPath: async () => assert.fail('A stale action reached the Trash') })
  const root = await realpath(repo.dir), selected = join(root, 'package'), moved = join(root, 'original-package')
  const alias = join(root, 'selected'), other = join(root, 'other')
  const id = 'reader', directory = join(root, '.harnessdesk', 'agents', id), file = join(directory, 'AGENT.md')
  const source = '---\nname: Reader\nceiling: read\nprefer: [fake]\n---\nRead the project notes.\n'
  await Promise.all([mkdir(directory, { recursive: true }), mkdir(selected), mkdir(other)])
  await writeFile(file, source)
  await symlink(selected, alias, 'dir')
  const opened = await host.call('workspace/open', { path: alias }) as WorkspaceEntry
  assert.equal(opened.realPath, selected)
  assert.ok(opened.folderIdentity)
  const expectedFolder = { path: selected, identity: opened.folderIdentity }
  const agent = { id, origin: 'project' as const }, target = { kind: 'agent' as const, root, ...agent }
  const scoped = { project: selected, expectedFolder }
  const list = () => host.call('agent/list', scoped) as Promise<readonly AgentEntry[]>
  const history = () => host.call('insight/agent', { root, agent: id, origin: 'project', expectedFolder })
  const read = () => host.call('authoring/read', { target, expectedFolder }) as Promise<AuthoringDocument>
  const patch = (expected: string) => host.call('authoring/agent/patch', { target, expected, edit: { key: 'ceiling', value: 'edit' }, expectedFolder }) as Promise<AuthoringSavePreview>
  await rm(alias)
  await symlink(other, alias, 'dir')
  assert.equal((await list()).some(entry => entry.id === id), true)
  assert.equal((await history()).query.root, root)
  await host.call('agent/reveal', { ...agent, ...scoped })
  assert.deepEqual(reveals, [file])
  const document = await read(), preview = await patch(document.digest)
  assert.ok(preview.token)
  await rename(selected, moved)
  await mkdir(selected)
  assert.equal(await host.call('workspace/verifyFolder', { folder: expectedFolder }), false)
  assert.equal((await host.call('agent/list', { project: root }) as AgentEntry[]).some(entry => entry.id === id), true)
  await assert.rejects(list(), /folder changed|no longer available/)
  await assert.rejects(history(), /folder changed|no longer available/)
  await assert.rejects(read(), /folder changed|no longer available/)
  await assert.rejects(host.call('agent/seat/dry', { ids: [id], ...scoped }), /folder changed|no longer available/)
  await assert.rejects(host.call('agent/seat/dry', { ids: [id], ...scoped, intent: 'start' }), /folder changed|no longer available/)
  await assert.rejects(host.call('agent/read', { id, ...scoped }), /folder changed/)
  await assert.rejects(host.call('agent/seat', { id, ...scoped, cwd: selected }), /folder changed/)
  await assert.rejects(host.call('agent/reveal', { ...agent, ...scoped }), /folder changed/)
  await assert.rejects(host.call('agent/remove', { id, origin: 'project', ...scoped }), /folder changed/)
  await assert.rejects(host.call('agent/copy', { id, from: 'builtin', to: 'project', ...scoped }), /folder changed/)
  await assert.rejects(host.call('agent/ceiling/write', { ...agent, ...scoped, level: 'read', digest: document.digest }), /folder changed/)
  await assert.rejects(host.call('attachment/edit/write', { ...agent, ...scoped, skills: [], mcp: [], digest: document.digest }), /folder changed/)
  await assert.rejects(host.call('attachment/notes/clear', { ...agent, ...scoped, digest: 'held' }), /folder changed/)
  assert.deepEqual(reveals, [file])
  const blank = await host.call('authoring/save/preview', { target: { ...target, id: 'new-role' }, expected: null, source, expectedFolder })
  assert.equal(blank.token, null)
  const refused = await host.call('authoring/save/apply', { token: preview.token }) as AuthoringSaveResult
  assert.equal(refused.state, 'refused')
  assert.equal(await readFile(file, 'utf8'), source)
  assert.equal((await patch(document.digest)).token, null)
  await rm(selected, { recursive: true })
  await rename(moved, selected)
  assert.equal((await read()).digest, document.digest)
  await assert.rejects(host.call('authoring/read', { target: { ...target, root: other }, expectedFolder }), /folder changed/)
  const restored = await patch(document.digest)
  assert.ok(restored.token)
  assert.equal((await host.call('authoring/save/apply', { token: restored.token }) as AuthoringSaveResult).state, 'applied')
  assert.match(await readFile(file, 'utf8'), /ceiling: edit/)
})
