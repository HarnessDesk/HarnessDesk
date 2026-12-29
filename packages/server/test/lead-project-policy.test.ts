import assert from 'node:assert/strict'
import { chmod, link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { LeadPermissionPolicy } from '@harnessdesk/protocol'
import { leadCallPolicy, loadLeadProjectPolicy } from '../src/lead/project-policy.js'
import { folderPlace } from '../src/folder-place.js'
import { holdRoots } from '../src/workspace.js'

const desk: LeadPermissionPolicy = { version: 1, revision: 1, mode: 'default', rules: [] }
const rig = async (t: { after(fn: () => Promise<void>): void }) => {
  const root = await mkdtemp(join(tmpdir(), 'hd-lead-policy-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, '.harnessdesk'))
  return { root, path: join(root, '.harnessdesk', 'lead.json') }
}

test('Lead project policy is absent or a detached parsed narrowing policy', async t => {
  const { root, path } = await rig(t)
  assert.equal(await loadLeadProjectPolicy(root, desk), null)
  const narrowing = { ...desk, mode: 'plan' }
  await writeFile(path, JSON.stringify(narrowing))
  assert.deepEqual(await loadLeadProjectPolicy(root, desk), narrowing)
})

test('a widening or mixed Lead project policy blocks management', async t => {
  const { root, path } = await rig(t)
  for (const policy of [{ ...desk, mode: 'manage' }, { ...desk, rules: [
    { id: 'allow-start', effect: 'allow', method: 'flow/start-goal', action: null, project: null },
    { id: 'deny-goal', effect: 'deny', method: 'goal/read', action: null, project: null },
  ] }]) {
    await writeFile(path, JSON.stringify(policy))
    await assert.rejects(loadLeadProjectPolicy(root, desk), /widen/i)
  }
})

test('malformed, oversized, and linked Lead policy files fail closed', async t => {
  const { root, path } = await rig(t)
  for (const text of ['{', JSON.stringify({ ...desk, unexpected: true }), ' '.repeat(64 * 1024 + 1)]) {
    await writeFile(path, text)
    await assert.rejects(loadLeadProjectPolicy(root, desk))
  }
  const target = join(root, 'outside.json')
  await writeFile(target, JSON.stringify(desk))
  await rm(path)
  await symlink(target, path)
  await assert.rejects(loadLeadProjectPolicy(root, desk), /link/)
  await rm(path)
  await link(target, path)
  await assert.rejects(loadLeadProjectPolicy(root, desk), /link/)
  await rm(join(root, '.harnessdesk'), { recursive: true })
  const other = join(root, 'other')
  await mkdir(other); await writeFile(join(other, 'lead.json'), JSON.stringify(desk))
  await symlink(other, join(root, '.harnessdesk'))
  await assert.rejects(loadLeadProjectPolicy(root, desk), /link/)
})

test('a call to a project is refused by name when its rules cannot be used, and only no rules at all means none', async t => {
  const { root, path } = await rig(t)
  const refused = async (other: string, own: string) => {
    await assert.rejects(leadCallPolicy(root, desk, false), (error: any) => error.wireCode === other)
    await assert.rejects(leadCallPolicy(root, desk, true), (error: any) => error.wireCode === own)
  }
  assert.equal(await leadCallPolicy(root, desk, false), null)
  await writeFile(path, JSON.stringify({ ...desk, mode: 'plan' }))
  assert.deepEqual(await leadCallPolicy(root, desk, false), { ...desk, mode: 'plan' })
  for (const text of ['{', JSON.stringify({ ...desk, mode: 'manage' })]) { await writeFile(path, text); await refused('lead-project-rules', 'lead-own-rules') }
  await writeFile(path, JSON.stringify(desk))
  if (process.getuid?.() !== 0) { await chmod(path, 0); await refused('lead-project-rules', 'lead-own-rules'); await chmod(path, 0o600) }
  let answer!: () => void
  holdRoots([root], [new Promise<void>(resolve => { answer = resolve })])
  await refused('lead-project-silent', 'lead-own-silent')
  answer(); await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(await leadCallPolicy(root, desk, false), desk, 'a disk that answers again is asked again')
  await rm(root, { recursive: true })
  await refused('lead-project-gone', 'lead-project-closed')
})

test('a folder is gone only when the disk says so, and a look at it never waits past the deadline', async t => {
  const { root } = await rig(t), real = await realpath(root), at = join(root, 'web')
  assert.deepEqual(await folderPlace(root), { state: 'there', path: real })
  assert.deepEqual(await folderPlace(at), { state: 'gone', path: join(real, 'web') }, 'where it was, with the links above it resolved')
  await writeFile(at, 'a file where the folder above it was')
  assert.equal((await folderPlace(join(at, 'app'))).state, 'gone')
  const failing = (code: string) => async () => ({ settled: 'error' as const, error: Object.assign(new Error('synthetic'), { code }) })
  for (const code of ['EACCES', 'EPERM', 'EIO', 'ESTALE']) assert.deepEqual(await folderPlace(at, failing(code)), { state: 'there', path: at }, code)
  assert.deepEqual(await folderPlace(at, async () => ({ settled: 'late' })), { state: 'silent', path: at })
})
