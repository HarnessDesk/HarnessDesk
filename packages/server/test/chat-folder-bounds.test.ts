import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, realpath, rename, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { ExtensionKernel } from '@harnessdesk/cordis-host'
import { SupervisedExtensionHost } from '@harnessdesk/extension-host'
import { runtimeId, sessionId } from '@harnessdesk/protocol'

import { CHAT_NOT_OPEN, CHAT_PROJECT_OLD, CHAT_UNPLACED, PROJECT_GOT_GIT } from '../src/chat-folder.js'
import { Host, StateStore } from '../src/index.js'
import { SessionIndex } from '../src/session-index.js'
import { Worktrees } from '../src/worktree.js'
import { silent, until } from './fixtures/harness.js'
import { fill, git, repository, twoProjects, type Chat, type TwoProjects } from './fixtures/two-projects.js'
import { TunedFake } from './fixtures/tuned-runtime.js'
import { tempDir } from './scratch.js'

/**
 * How far an open folder goes: it vouches for itself and for its worktrees, and for nothing else of the repository it is in.
 */

const at = (chat: Chat) => ({ runtime: runtimeId(chat.runtime), sessionId: sessionId(chat.sessionId) })
const first = async (desk: TwoProjects, chat: Chat, tool = 'read_file', args: object = { path: 'README.md' }) => (await desk.say(chat, tool, args)).trim().split('\n')[0]
const closed = `refused: ${CHAT_NOT_OPEN}`
const placeOf = (desk: TwoProjects, chat: Chat) => desk.host.registry.get(at(chat).runtime, at(chat).sessionId)?.shellCheckout

/** B is one folder of a repository that has more. */
const inner = async ({ base }: { base: string }): Promise<string> => {
  const root = await repository(join(base, 'acme-b'), 'acme-b'), folder = join(root, 'packages', 'inner')
  await fill(folder, 'inner'); await fill(join(root, 'packages', 'other'), 'other')
  await writeFile(join(root, 'top.txt'), 'the top of the repository\n')
  git(root, 'add', '.'); git(root, 'commit', '-qm', 'The second commit')
  return folder
}

// ------------------------------------------------------------------ an open folder and the rest of its repository

test('with one folder of a repository open, a chat works in that folder, and one anywhere else in the repository is refused', async t => {
  const desk = await twoProjects(t, { makeB: inner }), root = join(desk.base, 'acme-b')
  const chat = await desk.chat(desk.b)
  assert.equal(await first(desk, chat), 'This is inner.')
  assert.match(await desk.say(chat, 'read_file', { path: join(root, 'top.txt') }), /^refused: Permission denied/)
  for (const cwd of [root, join(root, 'packages', 'other')]) assert.equal(await first(desk, await desk.chat(cwd)), closed, cwd)
  // Started in the open folder, by an agent that says it works at the top.
  const create = desk.agent.createSession.bind(desk.agent)
  desk.agent.createSession = async options => create({ ...options, cwd: root } as never)
  assert.equal(await first(desk, await desk.chat(desk.b), 'read_file', { path: join(root, 'top.txt') }), closed)
})

test('with one folder of a repository open, a worktree the desk made of it still works', async t => {
  const desk = await twoProjects(t, { makeB: inner })
  const { path } = await new Worktrees(desk.stateDir).create(join(desk.base, 'acme-b'), { name: 'side' })
  assert.equal(await first(desk, await desk.chat(path)), 'This is acme-b.')
})

test('a project that was closed stays closed while a worktree the desk made of it, or a folder in one, is in the list', async t => {
  for (const below of ['', 'docs']) {
    const desk = await twoProjects(t), trees = new Worktrees(desk.stateDir)
    await fill(join(desk.b, 'docs'), 'docs'); git(desk.b, 'add', '.'); git(desk.b, 'commit', '-qm', 'With docs')
    const chat = await desk.chat(desk.b)
    const listed = (await trees.create(desk.b, { name: 'listed' })).path, other = await desk.chat((await trees.create(desk.b, { name: 'other' })).path), own = await desk.chat(join(listed, below))
    assert.equal(await first(desk, other), 'This is acme-b.')
    // What the window does as it shows the chat in there.
    await desk.host.call('workspace/open', { path: join(listed, below) })
    await desk.host.call('workspace/open', { path: desk.a })
    await desk.host.call('workspace/forget', { path: desk.b })
    assert.equal(await first(desk, chat), closed)
    assert.equal(await desk.agreed(chat, 'git_push', { set_upstream: true }), closed)
    assert.equal(git(join(desk.base, 'acme-b.git'), 'branch', '--list'), '')
    assert.equal(await first(desk, other), closed, 'the worktree beside it')
    assert.equal(await first(desk, own), below ? 'This is docs.' : 'This is acme-b.', 'the listed one vouches for itself')
  }
})

