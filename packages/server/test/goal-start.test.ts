import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { clientTierFor, parseClientMessage, type FlowPreview, type GoalView, type SeatRecord, type WorkspaceEntry } from '@harnessdesk/protocol'

import { StateStore } from '../src/state.js'
import { GoalStore } from '../src/goals/store.js'
import { Client, halt, start } from './fixtures/harness.js'
import { makeRepo, writeAgent } from './fixtures/evidence-desk.js'
import { tempDir } from './scratch.js'

const teamFlow = 'version: 2\nname: Inspect\nroles:\n  reader: { kind: agent, uses: scout, grant: read }\nseed: { role: reader, title: Inspect }\nrules: []\n'

const rig = async (t: TestContext) => {
  const repo = await makeRepo('hd-plain-team-project-')
  const stateDir = tempDir('hd-plain-team-state-')
  const state = new StateStore(join(stateDir, 'state.json'))
  await state.load()
  await state.touchWorkspace({ path: repo.dir, realPath: await realpath(repo.dir), name: basename(repo.dir), lastOpenedAt: 1 })
  await writeAgent(stateDir)
  const harness = await start({ state, builtinAgents: join(stateDir, 'builtins'), catalogRefreshMs: 0 }, stateDir)
  const client = await Client.connect(harness.server)
  t.after(async () => {
    client.close()
    await halt(harness)
    await rm(stateDir, { recursive: true, force: true })
    await rm(repo.dir, { recursive: true, force: true })
  })
  return { ...harness, client, repo, state }
}

test('plain Team start admits its remembered project before a selected Agent is seated', async (t) => {
  const { client, repo, state } = await rig(t)
  const generic = await client.call('goal/create', { root: repo.dir, sentence: 'No implicit authority' }) as GoalView
  assert.equal(state.state.workspaces[0]?.shellIdentity, undefined)
  await assert.rejects(client.call('goal/seat', { goal: generic.goal.id, agent: 'scout' }), /outside every project opened here/)
  const team = await client.call('goal/start', { root: repo.dir, sentence: 'Inspect the cart', checkout: 'shared' }) as GoalView
  assert.ok(state.state.workspaces.find(entry => entry.path === repo.dir)?.shellIdentity)
  const seat = await client.call('goal/seat', { goal: team.goal.id, agent: 'scout' }) as SeatRecord
  assert.equal(seat.checkout.project, team.goal.root)
  assert.equal(seat.agent?.id, 'scout')
})

test('plain Team start refuses an unknown folder without granting authority or creating a Team', async (t) => {
  const { client, state } = await rig(t)
  const other = await makeRepo('hd-plain-team-other-')
  t.after(() => rm(other.dir, { recursive: true, force: true }))
  await assert.rejects(client.call('goal/start', { root: other.dir, sentence: 'Unknown project' }), /outside every folder and repository opened here/)
  assert.equal(state.state.workspaces.some(entry => entry.path === other.dir), false)
  assert.deepEqual(await client.call('goal/list', {}), [])
})

test('a folder that became a Git project after it was opened is taken as one, and refused in those words where its Git lies elsewhere', async (t) => {
  const { client, state } = await rig(t)
  const folder = tempDir('hd-plain-team-became-git-')
  t.after(() => rm(folder, { recursive: true, force: true }))
  await client.call('workspace/open', { path: folder })
  assert.equal((state.state.workspaces.find(entry => entry.path === folder)?.shellIdentity as { gitCommonDir: string | null } | undefined)?.gitCommonDir, null)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, stdio: 'ignore' })
  git('init', '-q')
  git('-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', 'commit', '-q', '--allow-empty', '-m', 'first')
  await client.call('goal/start', { root: folder, sentence: 'After git init' })
  assert.equal((state.state.workspaces.find(entry => entry.path === folder)?.shellIdentity as { gitCommonDir: string | null } | undefined)?.gitCommonDir, join(realpathSync(folder), '.git'))

  const other = tempDir('hd-plain-team-git-elsewhere-')
  t.after(() => rm(other, { recursive: true, force: true }))
  await client.call('workspace/open', { path: other })
  await writeFile(join(other, '.git'), `gitdir: ${join(folder, '.git')}\n`)
  await assert.rejects(client.call('goal/start', { root: other, sentence: 'After it was pointed elsewhere' }),
    /^Error: This folder became a Git project after you opened it\. Open the folder again, then try again\.$|^This folder became a Git project after you opened it\. Open the folder again, then try again\.$/)
  await client.call('workspace/open', { path: other })
  await client.call('goal/start', { root: other, sentence: 'After opening it again' })
})

test('plain Team start refuses a changed captured checkout until the person opens it again', async (t) => {
  const { client, repo, state } = await rig(t)
  await client.call('workspace/open', { path: repo.dir })
  const saved = structuredClone(state.state.workspaces.find(entry => entry.path === repo.dir)?.shellIdentity)
  const replacement = await makeRepo('hd-plain-team-replacement-')
  t.after(() => rm(replacement.dir, { recursive: true, force: true }))
  await repo.git('config', 'core.worktree', replacement.dir)
  await assert.rejects(client.call('goal/start', { root: repo.dir, sentence: 'Changed project' }), (error: Error) => {
    assert.equal(error.message, 'The project checkout changed. Open the project folder again, then try again.')
    assert.doesNotMatch(error.message, /preview/i)
    return true
  })
  assert.deepEqual(state.state.workspaces.find(entry => entry.path === repo.dir)?.shellIdentity, saved)
  assert.deepEqual(await client.call('goal/list', {}), [])
})

