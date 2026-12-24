import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { CommandConsent, ExtensionKernel, JOB_PROJECT_MOVED, PermissionGate } from '@harnessdesk/cordis-host'
import { SupervisedExtensionHost } from '@harnessdesk/extension-host'
import { NO_PERMISSIONS, PHONE_CARD_ASK_MS, SCREEN_ARGUMENT_CHARS, type CommandContribution, type ConsentMode, type ConsentRecordEntry, type PluginAction, type PluginPermissions, type ScopeQuery } from '@harnessdesk/protocol'
import { Host, StateStore } from '../src/index.js'
import { dispatch, type HostContext } from '../src/methods/index.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/**
 * A command a plugin's own screen asks to run (`app.run`). The page is the
 * plugin's code, so nothing it says counts as the person's word: what these
 * tests hold is that the grant is checked, that the person is asked every
 * time, and that one yes runs one command once.
 */

const PUBLISH: PluginAction = { id: 'publish', sentence: 'Publish the cut', undoable: false, audience: 'public', defaultMode: 'ask', fromNowOn: true }

const fixture = (options: { readonly permissions?: Partial<PluginPermissions>; readonly action?: PluginAction } = {}) => {
  const owner = 'studio#1'
  const command = (name: string, action?: string, revision = 1) => ({ kind: 'command', id: `cmd-${name}`, owner, revision, scope: { kind: 'global' }, name, description: name, ...(action ? { action } : {}) }) as unknown as CommandContribution
  const state = {
    permissions: { ...NO_PERMISSIONS, app: true, appCommands: ['publish', 'plain'], ...options.permissions } as PluginPermissions,
    commands: [command('publish', 'publish'), command('plain'), command('erase')],
    action: options.action ?? PUBLISH,
    mode: undefined as ConsentMode | undefined,
    project: null as string | null,
    folder: null as string | null,
    now: 1_000_000,
    ran: [] as { readonly name: string; readonly argument: string; readonly scope: ScopeQuery }[],
    records: [] as ConsentRecordEntry[],
    closed: [] as string[],
    fail: null as string | null,
  }
  const commands = new CommandConsent({
    targetFor: (name, _scope, asked) => {
      const found = state.commands.find(one => one.name === name && (asked === undefined || asked === owner))
      return found && { command: found, plugin: 'studio', name: 'Studio', ...(found.action === state.action.id ? { action: state.action } : {}) }
    },
    // As the host has it: the gate, over the plugin's permissions as they are now.
    assertScreen: ({ command }) => new PermissionGate(state.permissions, () => null).assertAppCommand(command.name),
    run: async (command, argument, scope) => {
      if (state.fail) throw new Error(state.fail)
      state.ran.push({ name: command.name, argument, scope })
      return true
    },
    // As the host has it: a call in no conversation belongs to no conversation's project.
    projectOf: async scope => scope.sessionId ? '/work/another' : null,
    openProject: async () => state.project,
    openFolder: () => state.folder,
    modeFor: async project => project === state.project ? state.mode : undefined,
    record: async entry => { state.records.push(entry) },
    onClosed: ask => state.closed.push(ask),
    now: () => state.now,
  })
  const ctx = { commands } as unknown as HostContext
  return {
    state, command, commands, ctx,
    ask: (name: string, argument = '', extra: object = {}) => dispatch(ctx, 'command/run', { name, argument, owner, screen: true, ...extra }),
    answer: (ask: string, yes: boolean) => dispatch(ctx, 'command/answer', { ask, yes }),
  }
}

test('a screen is refused a command it was not granted, and nothing is asked or run', async () => {
  const f = fixture()
  await assert.rejects(f.ask('erase'), /not granted \/erase/)
  f.state.permissions = { ...f.state.permissions, appCommands: undefined } as unknown as PluginPermissions
  await assert.rejects(f.ask('publish'), /not granted \/publish/)
  f.state.permissions = { ...NO_PERMISSIONS, appCommands: ['publish'] }
  await assert.rejects(f.ask('publish'), /not granted a screen/)
  assert.deepEqual(f.state.ran, [])
  assert.deepEqual(f.state.records, [])
})

test('a host that does not say what a screen may run lets none run', async () => {
  const f = fixture()
  const bare = new CommandConsent({
    targetFor: () => ({ command: f.state.commands[0]!, plugin: 'studio', name: 'Studio' }),
    run: async () => { throw new Error('ran') }, projectOf: async () => null, modeFor: async () => undefined, record: async () => {},
  })
  await assert.rejects(bare.run({ name: 'publish', argument: '', owner: 'studio#1', screen: true }), /No screen may run a command here/)
})