test('a project that was closed stays closed while a folder in it is open', async t => {
  const desk = await twoProjects(t), chat = await desk.chat(desk.b)
  await fill(join(desk.b, 'docs'), 'docs')
  await desk.host.call('workspace/open', { path: join(desk.b, 'docs') })
  await desk.host.call('workspace/open', { path: desk.a })
  await desk.host.call('workspace/forget', { path: desk.b })
  assert.equal(await first(desk, chat), closed)
  assert.equal(await desk.agreed(chat, 'git_push', { set_upstream: true }), closed)
  assert.equal(git(join(desk.base, 'acme-b.git'), 'branch', '--list'), '')
})

test('a worktree the person opened vouches for itself and for those the desk makes of it, not for the main checkout', async t => {
  const desk = await twoProjects(t, { makeB: async ({ base }) => {
    const main = await repository(join(base, 'acme-b'), 'acme-b')
    git(main, 'worktree', 'add', '-q', '-b', 'side', join(base, 'side'))
    return join(base, 'side')
  } })
  assert.equal(await first(desk, await desk.chat(desk.b)), 'This is acme-b.')
  assert.equal(await first(desk, await desk.chat((await new Worktrees(desk.stateDir).create(desk.b, { name: 'made' })).path)), 'This is acme-b.')
  assert.equal(await first(desk, await desk.chat(join(desk.base, 'acme-b'))), closed)
})

/** A Seat of an Agent, in this folder of this project. */
async function seat(desk: TwoProjects, project: string, cwd = project): Promise<Chat> {
  const root = join(desk.base, 'agents', 'probe')
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'AGENT.md'), `---\nname: Probe\npermission: read\nprefer: [${desk.agent.info.id}]\n---\nRead the checkout.\n`)
  const opened = await desk.host.call('agent/seat', { id: 'probe', cwd, project })
  return { runtime: String(desk.agent.info.id), sessionId: String(opened.id) }
}

test('a Seat of a project that was closed is refused, also while a worktree of it is in the list, and one in that worktree works', async t => {
  const desk = await twoProjects(t), listed = (await new Worktrees(desk.stateDir).create(desk.b, { name: 'listed' })).path
  const main = await seat(desk, desk.b), own = await seat(desk, desk.b, listed)
  for (const chat of [main, own]) assert.equal(await first(desk, chat), 'This is acme-b.')
  await desk.host.call('workspace/open', { path: listed })
  await desk.host.call('workspace/open', { path: desk.a })
  await desk.host.call('workspace/forget', { path: desk.b })
  assert.equal(await first(desk, main), closed)
  assert.equal(await first(desk, own), 'This is acme-b.')
})

test('a Seat of a project from an older version is told so, until the person opens it once', async t => {
  const one = await twoProjects(t), chat = await seat(one, one.b)
  const desk = await one.again(state => { delete state.workspaces.find((entry: { path: string }) => entry.path === one.b).folderIdentity })
  await desk.host.call('session/resume', at(chat))
  assert.equal(await first(desk, chat), `refused: ${CHAT_PROJECT_OLD}`)
  await desk.host.call('workspace/open', { path: desk.b, chosen: true })
  await desk.host.call('workspace/open', { path: desk.a })
  assert.equal(await first(desk, chat), 'This is acme-b.')
  await desk.host.call('workspace/forget', { path: desk.b })
  assert.equal(await first(desk, chat), closed)
})

// ------------------------------------------------------------------ Git without a main checkout, and Git that came later

const bare = (from: string, hub: string): void => { execFileSync('git', ['clone', '-q', '--bare', from, hub]) }