test('plain and Flow Team starts honour the captured directory when a different checkout takes its pathname', async t => {
  const { client, repo } = await rig(t)
  const root = await realpath(repo.dir)
  const opened = await client.call('workspace/open', { path: root }) as WorkspaceEntry
  const expectedFolder = { path: root, identity: opened.folderIdentity }
  const preview = await client.call('flow/preview', { root, source: teamFlow }) as FlowPreview
  assert.ok(preview.token, JSON.stringify(preview.problems))
  const other = await makeRepo('hd-team-new-owner-')
  const retained = root + '-retained'
  await rename(root, retained)
  t.after(() => rm(retained, { recursive: true, force: true }))
  await rename(other.dir, root)
  await assert.rejects(client.call('goal/start', { root, expectedFolder, sentence: 'Work in the original directory' }), /project folder changed/)
  await assert.rejects(client.call('flow/start-goal', { root, expectedFolder, source: teamFlow, token: preview.token, sentence: 'Run in the original directory' }), /project folder changed|Review the dry run again/)
  assert.deepEqual(await client.call('goal/list', {}), [])
  const replacement = await client.call('workspace/open', { path: root }) as WorkspaceEntry
  assert.notEqual(replacement.folderIdentity, expectedFolder.identity)
  const team = await client.call('goal/start', { root, expectedFolder: { path: root, identity: replacement.folderIdentity }, sentence: 'Work in the newly opened directory' }) as GoalView
  assert.equal(team.goal.root, root)
})

for (const kind of ['plain', 'Flow']) test(`a queued ${kind} Team checks the original directory when the Goal transaction reaches it`, async t => {
  const { client, repo, state } = await rig(t)
  const root = await realpath(repo.dir)
  const opened = await client.call('workspace/open', { path: root }) as WorkspaceEntry
  const expectedFolder = { path: root, identity: opened.folderIdentity }
  const preview = kind === 'Flow' ? await client.call('flow/preview', { root, source: teamFlow }) as FlowPreview : null
  if (preview) assert.ok(preview.token, JSON.stringify(preview.problems))
  let entered!: () => void, release!: () => void, captured!: () => void
  const holding = new Promise<void>(resolve => { entered = resolve })
  const resume = new Promise<void>(resolve => { release = resolve })
  const admitted = new Promise<void>(resolve => { captured = resolve })
  const save = GoalStore.prototype.save
  t.mock.method(GoalStore.prototype, 'save', async function (this: GoalStore, ...args: Parameters<typeof save>) {
    if (args[0].goal.sentence === 'First Goal') { entered(); await resume }
    return save.apply(this, args)
  })
  const first = client.call('goal/create', { root, sentence: 'First Goal' })
  await holding
  const touch = state.touchWorkspace.bind(state)
  t.mock.method(state, 'touchWorkspace', async (...args: Parameters<typeof touch>) => {
    const result = await touch(...args)
    captured()
    return result
  })
  const input = { root, expectedFolder, sentence: 'Second Team' }
  const queued = preview
    ? client.call('flow/start-goal', { ...input, source: teamFlow, token: preview.token })
    : client.call('goal/start', input)
  try {
    await admitted
    const other = await makeRepo('hd-team-queued-new-owner-')
    const retained = root + '-retained'
    await rename(root, retained)
    t.after(() => rm(retained, { recursive: true, force: true }))
    await rename(other.dir, root)
  } finally { release() }
  await first
  await assert.rejects(queued, /project folder changed/)
  const goals = await client.call('goal/list', {}) as GoalView[]
  assert.deepEqual(goals.map(view => view.goal.sentence), ['First Goal'])
})

test('plain Team start is renderer-only and rejects caller-supplied checkout paths', () => {
  assert.equal(clientTierFor('goal/start'), null)
  const params = { root: '/repo', sentence: 'Inspect the cart', checkout: 'isolated' }
  assert.deepEqual(parseClientMessage({ id: 1, method: 'goal/start', params }).params, params)
  assert.throws(() => parseClientMessage({ id: 1, method: 'goal/start', params: { ...params, cwd: '/other' } }), /cwd/)
  const bound = { ...params, expectedFolder: { path: '/repo', identity: 'original' } }
  assert.deepEqual(parseClientMessage({ id: 1, method: 'goal/start', params: bound }).params, bound)
  assert.throws(() => parseClientMessage({ id: 1, method: 'goal/start', params: { ...bound, cwd: '/other' } }), /cwd/)
  assert.throws(() => parseClientMessage({ id: 1, method: 'goal/start', params: { ...params, expectedFolder: 4 } }), /expectedFolder/)
  assert.throws(() => parseClientMessage({ id: 1, method: 'goal/start', params: { ...params, sentence: ' ' } }), /sentence/)
})