test('a screen names its own plugin, a command that plugin has, and an argument a person can read whole', async () => {
  const f = fixture()
  await assert.rejects(f.ask('publish', '', { owner: undefined }), /only its own plugin/)
  assert.deepEqual(await f.ask('nothing'), { handled: false })
  assert.deepEqual(await f.ask('publish', '', { owner: 'other#1' }), { handled: false }, 'another plugin’s command of that name is not found')
  await assert.rejects(f.ask('publish', 'x'.repeat(SCREEN_ARGUMENT_CHARS + 1)), /at most 1000 characters/)
  assert.ok((await f.ask('publish', 'x'.repeat(SCREEN_ARGUMENT_CHARS))).ask)
})

test('the person is asked every time: a yes runs that call once, a no runs nothing, and both are written down', async () => {
  const f = fixture()
  const first = await f.ask('publish', 'launch cut')
  assert.equal(first.ask?.sentence, 'Publish the cut')
  assert.equal(first.ask?.name, 'Studio')
  assert.equal(first.ask?.unnamed, undefined)
  assert.deepEqual(f.state.ran, [], 'asking runs nothing')
  assert.deepEqual(await f.answer(first.ask!.ask, true), { handled: true })
  assert.deepEqual(f.state.ran, [{ name: 'publish', argument: 'launch cut', scope: {} }])
  await assert.rejects(f.answer(first.ask!.ask, true), /no longer waiting/)

  const second = await f.ask('publish', 'launch cut')
  assert.ok(second.ask, 'a yes covers one call')
  assert.deepEqual(await f.answer(second.ask!.ask, false), { handled: true })
  assert.equal(f.state.ran.length, 1)
  assert.deepEqual(f.state.records.map(entry => [entry.answer, entry.by, entry.action, entry.details.map(one => [one.label, one.value])]), [
    ['yes', 'person', 'publish', [['Command', '/publish'], ['Argument', 'launch cut']]],
    ['no', 'person', 'publish', [['Command', '/publish'], ['Argument', 'launch cut']]],
  ])
})

test('a command that names no step is still asked about, and the question says so', async () => {
  const f = fixture()
  const { ask } = await f.ask('plain')
  assert.equal(ask?.sentence, 'Run /plain')
  assert.equal(ask?.unnamed, true)
  assert.equal(f.state.ran.length, 0)
  await f.answer(ask!.ask, true)
  assert.deepEqual(f.state.ran.map(one => one.name), ['plain'])
  assert.equal(f.state.records[0]!.action, null)
})

test('a standing yes never answers for a screen; a step turned off is refused', async () => {
  const f = fixture({ action: { ...PUBLISH, undoable: true } })
  f.state.project = '/work/acme'
  f.state.mode = 'act'
  const asked = await f.ask('publish')
  assert.ok(asked.ask, 'asked although this project’s own answer is a lasting yes')
  assert.deepEqual(f.state.ran, [])
  f.state.mode = 'off'
  assert.match((await f.ask('publish')).refusal ?? '', /set to Off/)
  assert.deepEqual(f.state.ran, [])
})

test('opening another project before the answer takes the question back', async () => {
  const f = fixture()
  f.state.project = '/work/acme'
  const { ask } = await f.ask('publish')
  f.state.project = '/work/other'
  await assert.rejects(f.answer(ask!.ask, true), /changed while your answer was saved/)
  assert.deepEqual(f.state.ran, [])
})

test('opening another worktree of the same project before the answer takes the question back, and coming back does not return it', async () => {
  const f = fixture()
  // Two worktrees of one repository share one table of steps, so the project alone does not tell them apart.
  f.state.project = '/work/acme'
  f.state.folder = '/work/acme-one'
  const first = await f.ask('publish')
  f.state.folder = '/work/acme-two'
  await assert.rejects(f.answer(first.ask!.ask, true), /changed/)
  assert.deepEqual(f.state.ran, [])

  f.state.folder = '/work/acme-one'
  const second = await f.ask('publish')
  f.commands.folderChanged()
  assert.deepEqual(f.state.closed, [first.ask!.ask, second.ask!.ask], 'the question closes when the folder changes, not at the answer')
  await assert.rejects(f.answer(second.ask!.ask, true), /no longer waiting/)
  assert.deepEqual(f.state.ran, [])
  assert.deepEqual(f.state.records.map(entry => [entry.answer, entry.by, entry.reason]).at(-1), ['withdrawn', 'host', 'another folder was opened before the answer'])
})