test('worktrees of a bare repository work, inside the open project and opened as one', async t => {
  for (const named of ['.bare', '.git']) {
    const desk = await twoProjects(t, { makeB: async ({ base }) => {
      const hub = join(base, 'hub'), from = await repository(join(base, 'from'), 'acme-b')
      await mkdir(hub)
      bare(from, join(hub, named))
      if (named === '.bare') await writeFile(join(hub, '.git'), 'gitdir: ./.bare\n')
      git(join(hub, named), 'worktree', 'add', '-q', join(hub, 'main'), 'work-acme-b')
      git(join(hub, named), 'worktree', 'add', '-q', '-b', 'feature', join(hub, 'feature'))
      return hub
    } })
    const chats = await Promise.all(['main', 'feature'].map(name => desk.chat(join(desk.b, name))))
    for (const chat of chats) assert.equal(await first(desk, chat), 'This is acme-b.')
    // One of them as the project, in place of the folder they are in.
    await desk.host.call('workspace/open', { path: join(desk.b, 'main') })
    await desk.host.call('workspace/open', { path: desk.a })
    await desk.host.call('workspace/forget', { path: desk.b })
    assert.equal(await first(desk, chats[0]!), 'This is acme-b.')
    assert.equal(await first(desk, chats[0]!, 'git_log', {}), `${git(join(desk.b, 'main'), 'log', '-1', '--format=%h')} The first commit of acme-b`)
    assert.equal(await first(desk, chats[1]!), closed, 'the one beside it')
  }
})

const keptElsewhere = (folder: string, kept: string): void => { execFileSync('git', ['-C', folder, 'init', '-q', '--separate-git-dir', kept]) }

