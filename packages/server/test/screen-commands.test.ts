import assert from 'node:assert/strict'
import test from 'node:test'
import { PermissionGate } from '@harnessdesk/cordis-host'
import { NO_PERMISSIONS, PHONE_CARD_ASK_MS, SCREEN_ARGUMENT_CHARS, type CommandContribution, type ConsentMode, type ConsentRecordEntry, type PluginAction, type PluginPermissions, type ScopeQuery } from '@harnessdesk/protocol'
import { CommandConsent } from '../src/consent/commands.js'
import { dispatch, type HostContext } from '../src/methods/index.js'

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
    projectOf: async () => state.project,
    modeFor: async () => state.mode,
    record: async entry => { state.records.push(entry) },
    onClosed: ask => state.closed.push(ask),
    now: () => state.now,
  })
  const ctx = { commands } as unknown as HostContext
  return {
    state, command, commands,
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