test('a question whose page went away is written down as withdrawn, not as the person’s no', async () => {
  const f = fixture()
  const { ask } = await f.ask('publish')
  assert.deepEqual(await dispatch(f.ctx, 'command/answer', { ask: ask!.ask, yes: false, withdrawn: true }), { handled: true })
  await assert.rejects(f.answer(ask!.ask, true), /no longer waiting/)
  assert.deepEqual(await dispatch(f.ctx, 'command/answer', { ask: ask!.ask, yes: false, withdrawn: true }), { handled: false })
  const other = await f.ask('publish')
  await dispatch(f.ctx, 'command/answer', { ask: other.ask!.ask, yes: true, withdrawn: true }).catch(() => undefined)
  assert.deepEqual(f.state.ran, [], 'a withdrawal is never a yes')
  assert.deepEqual(f.state.records.map(entry => [entry.answer, entry.by]), [['withdrawn', 'host'], ['withdrawn', 'host']])
})

test('a yes counts only while the grant and the command are as they were asked about', async () => {
  const f = fixture()
  const granted = f.state.permissions
  const taken = await f.ask('publish')
  f.state.permissions = { ...granted, appCommands: ['plain'] }
  await assert.rejects(f.answer(taken.ask!.ask, true), /changed/)
  f.state.permissions = granted
  const changed = await f.ask('publish')
  f.state.commands = [f.command('publish', 'publish', 2)]
  await assert.rejects(f.answer(changed.ask!.ask, true), /changed/)
  assert.deepEqual(f.state.ran, [])
})

test('a screen has one question at a time, and one left alone ends as a no', async () => {
  const f = fixture()
  const first = await f.ask('publish', 'one')
  const second = await f.ask('plain', 'two')
  assert.deepEqual(f.state.closed, [first.ask!.ask], 'asking again takes back the last question')
  await assert.rejects(f.answer(first.ask!.ask, true), /no longer waiting/)
  f.state.now += PHONE_CARD_ASK_MS
  await assert.rejects(f.answer(second.ask!.ask, true), /no longer waiting/)
  assert.deepEqual(f.state.ran, [])
  assert.deepEqual(f.state.records.map(entry => [entry.answer, entry.by]), [['withdrawn', 'host'], ['no', 'deadline']])
})

test('a command that failed says why to the one who asked', async () => {
  const f = fixture()
  const { ask } = await f.ask('publish')
  f.state.fail = 'The upload was refused.'
  await assert.rejects(f.answer(ask!.ask, true), /The upload was refused/)
})

test('on the desk itself: only a granted command is asked about, and a step turned off in the open project is refused', async t => {
  const root = await realpath(tempDir('hd-screen-command-'))
  const work = join(root, 'work')
  const directory = join(root, 'plugins', 'studio')
  await mkdir(work)
  await mkdir(join(directory, 'app'), { recursive: true })
  await writeFile(join(directory, 'app', 'index.html'), '<!doctype html>')
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'studio', name: 'Studio', version: '1.0.0', main: './index.js',
    permissions: { app: true, appCommands: ['publish'] }, app: { entry: 'app/index.html' }, proposedApi: ['app'],
    actions: [{ id: 'publish', sentence: 'Publish the cut', undoable: true, fromNowOn: true }],
  }))
  await writeFile(join(directory, 'index.js'), `export const plugin = { name: 'studio', inject: ['commands', 'tools'], apply(ctx) {
    const ran = []
    for (const name of ['publish', 'erase']) ctx.commands.register({ name, description: name, ...(name === 'publish' ? { action: 'publish' } : {}), run: (argument) => { ran.push(name + ' ' + argument) } })
    ctx.tools.register({ name: 'ran', description: 'What ran', inputSchema: {}, execute: () => ran.join(', ') })
  } }`)
  const extensions = new SupervisedExtensionHost(new ExtensionKernel(), { env: { HARNESSDESK_PLUGINS: join(root, 'plugins') }, proposedApiAllowed: () => true })
  const host = new Host({ logger: silent, state: new StateStore(join(root, 'state', 'state.json')), builtinAgents: tempDir('hd-screen-builtins-'), catalogRefreshMs: 0, extensions })
  t.after(async () => { await host.dispose(); await extensions.dispose() })
  await extensions.loadInstalledPlugins()
  await host.start()
  await host.call('workspace/open', { path: work })
  const owner = String(extensions.plugins().find(plugin => plugin.identity.id === 'studio')!.instanceId)
  const ask = (name: string) => host.call('command/run', { name, argument: 'launch cut', owner, screen: true })
  const ran = async () => extensions.invokeTool(extensions.list('tool').find(tool => tool.name === 'ran')!.id, {}, {})

  await assert.rejects(ask('erase'), /not granted \/erase/)
  await host.call('consent/policy/set', { project: work, plugin: 'studio', action: 'publish', mode: 'act' })
  const asked = await ask('publish')
  assert.equal(asked.ask?.sentence, 'Publish the cut', 'a lasting yes for this project still asks')
  await host.call('consent/policy/set', { project: work, plugin: 'studio', action: 'publish', mode: 'off' })
  await assert.rejects(host.call('command/answer', { ask: asked.ask!.ask, yes: true }), { wireCode: 'askGone' })
  assert.match((await ask('publish')).refusal ?? '', /set to Off/)
  await host.call('consent/policy/set', { project: work, plugin: 'studio', action: 'publish', mode: 'ask' })
  const again = await ask('publish')
  assert.deepEqual(await host.call('command/answer', { ask: again.ask!.ask, yes: true }), { handled: true })
  assert.deepEqual(await ran(), { ok: true, content: [{ type: 'text', text: 'publish launch cut' }] })

  // Opened through a link, the steps asked about are those of the folder it led to then, where the command would run.
  if (process.platform === 'win32') return
  const link = join(root, 'current'), other = join(root, 'other')
  await mkdir(other)
  await symlink(work, link)
  await host.call('workspace/open', { path: link })
  await host.call('consent/policy/set', { project: work, plugin: 'studio', action: 'publish', mode: 'off' })
  await symlink(other, `${link}.next`)
  await rename(`${link}.next`, link)
  assert.match((await ask('publish')).refusal ?? '', /set to Off/)
})