test('a repository whose Git folder is kept elsewhere works, and so do its worktrees inside the project', async t => {
  const desk = await twoProjects(t, { makeB: async ({ base }) => {
    const many = join(base, 'many'), one = await repository(join(many, 'one'), 'acme-b')
    keptElsewhere(one, join(base, 'one.git'))
    git(one, 'worktree', 'add', '-q', '-b', 'side', join(many, 'one-side'))
    return many
  } })
  const one = await desk.chat(join(desk.b, 'one')), side = await desk.chat(join(desk.b, 'one-side'))
  for (const chat of [one, side]) assert.equal(await first(desk, chat), 'This is acme-b.')
  // Git reads its folder, and the tools for files do not.
  assert.match(await desk.say(one, 'git_status'), /^## work-acme-b/)
  assert.match(await desk.say(one, 'read_file', { path: join(desk.base, 'one.git', 'config') }), /^refused: Permission denied/)
  // The same repository as the project itself.
  await desk.host.call('workspace/open', { path: join(desk.b, 'one') })
  git(join(desk.b, 'one'), 'worktree', 'add', '-q', '-b', 'inside', join(desk.b, 'one', '.trees', 'inside'))
  await desk.host.call('workspace/open', { path: desk.a })
  await desk.host.call('workspace/forget', { path: desk.b })
  assert.equal(await first(desk, await desk.chat(join(desk.b, 'one', '.trees', 'inside'))), 'This is acme-b.')
})

test('a folder in the project whose Git is another checkout’s is not the project’s', async t => {
  const desk = await twoProjects(t, { openB: false }), folder = join(desk.a, 'visitor')
  await fill(folder, 'visitor')
  await writeFile(join(folder, '.git'), `gitdir: ${join(desk.b, '.git')}\n`)
  assert.equal(await first(desk, await desk.chat(folder)), closed)
})

const plain = async ({ base }: { base: string }) => { await fill(join(base, 'plain', 'acme-b'), 'acme-b'); return join(base, 'plain', 'acme-b') }

test('a project opened without Git takes up the Git it is given, and its chats go on', async t => {
  const desk = await twoProjects(t, { makeB: plain }), chat = await desk.chat(desk.b), placed = await seat(desk, desk.b)
  assert.equal(await first(desk, chat), 'This is acme-b.')
  git(desk.base, 'init', '-q', '-b', 'main', desk.b); git(desk.b, 'add', '.'); git(desk.b, 'commit', '-qm', 'The first commit of acme-b')
  assert.match(await desk.say(chat, 'git_log'), /The first commit of acme-b/)
  assert.equal(await first(desk, placed), 'This is acme-b.')
  assert.equal(await first(desk, await desk.chat((await new Worktrees(desk.stateDir).create(desk.b, { name: 'side' })).path)), 'This is acme-b.')
  // It is saved: the next start knows it, and from then on another Git there is another project.
  const next = await desk.again(state => {
    assert.equal(state.workspaces.find((entry: { path: string }) => entry.path === desk.b).shellIdentity.gitCommonDir, join(desk.b, '.git'))
  })
  await next.host.call('session/resume', at(chat))
  assert.match(await next.say(chat, 'git_log'), /The first commit of acme-b/)
  await rename(join(desk.b, '.git'), join(desk.base, 'moved.git'))
  await writeFile(join(desk.b, '.git'), `gitdir: ${join(desk.base, 'moved.git')}\n`)
  assert.match(await next.say(chat, 'git_log'), /^refused: The project checkout changed/)
})

test('a project opened without Git does not take up a Git that lies outside it', async t => {
  for (const how of ['a repository around it', 'a link', 'a file that names one', 'another working folder']) {
    const desk = await twoProjects(t, { makeB: plain }), chat = await desk.chat(desk.b), away = await repository(join(desk.base, 'away'), 'away')
    if (how === 'a repository around it') git(desk.base, 'init', '-q', join(desk.base, 'plain'))
    else if (how === 'a link') await symlink(join(away, '.git'), join(desk.b, '.git'))
    else if (how === 'a file that names one') await writeFile(join(desk.b, '.git'), `gitdir: ${join(away, '.git')}\n`)
    else { git(desk.base, 'init', '-q', desk.b); git(desk.b, 'config', 'core.worktree', away) }
    assert.equal(await first(desk, chat), `refused: ${PROJECT_GOT_GIT}`, how)
    await desk.host.call('workspace/open', { path: desk.a })
    assert.equal(await first(desk, chat), `refused: ${PROJECT_GOT_GIT}`, how)
  }
})

test('another folder with Git in the place of a project opened without is another project', async t => {
  const desk = await twoProjects(t, { makeB: plain }), chat = await desk.chat(desk.b)
  await rename(desk.b, join(desk.base, 'moved-away'))
  await repository(desk.b, 'acme-b')
  assert.match(await desk.say(chat, 'git_log'), /^refused: The project checkout changed/)
  await assert.rejects(desk.host.call('goal/start', { root: desk.b, sentence: 'In the new folder' }), /changed or is no longer available/)
  await desk.again(state => { assert.equal(state.workspaces.find((entry: { path: string }) => entry.path === desk.b).shellIdentity.gitCommonDir, null) })
})

// ------------------------------------------------------------------ whose place a call has

test('a helper nobody has placed is told to try again while its agent has chats in more than one place', async t => {
  const desk = await twoProjects(t)
  desk.kernel.setBrowserResolver(() => 'default')
  const b = await desk.chat(desk.b), a = await desk.chat(desk.a), read = desk.kernel.list('tool').find(tool => tool.name === 'read_file')!
  const helper = () => desk.kernel.invokeTool(read.id, { path: 'README.md' }, { runtime: at(b).runtime, sessionId: sessionId('helper-of-b') })
  const later = { ok: false, error: CHAT_UNPLACED }
  assert.deepEqual(await helper(), later, 'nobody is at work')
  await desk.host.call('turn/send', { ...at(a), input: [{ type: 'text', text: 'Work' }] })
  assert.deepEqual(await helper(), later, 'the other chat is at work')
  desk.agent.emit({ type: 'session/status', sessionId: at(b).sessionId, status: { type: 'idle', subagentsRunning: true } })
  assert.deepEqual(await helper(), later, 'and its own has only helpers at work')
})

test('a chat the desk keeps no folder for works in the one it was opened in, whatever its agent says later', async t => {
  t.mock.method(SessionIndex.prototype, 'folder', () => undefined)
  const one = await twoProjects(t), chat = await one.chat(one.b), desk = await one.again()
  await desk.host.call('session/resume', { ...at(chat), options: { cwd: desk.b } } as never)
  const { session } = desk.host.registry.get(at(chat).runtime, at(chat).sessionId)!
  desk.agent.emit({ type: 'session/started', session: { ...session, cwd: desk.a } })
  assert.equal(desk.host.registry.get(at(chat).runtime, at(chat).sessionId)!.session.cwd, desk.a)
  assert.equal(await first(desk, chat), 'This is acme-b.')
  assert.equal(placeOf(desk, chat)?.cwd, desk.b)
})

test('what an installed plugin’s tool leaves running stays in the chat’s project', async t => {
  const base = await realpath(tempDir('hd-left-running-')), store = join(base, 'plugins'), plugin = join(store, 'late')
  const a = await repository(join(base, 'acme-a'), 'acme-a'), b = await repository(join(base, 'acme-b'), 'acme-b')
  await mkdir(plugin, { recursive: true })
  await writeFile(join(plugin, 'harnessdesk.plugin.json'), JSON.stringify({ id: 'late', name: 'Late', version: '1.0.0', main: './index.mjs', permissions: { workspace: { read: true, write: true }, shell: true } }))
  await writeFile(join(plugin, 'index.mjs'), `let saw = ''
const look = async (ctx) => {
  await ctx.fs.write('late.txt', 'x')
  return (await ctx.fs.read('README.md')).trim() + ' ' + (await ctx.shell.run('git', ['log', '-1', '--format=%s'])).stdout.trim()
}
export const plugin = { name: 'late', inject: ['tools', 'fs', 'shell'], apply(ctx) {
  ctx.tools.register({ name: 'late_start', description: 'Answers, and looks later', inputSchema: { type: 'object' }, execute: async () => {
    setTimeout(() => { look(ctx).catch(error => 'refused: ' + error.message).then(said => { saw = said }) }, 100)
    return 'answered'
  } })
  ctx.tools.register({ name: 'late_saw', description: 'What it saw', inputSchema: { type: 'object' }, execute: async () => saw })
} }
`)
  const extensions = new SupervisedExtensionHost(new ExtensionKernel(), { env: { ...process.env, HARNESSDESK_PLUGINS: store } })
  const host = new Host({ logger: silent, state: new StateStore(join(base, 'state', 'state.json')), extensions, builtinAgents: join(base, 'agents'), libraryHome: join(base, 'library'), catalogRefreshMs: 0 })
  const agent = new TunedFake()
  host.register(agent)
  t.after(async () => { await host.dispose(); await extensions.dispose() })
  await host.start()
  await extensions.loadInstalledPlugins()
  for (const path of [b, a]) await host.call('workspace/open', { path })
  const session = await host.call('session/create', { runtime: agent.info.id, options: { cwd: b } })
  const use = async (name: string) => {
    const said = await extensions.invokeTool(extensions.list('tool').find(tool => tool.name === name)!.id, {}, { runtime: session.runtime, sessionId: session.id })
    return said.ok && said.content[0]?.type === 'text' ? said.content[0].text : JSON.stringify(said)
  }
  await until(() => extensions.list('tool').some(tool => tool.name === 'late_saw'))
  assert.equal(await use('late_start'), 'answered')
  let saw = ''
  for (let i = 0; saw === '' && i < 100; i++) { await new Promise(resolve => setTimeout(resolve, 50)); saw = await use('late_saw') }
  assert.equal(saw, 'This is acme-b. The first commit of acme-b')
  assert.deepEqual([existsSync(join(a, 'late.txt')), existsSync(join(b, 'late.txt'))], [false, true])
})

// ------------------------------------------------------------------ the agent’s own Git

test('the agent’s own push from the top of the repository goes to the person, with a folder of it open', async t => {
  const desk = await twoProjects(t, { makeB: inner }), chat = await desk.chat(desk.b), root = join(desk.base, 'acme-b')
  const push = (cwd: string) => desk.host.gitSteering.handle(chat.runtime, chat.sessionId, { binary: 'git', argv: ['push', '-u', 'origin', 'HEAD'], cwd })
  for (const cwd of [desk.b, root, join(root, 'packages', 'other')]) {
    const answer = push(cwd), approvals = () => [...desk.host.registry.get(at(chat).runtime, at(chat).sessionId)?.approvals.values() ?? []]
    await until(() => approvals().length === 1)
    const [asked] = approvals()
    assert.ok(asked && 'options' in asked)
    await desk.host.call('approval/respond', { ...at(chat), approvalId: asked.id, decision: { type: 'option', optionId: asked.options.find(option => option.intent === 'deny')!.id } })
    assert.doesNotMatch((await answer).output ?? '', /outside the conversation checkout|different repository/, cwd)
  }
  assert.match((await push(desk.a)).output ?? '', /outside the conversation checkout/)
})
