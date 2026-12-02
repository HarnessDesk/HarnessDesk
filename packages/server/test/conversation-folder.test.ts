import assert from 'node:assert/strict'
import { mkdir, realpath, rename, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { sessionId, type Session } from '@harnessdesk/protocol'
import { evidenceDesk } from './fixtures/evidence-desk.js'
import { readWorkspaceFolder } from '../src/workspace.js'
import { tempDir } from './scratch.js'

test('a project terminal explains when its selected directory was replaced before the shell opened', async t => {
  const { host, runtime } = await evidenceDesk(t)
  const home = await realpath(tempDir('hd-project-terminal-')), path = join(home, 'selected')
  await mkdir(path)
  await host.call('workspace/open', { path })
  const expectedFolder = await readWorkspaceFolder(path)
  const terminal = (cwd: string) => host.call('terminal/open', { runtime: runtime.info.id, cwd, size: { rows: 24, cols: 80 }, expectedFolder })
  const { terminalId } = await terminal(path)
  await host.call('terminal/close', { terminalId })
  const other = join(home, 'unselected-link')
  await symlink(path, other, 'dir')
  await assert.rejects(terminal(other), /outside every open workspace/)
  await rename(path, join(home, 'original'))
  await mkdir(path)
  await assert.rejects(terminal(path), /project folder changed.*Open the intended folder again/)
})

test('a conversation terminal stays in its own package when its original spelling is reused or removed', async t => {
  const { host, runtime, repo } = await evidenceDesk(t)
  const root = await realpath(repo.dir), alpha = join(root, 'alpha', 'package'), beta = join(root, 'beta', 'package'), alias = join(root, 'selected')
  for (const directory of [alpha, beta]) await mkdir(directory, { recursive: true })
  const create = async () => host.call('session/create', { runtime: runtime.info.id, options: { cwd: alias } }) as Promise<Session>
  const open = async (session: Session, cwd: string, expectedFolder?: NonNullable<Session['folderBinding']>) => {
    const { terminalId } = await host.call('terminal/open', { runtime: runtime.info.id, cwd, sessionId: session.id,
      ...(expectedFolder ? { expectedFolder } : {}), size: { rows: 24, cols: 80 } }) as { terminalId: string }
    const { cwd: attached } = await host.call('terminal/attach', { terminalId }) as { cwd: string }
    await host.call('terminal/close', { terminalId })
    return attached
  }
  await symlink(alpha, alias, 'dir')
  const original = await create()
  assert.equal(original.cwd, alias)
  assert.equal(original.folderBinding?.path, alpha)
  await rm(alias); await symlink(beta, alias, 'dir')
  const later = await create()
  assert.equal(later.folderBinding?.path, beta)
  assert.equal(await open(original, alias), alpha)
  assert.equal(await open(later, alias), beta)
  await assert.rejects(open(original, beta), /does not match/)
  await assert.rejects(open(original, alias, later.folderBinding!), /does not match/)
  const fork = await host.call('session/fork', { runtime: runtime.info.id, sessionId: original.id }) as Session
  assert.equal(fork.folderBinding?.path, alpha)
  await rm(alias)
  assert.equal(await open(original, alpha), alpha)
  assert.equal(await open(later, alias), beta)
  await rename(alpha, join(root, 'moved-package')); await mkdir(alpha)
  await assert.rejects(open(original, alpha), /folder changed/)
  assert.equal(await open(later, beta), beta)
})

test('a legacy terminal uses the conversation’s latest direct cwd and refuses an unverified alias', async t => {
  const { host, runtime, repo } = await evidenceDesk(t)
  const root = await realpath(repo.dir), alias = join(root, 'old-link')
  await symlink(root, alias, 'dir')
  const id = sessionId('archived-before-folders')
  const old: Session = { id, runtime: runtime.info.id, cwd: alias, createdAt: 1, updatedAt: 1,
    status: { type: 'idle' }, itemsLoaded: true, turns: [] }
  host.registry.upsert(old, null)
  const open = (cwd: string) => host.call('terminal/open', { runtime: runtime.info.id, sessionId: id, cwd, size: { rows: 24, cols: 80 } })
  await assert.rejects(open(alias), /original folder could not be verified/)
  const fresh = await runtime.createSession({ cwd: root })
  host.registry.upsert(old, fresh)
  await assert.rejects(open(alias), /could not be verified/)
  const { terminalId } = await open(root) as { terminalId: string }
  assert.equal((await host.call('terminal/attach', { terminalId }) as { cwd: string }).cwd, root)
})