test('on the desk itself, with two worktrees of one repository: a screen’s command runs in the one it was approved in, for as long as it runs', async t => {
  const root = await realpath(tempDir('hd-screen-worktrees-'))
  const main = join(root, 'acme'), one = join(root, 'one'), two = join(root, 'two')
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { cwd: main })
  await mkdir(main)
  git('init', '-q', '-b', 'main')
  await writeFile(join(main, 'where.txt'), 'main')
  git('add', '.'); git('commit', '-q', '-m', 'one')
  for (const [branch, folder] of [['one', one], ['two', two]] as const) {
    git('worktree', 'add', '-q', '-b', branch, folder)
    await writeFile(join(folder, 'where.txt'), branch)
  }
  const directory = join(root, 'plugins', 'studio')
  await mkdir(join(directory, 'app'), { recursive: true })
  await writeFile(join(directory, 'app', 'index.html'), '<!doctype html>')
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'studio', name: 'Studio', version: '1.0.0', main: './index.js',
    permissions: { app: true, appCommands: ['publish'], shell: true, workspace: { read: true, write: true } },
    app: { entry: 'app/index.html' }, proposedApi: ['app', 'jobs'],
  }))
  // It says where it is before and after the person opens the other worktree, by every way it has of reaching a folder.
  await writeFile(join(directory, 'index.js'), `export const plugin = { name: 'studio', inject: ['commands', 'tools', 'fs', 'shell', 'workspace'], apply(ctx) {
    const said = []
    const come = async (name) => {
      for (const end = Date.now() + 10_000; !await ctx.fs.exists(name);) {
        if (Date.now() > end) throw new Error(name + ' never came')
        await new Promise(resolve => setTimeout(resolve, 20))
      }
    }
    const where = async () => {
      const { stdout } = await ctx.shell.run(process.execPath, ['-p', 'require("fs").readFileSync("where.txt", "utf8")'])
      said.push([ctx.workspace.root.split('/').pop(), await ctx.fs.read('where.txt'), stdout.trim()].join(' '))
    }
    ctx.jobs.define('render', { title: 'Render', run: async (_input, job) => {
      job.log(job.project.split('/').pop() + ' ' + await ctx.fs.read('where.txt'))
      await come('render.go')
      job.log('then ' + await ctx.fs.read('where.txt'))
    } })
    ctx.commands.register({ name: 'publish', description: 'publish', run: async (argument) => {
      if (argument === 'render') { said.push((await ctx.jobs.start('render')).id); return }
      await where()
      await ctx.fs.write('publish.started', '')
      await come('publish.go')
      await where()
      await ctx.fs.write('published.txt', 'yes')
      await ctx.jobs.start('render').then(() => said.push('started'), error => said.push(error.message))
    } })
    ctx.tools.register({ name: 'said', description: 'What it said', inputSchema: {}, execute: () => said.splice(0).join('\\n') })
  } }`)
  const extensions = new SupervisedExtensionHost(new ExtensionKernel(), { env: { HARNESSDESK_PLUGINS: join(root, 'plugins') }, proposedApiAllowed: () => true })
  const host = new Host({ logger: silent, state: new StateStore(join(root, 'state', 'state.json')), builtinAgents: tempDir('hd-screen-builtins-'), catalogRefreshMs: 0, extensions })
  const closed: string[] = []
  host.addBroadcaster(notification => { if (notification.method === 'command/questionClosed') closed.push(notification.params.ask) })
  t.after(async () => { await host.dispose(); await extensions.dispose() })
  await extensions.loadInstalledPlugins()
  await host.start()
  await host.call('workspace/open', { path: one })
  const owner = String(extensions.plugins().find(plugin => plugin.identity.id === 'studio')!.instanceId)
  const ask = async (argument = '') => (await host.call('command/run', { name: 'publish', argument, owner, screen: true })).ask!.ask
  const said = async (): Promise<string[]> => {
    const result = await extensions.invokeTool(extensions.list('tool').find(tool => tool.name === 'said')!.id, {}, {})
    return result.ok && result.content[0]?.type === 'text' ? result.content[0].text.split('\n') : []
  }
  const until = async (check: () => Promise<boolean> | boolean) => {
    for (const end = Date.now() + 10_000; !await check();) {
      if (Date.now() > end) throw new Error('timed out waiting')
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  }

  // Switched before the answer: the question goes, and nothing runs in either.
  const early = await ask()
  await host.call('workspace/open', { path: two })
  assert.deepEqual(closed, [early])
  await assert.rejects(host.call('command/answer', { ask: early, yes: true }), { wireCode: 'askGone' })
  assert.equal(existsSync(join(one, 'publish.started')) || existsSync(join(two, 'publish.started')), false)

  // Opening the folder that is open already is no change.
  await host.call('workspace/open', { path: one })
  const asked = await ask()
  await host.call('workspace/open', { path: one })
  const running = host.call('command/answer', { ask: asked, yes: true })
  await until(() => existsSync(join(one, 'publish.started')))
  // Switched while it runs: what it does next is still done where it was approved.
  await host.call('workspace/open', { path: two })
  await writeFile(join(one, 'publish.go'), '')
  await running
  assert.deepEqual(await said(), ['one one one', 'one one one', JOB_PROJECT_MOVED], 'and it starts no job, which would run in the other')
  assert.equal(existsSync(join(two, 'published.txt')), false)
  assert.equal(existsSync(join(one, 'published.txt')), true)

  // A job it starts keeps the folder as well.
  await host.call('workspace/open', { path: one })
  await host.call('command/answer', { ask: await ask('render'), yes: true })
  const [job] = await said()
  const log = async () => (await host.call('jobs/read', { jobId: job! })).log
  await until(async () => (await log()).includes('one one'))
  await host.call('workspace/open', { path: two })
  await writeFile(join(one, 'render.go'), '')
  await until(async () => (await log()).includes('then one'))

  // Opened through a link, it is the folder the link led to then: leading it elsewhere takes neither the command nor a job along.
  if (process.platform === 'win32') return
  const link = join(root, 'current')
  const lead = async (folder: string) => { await symlink(folder, `${link}.next`); await rename(`${link}.next`, link) }
  for (const name of ['publish.started', 'publish.go', 'published.txt']) await rm(join(one, name))
  await lead(one)
  await host.call('workspace/open', { path: link })
  const through = await ask()
  const linked = host.call('command/answer', { ask: through, yes: true })
  await until(() => existsSync(join(one, 'publish.started')))
  await lead(two)
  await writeFile(join(one, 'publish.go'), '')
  await linked
  assert.deepEqual(await said(), ['one one one', 'one one one', 'started'])
  assert.deepEqual([existsSync(join(one, 'published.txt')), existsSync(join(two, 'published.txt'))], [true, false])
  const last = async () => (await host.call('jobs/list', {})).reduce((latest, one) => one.createdAt > latest.createdAt ? one : latest)
  await until(async () => (await last()).endedAt !== undefined)
  const ended = await last()
  assert.deepEqual([ended.state, ended.project], ['succeeded', one])
  assert.equal((await host.call('jobs/read', { jobId: ended.id })).log, 'one one\nthen one\n')
})
