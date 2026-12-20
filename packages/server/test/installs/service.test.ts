import assert from 'node:assert/strict'
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { AcpRuntime, type AcpAgentConfig } from '@harnessdesk/adapter-acp'
import { readLibrary } from '@harnessdesk/agent-inventory'

import { localUsageFor } from '../../src/bootstrap.js'
import { Host, Logger, StateStore } from '../../src/index.js'
import { AcpRegistry } from '../../src/acp-registry.js'
import { AgentDirectory, AgentRegistryStore } from '../../src/agent-registry.js'
import { knowledgeOverlay } from '../../src/installs/overlay.js'
import { InstallService as BaseInstallService, matchesCommand, type InstallServiceOptions } from '../../src/installs/service.js'

class InstallService extends BaseInstallService {
  readonly owners = new Map<string, object>()
  constructor(options: InstallServiceOptions & { store: AgentRegistryStore }) {
    super(options)
    for (const config of options.store.configs()) {
      const owner = {}
      this.owners.set(config.id, owner)
      this.register(config.id, owner)
    }
  }
  override describe(config: Parameters<BaseInstallService['describe']>[0], judged?: Parameters<BaseInstallService['describe']>[1]) {
    return super.describe(config, judged, this.owners.get(config.id)!)
  }
  override launchFor(config: Parameters<BaseInstallService['launchFor']>[0], occasion: Parameters<BaseInstallService['launchFor']>[1] = 'start') {
    return super.launchFor(config, occasion, this.owners.get(config.id)!)
  }
  override executableFor(config: Parameters<BaseInstallService['executableFor']>[0], spec: Parameters<BaseInstallService['executableFor']>[1]) {
    return super.executableFor(config, spec, this.owners.get(config.id)!)
  }
}

/**
 * Which copy answers, decided from the machine. What these hold to: the
 * person's newest usable copy runs over the row's own command; the row's
 * command is the fallback when nothing installed qualifies; a pin is
 * honoured and persisted; an agent's own checks block the start in its own
 * words; and a bridge is pointed at the chosen CLI.
 */

const HOME = '/Users/x'
const STATE = '/Users/x/.harnessdesk'

const tempStore = async (t: { after(fn: () => void): void }, entries: Record<string, unknown>[]) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-installs-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))
  for (const entry of entries) store.add(entry as Record<string, unknown> & { id: string })
  return store
}

/** A machine: which paths exist and what each prints for its version. */
const machine = (files: Record<string, string | null>, links: Record<string, string> = {}) => ({
  env: { PATH: '/opt/homebrew/bin:/Users/x/.local/bin:/usr/bin' },
  home: HOME,
  platform: 'darwin' as const,
  exists: (path: string) => path in files,
  realpath: (path: string) => links[path] ?? path,
  probe: async (path: string) => files[links[path] ?? path] ?? files[path] ?? null,
})

test('a row that extends the knowledge\'s arguments keeps its extension', async (t) => {
  /* The chosen copy used to run on `known.acp.args` alone, so any flag the
     person added to their own row was dropped on the floor. Some agents
     cannot work without one: an OpenClaw with several agents configured
     refuses every prompt whose session key names no owner, and `--session
     agent:<id>:<label>` is the only way to name one (measured against
     openclaw 2026.8.2 — the row carried the flag and the process never saw
     it). A row that disagrees about the base is still corrected, which is
     what keeps a stale `gemini --experimental-acp` from outliving its CLI. */
  const store = await tempStore(t, [
    { id: 'openclaw', name: 'OpenClaw', command: 'openclaw', args: ['acp', '--session', 'agent:main:harnessdesk'] },
    { id: 'gemini', name: 'Gemini CLI', command: 'gemini', args: ['--experimental-acp'] },
  ])
  const service = new InstallService({
    stateDir: STATE,
    store,
    locate: machine({
      '/opt/homebrew/bin/openclaw': 'OpenClaw 2026.8.2 (0965053)',
      '/opt/homebrew/bin/gemini': '0.59.0',
    }),
    // OpenClaw's own preflight and daemon probe are not what this test is
    // about, and shelling out to them would read this machine.
    check: async () => ({ ok: true, output: '' }),
  })
  const [openclaw, gemini] = store.configs()
  const extended = await service.launchFor(openclaw!)
  assert.ok(extended && 'args' in extended, 'OpenClaw was not blocked')
  assert.deepEqual(
    extended.args,
    ['acp', '--session', 'agent:main:harnessdesk'],
    'the flag only the person can know to pass survives',
  )
  const corrected = await service.launchFor(gemini!)
  assert.ok(corrected && 'args' in corrected, 'Gemini was not blocked')
  assert.deepEqual(corrected.args, ['--acp'], 'a row that disagrees about the base is still corrected')
})

/*
 * Opus review of #1028, round 3, P1: `known-agents.ts`'s `dsh` entry carried
 * `acp: { args: ['--profile', 'acp'] }`, so a row's own `--profile <custom>`
 * — same length as the known base, disagreeing only in the profile name —
 * was "corrected" back to `acp` on every start, the same way a stale
 * `gemini --experimental-acp` is. Real custom profiles exist, so that
 * correction was a silent rewrite of the launch command. `known.acp.args`
 * is now empty, so `extendedArgs` has no base to fall back to and a dsh
 * row's own args always survive.
 */
test('a dsh row’s own profile flag is never replaced by the known default (#1028)', async (t) => {
  const store = await tempStore(t, [{ id: 'dsh', name: 'DeepSeek', command: 'dsh', args: ['--profile', 'custom'] }])
  const service = new InstallService({
    stateDir: STATE,
    store,
    locate: machine({ '/opt/homebrew/bin/dsh': 'dsh 1.0.0' }),
  })
  const launched = await service.launchFor(store.configs()[0]!)
  assert.ok(launched && 'args' in launched, 'dsh was not blocked')
  assert.deepEqual(launched.args, ['--profile', 'custom'], 'a custom profile survives byte-identical')
})

test("the person's newest usable copy runs in place of the row's command", async (t) => {
  const store = await tempStore(t, [
    { id: 'opencode', name: 'OpenCode', command: `${STATE}/acp-agents/opencode/1.18.27/opencode`, args: ['acp'], registry: { id: 'opencode', version: '1.18.27' } },
  ])
  const service = new InstallService({
    stateDir: STATE,
    store,
    registryVersion: async () => '1.18.30',
    now: () => 1000,
    locate: machine(
      {
        '/opt/homebrew/bin/opencode': 'opencode 1.18.29',
        '/opt/homebrew/Cellar/opencode/1.18.29/bin/opencode': 'opencode 1.18.29',
        '/Users/x/.local/bin/opencode': '1.18.20',
        [`${STATE}/acp-agents/opencode/1.18.27/opencode`]: '1.18.27',
      },
      // A Homebrew bin entry is a link into the Cellar; that is how it is known.
      { '/opt/homebrew/bin/opencode': '/opt/homebrew/Cellar/opencode/1.18.29/bin/opencode' },
    ),
  })
  const config = store.configs()[0]!
  const launch = await service.launchFor(config)
  assert.deepEqual(launch, { command: '/opt/homebrew/bin/opencode', args: ['acp'], version: '1.18.29' })

  const info = await service.describe(config)
  assert.ok(info)
  assert.equal(info.chosen?.path, '/opt/homebrew/bin/opencode')
  assert.equal(info.chosen?.channelLabel, 'Homebrew')
  assert.deepEqual(
    info.copies.map((copy) => [copy.version, copy.standing, copy.managed]),
    [
      ['1.18.29', 'chosen', false],
      ['1.18.27', 'older', true],
      ['1.18.20', 'older', false],
    ],
  )
  assert.deepEqual(info.fallback, { command: `${STATE}/acp-agents/opencode/1.18.27/opencode`, version: '1.18.27', managed: true })
  assert.deepEqual(info.registryUpdate, { version: '1.18.30' })
  assert.equal(info.policy, 'newest')
  assert.equal(info.home?.path, '~/.local/share/opencode')
  assert.equal(info.signIn?.terminal, 'opencode auth login')
  assert.equal(service.last('opencode'), info)
})

/**
 * The sign-in a row's page offers is typed in a terminal, outside the row's
 * environment. For a row that moves the agent's home it signed in the default
 * home instead (#1776): the command now carries the row's home, and where
 * measured that the agent ignores it, the page says so rather than offering a
 * command that cannot sign this row in.
 */
test('a row that moves its home is offered a sign-in for that home, or told there is none', async (t) => {
  const store = await tempStore(t, [
    { id: 'opencode', name: 'OpenCode', command: '/opt/homebrew/bin/opencode', args: ['acp'], env: { XDG_DATA_HOME: '/work/rows/opencode two' } },
    { id: 'hermes', name: 'Hermes', command: '/opt/homebrew/bin/hermes', args: ['acp'], env: { HERMES_HOME: '/work/rows/hermes' } },
    { id: 'hermes-two', name: 'Hermes two', command: '/opt/homebrew/bin/hermes', args: ['acp'], env: { HERMES_HOME: "/work/it's here" } },
    { id: 'hermes-tilde', name: 'Hermes tilde', command: '/opt/homebrew/bin/hermes', args: ['acp'], env: { HERMES_HOME: '~/hermes' } },
    { id: 'copilot', name: 'Copilot', command: '/opt/homebrew/bin/copilot', args: ['--acp'] },
  ])
  const service = new InstallService({
    stateDir: STATE,
    store,
    now: () => 1000,
    locate: machine({
      '/opt/homebrew/bin/opencode': 'opencode 2.0.32',
      '/opt/homebrew/bin/hermes': 'hermes 1.0.0',
      '/opt/homebrew/bin/copilot': '1.0.0',
    }),
  })
  const [opencode, hermes, quoted, tilde, copilot] = store.configs()
  const moved = await service.describe(opencode!)
  assert.equal(moved?.signIn?.terminal, undefined, 'a command that signs in the default home is not offered')
  assert.match(moved?.signIn?.note ?? '', /background service/)
  assert.equal((await service.describe(hermes!))?.signIn?.terminal, 'HERMES_HOME=/work/rows/hermes hermes setup')
  assert.equal((await service.describe(quoted!))?.signIn?.terminal, "HERMES_HOME='/work/it'\\''s here' hermes setup")
  // The row holds a literal `~`, which a shell would expand: typed as it is held.
  assert.equal((await service.describe(tilde!))?.signIn?.terminal, "HERMES_HOME='~/hermes' hermes setup")
  assert.equal((await service.describe(copilot!))?.signIn?.terminal, 'copilot login', 'a row that keeps the default home is unchanged')
})

/**
 * The home's row names the variable that can move it, and says it was moved only when the row sets it (#2419): a
 * default home read "moved by …" and sent a person looking for a setting that does not exist.
 */
test('a home is said to be moved only when the row sets its variable', async (t) => {
  const store = await tempStore(t, [
    { id: 'hermes', name: 'Hermes', command: '/opt/homebrew/bin/hermes', args: ['acp'], env: { HERMES_HOME: '/work/rows/hermes' } },
    { id: 'hermes-default', name: 'Hermes default', command: '/opt/homebrew/bin/hermes', args: ['acp'] },
    { id: 'hermes-empty', name: 'Hermes empty', command: '/opt/homebrew/bin/hermes', args: ['acp'], env: { HERMES_HOME: '' } },
  ])
  const service = new InstallService({ stateDir: STATE, store, now: () => 1000, locate: machine({ '/opt/homebrew/bin/hermes': 'hermes 1.0.0' }) })
  const [moved, plain, empty] = store.configs()
  const movedHome = (await service.describe(moved!))?.home
  assert.equal(movedHome?.env, 'HERMES_HOME')
  assert.equal(movedHome?.movedTo, '/work/rows/hermes')
  const plainHome = (await service.describe(plain!))?.home
  assert.equal(plainHome?.env, 'HERMES_HOME', 'the variable that can move it is still named')
  assert.equal(plainHome?.movedTo, undefined)
  assert.equal((await service.describe(empty!))?.home?.movedTo, undefined, 'an empty value moves nothing')
})

test('a variable that names the home\'s parent is shown as the home inside it', async (t) => {
  const store = await tempStore(t, [
    { id: 'opencode', name: 'OpenCode', command: '/opt/homebrew/bin/opencode', args: ['acp'], env: { XDG_DATA_HOME: '/work/data' } },
  ])
  const service = new InstallService({ stateDir: STATE, store, now: () => 1000, locate: machine({ '/opt/homebrew/bin/opencode': 'opencode 2.0.32' }) })
  const home = (await service.describe(store.configs()[0]!))?.home
  assert.equal(home?.env, 'XDG_DATA_HOME')
  assert.equal(home?.movedTo, '/work/data/opencode')
})

test('a registered runtime describes sign-in at the current release home after it changes or is removed', async (t) => {
  const id = 'codebuddy-code'
  const store = await tempStore(t, [{ id, name: 'Fixture', command: 'npx', args: ['-y', 'fixture'],
    registry: { id, version: '1.0.0' }, env: { CODEBUDDY_CONFIG_DIR: '/work/old' } }])
  const config = store.configs()[0]!
  const service = new InstallService({ stateDir: STATE, store, locate: machine({ '/opt/homebrew/bin/cbc': '1.0.0' }) })
  assert.equal((await service.describe(config))?.signIn?.terminal, 'CODEBUDDY_CONFIG_DIR=/work/old codebuddy')
  store.patch(id, { registry: { id, version: '2.0.0' }, env: { CODEBUDDY_CONFIG_DIR: '/work/new home' } })
  await service.launchFor(config)
  assert.equal(service.last(id)?.signIn?.terminal, "CODEBUDDY_CONFIG_DIR='/work/new home' codebuddy")
  store.patch(id, { registry: { id, version: '3.0.0' }, env: undefined })
  assert.equal((await service.describe(config))?.signIn?.terminal, 'codebuddy')
})

for (const kind of ['ACP runtime', 'custom registration']) {
  test(`a deferred ${kind} keeps its registered sign-in home when an update adopts the managed release`, async (t) => {
    const id = 'codebuddy-code', cli = '/opt/homebrew/bin/cbc'
    const store = await tempStore(t, [{ id, name: 'Fixture', command: cli,
      registry: { id, version: '1.0.0', deferred: true }, env: { CODEBUDDY_CONFIG_DIR: '/work/custom' },
      launchBaseEnv: { CODEBUDDY_CONFIG_DIR: '/work/disk-only' } }])
    const registry = new AcpRegistry({ stateDir: STATE, which: async () => '/bin/npx',
      fetchJson: async () => ({ agents: [{ id, name: 'Fixture', version: '2.0.0', distribution: { npx: { package: 'fixture@2.0.0' } } }] }),
    })
    const directory = new AgentDirectory({ store, registry, build: () => { throw new Error('unexpected build') }, usageFor: () => null })
    const service = new BaseInstallService({ stateDir: STATE, store, locate: machine({ [cli]: '1.0.0' }) })
    const config = directory.configOf(id)!
    const runtime = kind === 'ACP runtime' ? new AcpRuntime(config) : { launchBaseEnv: undefined }
    service.register(id, runtime)
    const terminal = async (row: AcpAgentConfig) => (await service.describe(row, undefined, runtime))?.signIn?.terminal
    const customized = 'CODEBUDDY_CONFIG_DIR=/work/custom codebuddy'
    assert.equal(await terminal(config), customized)
    await directory.updateManaged(id)
    const updated = directory.configOf(id)!
    assert.equal(updated.env, undefined)
    assert.equal(await terminal(updated), customized, 'Settings reads the new row for this running registration')
    assert.equal(await terminal(config), customized, 'a launch refresh uses its original config')
    assert.equal(config.launchBaseEnv, undefined, 'only a runtime registration can supply its base environment')
    store.patch(id, { env: { CODEBUDDY_CONFIG_DIR: '/work/release' } })
    assert.equal(await terminal(config), 'CODEBUDDY_CONFIG_DIR=/work/release codebuddy')
    store.patch(id, { env: undefined })
    assert.equal(await terminal(config), customized)
    const replacement = kind === 'ACP runtime' ? new AcpRuntime(updated) : {}
    service.register(id, replacement)
    assert.equal((await service.describe(updated, undefined, replacement))?.signIn?.terminal, 'codebuddy')
    assert.equal((await service.describe({ ...updated, launchBaseEnv: { CODEBUDDY_CONFIG_DIR: '/work/late' } }, undefined, replacement))?.signIn?.terminal, 'codebuddy')
  })
}

test('the managed archive fallback identifies its scanned binary even when it takes arguments', async (t) => {
  const id = 'codebuddy-code'
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-install-fallback-'))
  t.after(() => rm(stateDir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(stateDir, 'agents.json'))
  const binary = join(stateDir, 'acp-agents', id, '1.0.0', 'folder with spaces', 'codebuddy')
  store.add({ id, name: 'Fixture', command: binary, args: ['--acp'], registry: { id, version: '1.0.0' } })
  const config = store.configs()[0]!
  const service = new InstallService({ stateDir, store, registryVersion: async () => '2.0.0', locate: machine({ [binary]: '1.0.0' }) })
  const info = await service.describe(config)
  assert.equal(info?.chosen?.path, binary)
  assert.deepEqual(info?.fallback, { command: binary, version: '1.0.0', managed: true })
  assert.deepEqual(info?.registryUpdate, { version: '2.0.0' })
  assert.deepEqual(await service.launchFor(config), { command: binary, args: ['--acp'], version: '1.0.0' })
})

test('a PATH link to the managed archive has the same fallback identity and working directory', async (t) => {
  const id = 'codebuddy-code'
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-install-link-'))
  t.after(() => rm(stateDir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(stateDir, 'agents.json'))
  const cwd = join(stateDir, 'acp-agents', id, '1.0.0')
  const command = join(cwd, 'codebuddy')
  const link = '/opt/homebrew/bin/cbc'
  store.add({ id, name: 'Fixture', command, args: ['--acp'], cwd, registry: { id, version: '1.0.0' } })
  const config = store.configs()[0]!
  const service = new InstallService({ stateDir, store, locate: machine({ [command]: '1.0.0', [link]: '1.0.0' }, { [link]: command }) })
  const info = await service.describe(config)
  assert.deepEqual(info?.copies.map(copy => copy.path), [link])
  assert.equal(info?.fallback?.command, link)
  assert.deepEqual(await service.launchFor(config), { command: link, args: ['--acp'], cwd, version: '1.0.0' })
})

test('a pin is persisted in the row and honoured over the newest copy', async (t) => {
  const store = await tempStore(t, [{ id: 'opencode', name: 'OpenCode', command: 'npx', args: ['-y', 'opencode-ai@1.18.27', 'acp'] }])
  const service = new InstallService({
    stateDir: STATE,
    store,
    locate: machine({ '/opt/homebrew/bin/opencode': '1.18.29', '/Users/x/.local/bin/opencode': '1.18.20' }),
  })
  service.pin('opencode', '/Users/x/.local/bin/opencode')
  assert.deepEqual(store.entry('opencode')?.['install'], { pin: '/Users/x/.local/bin/opencode' })
  const launch = await service.launchFor(store.configs()[0]!)
  assert.equal(launch && 'command' in launch ? launch.command : null, '/Users/x/.local/bin/opencode')
  const info = await service.describe(store.configs()[0]!)
  assert.equal(info?.policy, 'pinned')
  assert.equal(info?.copies.find((copy) => copy.path === '/Users/x/.local/bin/opencode')?.standing, 'pinned')
  // A runner row is a managed fallback: the desk wrote its version and may rewrite it.
  assert.deepEqual(info?.fallback, { command: 'npx -y opencode-ai@1.18.27 acp', version: '1.18.27', managed: true })

  service.pin('opencode', null)
  assert.equal(store.entry('opencode')?.['install'], undefined)
})

test('with nothing installed the row runs as written, and with nothing at all the start is blocked', async (t) => {
  const store = await tempStore(t, [
    { id: 'gemini', name: 'Gemini CLI', command: 'npx', args: ['-y', '@google/gemini-cli@0.58.0', '--acp'], registry: { id: 'gemini', version: '0.58.0' } },
    { id: 'cline', name: 'Cline', command: '/gone/cline', args: ['--acp'] },
  ])
  const service = new InstallService({ stateDir: STATE, store, locate: machine({}) })
  const [gemini, cline] = store.configs()
  assert.deepEqual(await service.launchFor(gemini!), {
    command: 'npx', args: ['-y', '@google/gemini-cli@0.58.0', '--acp'], version: '0.58.0',
  }, 'the registry runner fetches its own copy')
  const blocked = await service.launchFor(cline!)
  assert.ok(blocked && 'blocked' in blocked)
  assert.equal(blocked.blocked.reason, 'notInstalled')
  assert.match(blocked.blocked.remediation ?? '', /npm install -g cline/)
})

test('a copy below the floor is listed, not run, and the block names the update', async (t) => {
  const store = await tempStore(t, [{ id: 'pi-acp', name: 'pi', command: 'npx', args: ['-y', 'pi-acp@0.0.33'] }, { id: 'gemini', name: 'Gemini CLI', command: '/gone', args: [] }])
  const service = new InstallService({
    stateDir: STATE,
    store,
    locate: machine({ '/opt/homebrew/bin/gemini': '0.57.0' }, { '/opt/homebrew/bin/gemini': '/opt/homebrew/lib/node_modules/@google/gemini-cli/dist/index.js' }),
  })
  const gemini = store.configs().find((config) => config.id === 'gemini')!
  const blocked = await service.launchFor(gemini)
  assert.ok(blocked && 'blocked' in blocked)
  assert.equal(blocked.blocked.reason, 'versionTooOld')
  assert.match(blocked.blocked.message, /0\.57\.0/)
  assert.match(blocked.blocked.remediation ?? '', /npm install -g @google\/gemini-cli@latest/)
  const info = await service.describe(gemini)
  assert.equal(info?.copies[0]?.standing, 'too-old')
  assert.equal(info?.chosen, null)
})

test("an agent's own checks block the start in its own words", async (t) => {
  const store = await tempStore(t, [{ id: 'openclaw', name: 'OpenClaw', template: 'openclaw' }])
  const checks: string[] = []
  const service = new InstallService({
    stateDir: STATE,
    store,
    locate: machine({ '/opt/homebrew/bin/openclaw': 'OpenClaw 2026.8.2 (0965053)' }),
    check: async (spec) => {
      checks.push([spec.command, ...(spec.args ?? [])].join(' '))
      if (spec.args?.[0] === 'config') return { ok: false, output: 'OpenClaw config is invalid: ~/.openclaw/openclaw.json\n  × openclaw.json:533 — meta: Unrecognized key: "lastTouchedAt"\n' }
      return { ok: true, output: '' }
    },
  })
  const config = store.configs()[0]!
  const blocked = await service.launchFor(config)
  assert.ok(blocked && 'blocked' in blocked)
  assert.match(blocked.blocked.message, /Unrecognized key/)
  assert.match(blocked.blocked.remediation ?? '', /openclaw doctor --fix/)
  // The check ran the copy that was found, not a bare name.
  assert.equal(checks[0], '/opt/homebrew/bin/openclaw config validate')

  // With the config accepted, the Gateway check is next, and its failure is the reason.
  const down = new InstallService({
    stateDir: STATE,
    store,
    locate: machine({ '/opt/homebrew/bin/openclaw': 'OpenClaw 2026.8.2 (0965053)' }),
    check: async (spec) => ({ ok: spec.args?.[0] !== 'gateway', output: '' }),
  })
  const gateway = await down.launchFor(config)
  assert.ok(gateway && 'blocked' in gateway)
  assert.match(gateway.blocked.message, /Gateway is not running/)
  assert.match(gateway.blocked.remediation ?? '', /openclaw daemon start/)

  // Everything up: the bridge runs with its stdout kept clean.
  const up = new InstallService({
    stateDir: STATE,
    store,
    locate: machine({ '/opt/homebrew/bin/openclaw': 'OpenClaw 2026.8.2 (0965053)' }),
    check: async () => ({ ok: true, output: '' }),
  })
  const launch = await up.launchFor(config)
  assert.deepEqual(launch, {
    command: '/opt/homebrew/bin/openclaw',
    args: ['acp'],
    env: { OPENCLAW_HIDE_BANNER: '1', OPENCLAW_SUPPRESS_NOTES: '1' },
    version: '2026.8.2',
  })
})

test('a bridge is pointed at the chosen CLI, and a registry adapter row is told which variable', async (t) => {
  const store = await tempStore(t, [
    { id: 'claude-code', name: 'Claude', template: 'claude-code' },
    { id: 'pi-acp', name: 'pi', command: 'npx', args: ['-y', 'pi-acp@0.0.33'], registry: { id: 'pi-acp', version: '0.0.33' } },
  ])
  const service = new InstallService({
    stateDir: STATE,
    store,
    locate: machine({
      '/Users/x/.local/bin/claude': '2.1.240 (Claude Code)',
      '/opt/homebrew/bin/claude': '2.1.100 (Claude Code)',
      '/opt/homebrew/bin/pi': '0.85.1',
    }),
  })
  const claude: AcpAgentConfig = { id: 'claude-code', name: 'Claude', command: 'node', executable: { command: 'claude', env: 'CLAUDE_CODE_EXECUTABLE' } }
  assert.equal(await service.launchFor(claude), null, 'a bridge row is not replaced')
  const found = await service.executableFor(claude, claude.executable!)
  assert.deepEqual(found, { path: '/Users/x/.local/bin/claude', version: '2.1.240' })

  const pi = store.configs().find((config) => config.id === 'pi-acp')!
  assert.deepEqual(service.executableSpecFor(pi), { command: 'pi', env: 'PI_ACP_PI_COMMAND' })
  const piCli = await service.executableFor(pi, service.executableSpecFor(pi)!)
  assert.equal(piCli?.path, '/opt/homebrew/bin/pi')
})

test('with no CLI installed, the bridge, its sign-in and Settings all name the copy the bridge carries (#2700)', async (t) => {
  /* A desk with no Claude CLI listed Claude as available, ran it on the bridge's own copy, then sent Sign in to a bare
     `claude` that nothing on the computer answered. The copy the bridge carries is now what the service names: the
     adapter hands it to the bridge, runs the agent's sign-in, sign-out and status with it, and Settings shows it in use. */
  const store = await tempStore(t, [
    { id: 'claude-code', name: 'Claude', template: 'claude-code' },
    { id: 'pi-acp', name: 'pi', command: 'npx', args: ['-y', 'pi-acp@0.0.33'], registry: { id: 'pi-acp', version: '0.0.33' } },
  ])
  const BUNDLED = '/Applications/HarnessDesk.app/Contents/Resources/app.asar.unpacked/node_modules/agent-sdk-darwin-arm64/claude'
  const asked: string[] = []
  const options = (files: Record<string, string | null>) => ({
    stateDir: STATE,
    store,
    locate: machine(files),
    embeddedCopy: (bridge: string, embedded: { readonly package: string }) => {
      asked.push(`${bridge} ${embedded.package}`)
      return { path: BUNDLED, version: '2.1.334' }
    },
  })
  const claude = store.configs().find((config) => config.id === 'claude-code')!
  const bare = new InstallService(options({}))
  assert.deepEqual(await bare.executableFor(claude, claude.executable!), { path: BUNDLED, version: '2.1.334' })
  assert.deepEqual(asked, ['claude-acp @anthropic-ai/claude-agent-sdk'], 'found from the bridge, by the package that ships it')
  const described = await bare.describe(claude)
  assert.equal(described?.chosen, null)
  assert.deepEqual(described?.fallback, { command: BUNDLED, version: '2.1.334', managed: false, bundled: true })

  // An agent whose bridge carries nothing still runs as before: nothing named, the bridge's own default.
  const pi = store.configs().find((config) => config.id === 'pi-acp')!
  assert.equal(await bare.executableFor(pi, bare.executableSpecFor(pi)!), null)

  // An installed copy that qualifies still wins; the carried one stands by, and Settings leaves it out.
  const installed = new InstallService(options({ '/Users/x/.local/bin/claude': '2.1.240 (Claude Code)' }))
  assert.deepEqual(await installed.executableFor(claude, claude.executable!), { path: '/Users/x/.local/bin/claude', version: '2.1.240' })
  assert.equal((await installed.describe(claude))?.chosen?.path, '/Users/x/.local/bin/claude')
})

test('the Cursor add page, settings and bridge find vendor releases when PATH only offers an old copy', async (t) => {
  const store = await tempStore(t, [{ id: 'cursor', template: 'cursor' }])
  const home = await mkdtemp(join(tmpdir(), 'hd-cursor-installs-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const old = join(home, 'bin', 'cursor-agent')
  const releases = join(home, '.local', 'share', 'cursor-agent', 'versions')
  const current = join(releases, '2026.12.01-abc123', 'cursor-agent')
  const files = [[old, '2026.02.13-old'], [current, '2026.12.01-abc123']] as const
  for (const [path] of files) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, '')
  }
  const versions = new Map<string, string>(files)
  const service = new InstallService({ stateDir: home, store, locate: {
    env: { PATH: dirname(old) }, home, probe: async (path) => versions.get(path) ?? null,
  } })
  const row = store.configs()[0]!
  const executable = row.executable!
  assert.equal((await service.installedCopyOf(service.knowledgeFor(row)!))?.path, current)
  assert.equal((await service.describe(row))?.chosen?.path, current)
  assert.equal((await service.executableFor(row, executable))?.path, current)
  service.pin(row.id, old)
  assert.equal((await service.executableFor(row, executable))?.path, old)
})

test('starting a newly registered managed bridge probes its driven CLI once', async (t) => {
  const id = 'pi-acp'
  const store = await tempStore(t, [{ id, name: 'Fixture', command: 'npx', args: ['-y', 'pi-acp@0.0.35'], registry: { id, version: '0.0.35' } }])
  const config = store.configs()[0]!
  const cli = '/opt/homebrew/bin/pi'
  const locate = machine({ [cli]: '1.0.0' })
  const probes: string[] = []
  const service = new InstallService({ stateDir: STATE, store, locate: {
    ...locate, probe: path => { probes.push(path); return locate.probe(path) },
  } })
  await service.launchFor(config)
  await service.executableFor(config, service.executableSpecFor(config)!)
  assert.deepEqual(probes, [cli])
  assert.equal(service.last(id)?.chosen?.path, cli)
  assert.equal(service.last(id)?.fallback?.command, 'npx -y pi-acp@0.0.35')
})

test('a changed bridge pin invalidates its cached CLI selection when only the wrapper is rechecked', async (t) => {
  const id = 'pi-acp'
  const store = await tempStore(t, [{ id, name: 'Fixture', command: 'npx', args: ['-y', 'pi-acp@1.0.0'], registry: { id, version: '1.0.0' } }])
  const config = store.configs()[0]!
  const latest = '/opt/homebrew/bin/pi', pinned = '/usr/bin/pi'
  const service = new InstallService({ stateDir: STATE, store, locate: machine({ [latest]: '2.0.0', [pinned]: '1.0.0' }) })
  assert.equal((await service.describe(config))?.chosen?.path, latest)
  service.pin(id, pinned)
  store.patch(id, { args: ['-y', 'pi-acp@2.0.0'], registry: { id, version: '2.0.0' } })
  await service.launchFor(config, 'recheck')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(service.last(id)?.chosen?.path, pinned)
  assert.equal(service.last(id)?.chosen?.standing, 'pinned')
})

test('an existing Pi or generic registry runner advertises and picks up a managed update', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'registry-update-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))
  const pin = '/opt/homebrew/bin/pi'
  store.add({ id: 'pi-acp', name: 'Pi', command: 'npx', args: ['-y', 'pi-acp@0.0.33'],
    install: { pin }, registry: { id: 'pi-acp', version: '0.0.33' } })
  store.add({ id: 'minion-code', name: 'Minion', command: 'uvx', args: ['minion-code@0.1.44', 'acp'],
    registry: { id: 'minion-code', version: '0.1.44' } })
  const registry = new AcpRegistry({
    stateDir: dir, which: async name => `/bin/${name}`,
    fetchJson: async () => ({ agents: [
      { id: 'pi-acp', name: 'Pi', version: '0.0.35', distribution: { npx: { package: 'pi-acp@0.0.35' } } },
      { id: 'minion-code', name: 'Minion', version: '0.1.45', distribution: { uvx: { package: 'minion-code@0.1.45', args: ['acp'] } } },
    ] }),
  })
  const service = new InstallService({ stateDir: dir, store, registryVersion: id => registry.currentVersion(id), locate: machine({ [pin]: '1.7.0' }) })
  const directory = new AgentDirectory({ store, registry, build: () => { throw new Error('unexpected build') }, usageFor: () => null })
  const [pi, minion] = store.configs()
  assert.ok(pi && minion)
  assert.deepEqual((await service.describe(pi))?.registryUpdate, { version: '0.0.35' })
  const original = await service.describe(minion)
  assert.deepEqual(original?.registryUpdate, { version: '0.1.45' })
  assert.equal(original?.fallback?.version, '0.1.44')
  assert.equal(original?.fallback?.managed, true)
  await directory.updateManaged(pi.id)
  await directory.updateManaged(minion.id)
  // Recheck the original runtime configs, just as the host does before restarting an idle peer.
  const nextPi = await service.launchFor(pi, 'recheck')
  const nextMinion = await service.launchFor(minion, 'recheck')
  assert.deepEqual(nextPi, { command: 'npx', args: ['-y', 'pi-acp@0.0.35'], version: '0.0.35' })
  assert.deepEqual(nextMinion, { command: 'uvx', args: ['--with', 'agent-client-protocol==0.12.1', 'minion-code@0.1.45', 'acp'], version: '0.1.45' })
  assert.equal(service.last(pi.id)?.fallback?.version, '0.0.35')
  assert.equal(service.last(pi.id)?.fallback?.command, 'npx -y pi-acp@0.0.35')
  assert.equal(service.last(pi.id)?.registryUpdate, null)
  assert.equal(service.last(minion.id)?.fallback?.version, '0.1.45')
  assert.deepEqual(store.entry(pi.id)?.['install'], { pin })
  const spec = service.executableSpecFor(pi)!
  assert.equal(spec.env, 'PI_ACP_PI_COMMAND')
  assert.equal((await service.executableFor(pi, spec))?.path, pin)
})

test('knowledge is found by row field, registry provenance, template key, or the command itself', async (t) => {
  const store = await tempStore(t, [
    { id: 'my-grok', name: 'G', command: 'grok', args: ['agent', 'stdio'], agent: 'grok-build' },
    { id: 'kimi', name: 'K', command: '/x/kimi', args: ['acp'], registry: { id: 'kimi', version: '1.50.0' } },
    { id: 'hermes', name: 'H', template: 'hermes' },
    { id: 'custom', name: 'C', command: '/usr/local/bin/codebuddy', args: ['--acp'] },
    { id: 'devin-row', name: 'Devin', command: 'devin', args: ['acp'], agent: 'devin' },
    // A row with none of the provenance fields still resolves by its own id
    // matching a known agent's — the fallback #1028's review found unused
    // for `dsh`, since `known-agents.ts` had no entry for it at all.
    { id: 'dsh', name: 'D', command: 'node', args: ['x.js'] },
  ])
  const service = new InstallService({ stateDir: STATE, store, locate: machine({}) })
  const ids = store.configs().map((config) => [config.id, service.knowledgeFor(config)?.id ?? null])
  assert.deepEqual(ids, [
    ['my-grok', 'grok-build'],
    ['kimi', 'kimi'],
    ['hermes', 'hermes'],
    ['custom', 'codebuddy-code'],
    ['devin-row', 'devin'],
    ['dsh', 'dsh'],
  ])
})

test('a template row naming an absent CLI is blocked before any spawn', async (t) => {
  const store = await tempStore(t, [{ id: 'gemini', name: 'Gemini CLI', template: 'gemini' }])
  const service = new InstallService({ stateDir: STATE, store, locate: machine({}) })
  const blocked = await service.launchFor(store.configs()[0]!)
  assert.ok(blocked && 'blocked' in blocked)
  assert.equal(blocked.blocked.reason, 'notInstalled')
  assert.match(blocked.blocked.remediation ?? '', /npm install -g @google\/gemini-cli/)
})

test('devin has install knowledge and describes correctly (#355)', async (t) => {
  const store = await tempStore(t, [{ id: 'devin', name: 'Devin', command: 'devin', args: ['acp'] }])
  const service = new InstallService({
    stateDir: STATE,
    store,
    locate: machine({
      '/Users/x/.local/bin/devin': 'devin 0.1.0',
    }),
  })
  const config = store.configs()[0]!
  const launch = await service.launchFor(config)
  assert.deepEqual(launch, { command: '/Users/x/.local/bin/devin', args: ['acp'], version: '0.1.0' })
  const info = await service.describe(config)
  assert.ok(info)
  assert.equal(info.chosen?.path, '/Users/x/.local/bin/devin')
  assert.equal(info.home?.path, '~/.devin')
  assert.equal(info.signIn?.terminal, 'devin auth login')
})

test('one scan answers one decision, and the agent’s own checks run only on a start', async (t) => {
  const store = await tempStore(t, [{ id: 'openclaw', name: 'OpenClaw', template: 'openclaw' }])
  const probed: string[] = []
  const checked: string[] = []
  const service = new InstallService({
    stateDir: STATE,
    store,
    locate: {
      ...machine({ '/opt/homebrew/bin/openclaw': 'OpenClaw 2026.8.2' }),
      probe: async (path: string) => {
        probed.push(path)
        return 'OpenClaw 2026.8.2'
      },
    },
    check: async (spec) => {
      checked.push([spec.command, ...(spec.args ?? [])].join(' '))
      return { ok: true, output: '' }
    },
  })
  const config = store.configs()[0]!

  // A start describes the decision it just made rather than making it twice.
  // Each scan spawns one `--version` per copy on the machine; describing by
  // re-scanning doubled the cost of every agent start, and the second scan
  // raced the start it was describing.
  await service.launchFor(config, 'start')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(probed.length, 1, `one scan per start, not ${probed.length}`)
  assert.equal(checked.length, 2, 'the config check and the daemon check, once each')

  // A re-check asks only whether a different copy should answer now. The
  // agent is already up, so its config is not re-litigated on a timer — this
  // runs every thirty minutes and on every focus return.
  probed.length = 0
  checked.length = 0
  await service.launchFor(config, 'recheck')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(probed.length, 1)
  assert.deepEqual(checked, [], 'no shelling out on a re-check')
})

test("a bridge's own interpreter is not a copy of the agent it drives", async (t) => {
  const store = await tempStore(t, [
    { id: 'claude-code', name: 'Claude', command: '/Applications/HarnessDesk.app/Contents/MacOS/HarnessDesk', args: ['/bridge/main.js'] },
  ])
  const service = new InstallService({
    stateDir: STATE,
    store,
    locate: machine({
      '/Users/x/.local/bin/claude': '2.1.258 (Claude Code)',
      // The row's own command is the app binary the bridge runs under. It is
      // absolute and it exists, and it was being probed for a version and
      // listed as a copy of Claude.
      '/Applications/HarnessDesk.app/Contents/MacOS/HarnessDesk': 'HarnessDesk 0.1.0',
    }),
  })
  const info = await service.describe(store.configs()[0]!)
  assert.deepEqual(
    info?.copies.map((copy) => copy.path),
    ['/Users/x/.local/bin/claude'],
  )
})

test('a row pointing straight at a copy below the floor is refused, not run', async (t) => {
  // The bypass this pins: `chosen` is null because the only copy is too old,
  // but the row's own command *is* that copy, so the fallback looked runnable
  // and the start went ahead on the very binary the floor exists to refuse.
  const store = await tempStore(t, [
    { id: 'gemini', name: 'Gemini CLI', command: '/usr/local/bin/gemini', args: ['--acp'] },
  ])
  const service = new InstallService({
    stateDir: STATE,
    store,
    locate: machine({ '/usr/local/bin/gemini': '0.57.0' }),
  })
  const decision = await service.launchFor(store.configs()[0]!)
  assert.ok(decision && 'blocked' in decision, 'a copy below the floor must not start')
  assert.equal(decision.blocked.reason, 'versionTooOld')
  assert.match(decision.blocked.message, /0\.57\.0/)
  // The reason the table wrote is a sentence; it is not given a second period.
  assert.doesNotMatch(decision.blocked.message, /\.\.$/)
  // A copy someone put there by hand has no update verb of its own, so the
  // refusal offers the vendor's install line rather than no way forward.
  assert.match(decision.blocked.remediation ?? '', /npm install -g @google\/gemini-cli/)
})

test('a package runner still answers when the installed copy is too old', async (t) => {
  // The other side of the same rule: a runner fetches its own pinned version,
  // which is not the copy that was judged, so it remains a real fallback.
  const store = await tempStore(t, [
    { id: 'gemini', name: 'Gemini CLI', command: 'npx', args: ['-y', '@google/gemini-cli@0.58.0', '--acp'] },
  ])
  const service = new InstallService({
    stateDir: STATE,
    store,
    locate: machine({ '/opt/homebrew/bin/gemini': '0.57.0' }),
  })
  assert.equal(await service.launchFor(store.configs()[0]!), null)
  const info = await service.describe(store.configs()[0]!)
  assert.equal(info?.chosen, null)
  assert.equal(info?.copies[0]?.standing, 'too-old')
  assert.equal(info?.fallback?.version, '0.58.0')
})

test('matchesCommand recognizes commands with Windows extensions case-insensitively (#464)', () => {
  assert.equal(matchesCommand('claude.cmd', ['claude']), true)
  assert.equal(matchesCommand('claude.exe', ['claude']), true)
  assert.equal(matchesCommand('CLAUDE.BAT', ['claude']), true)
  assert.equal(matchesCommand('C:\\bin\\claude.cmd', ['claude']), true)
  assert.equal(matchesCommand('claude', ['claude']), true)
  assert.equal(matchesCommand('gemini.exe', ['gemini']), true)
  assert.equal(matchesCommand('HarnessDesk.exe', ['claude']), false)
  assert.equal(matchesCommand('other.cmd', ['claude']), false)
})

test('storedCopy recognizes Windows executable paths with extensions (#464)', async (t) => {
  const store = await tempStore(t, [
    {
      id: 'claude',
      name: 'Claude Code',
      command: 'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd',
      args: ['--acp'],
    },
  ])
  const service = new InstallService({
    stateDir: STATE,
    store,
    locate: {
      ...machine({
        'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd': '2.1.258 (Claude Code)',
      }),
      platform: 'win32',
    },
  })
  const info = await service.describe(store.configs()[0]!)
  assert.deepEqual(
    info?.copies.map((copy) => copy.path),
    ['C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd'],
  )
})

test('executableFor recognizes Windows executable paths with extensions (#464)', async (t) => {
  const store = await tempStore(t, [
    {
      id: 'claude',
      name: 'Claude Code',
      command: 'claude',
      args: ['--acp'],
    },
  ])
  const service = new InstallService({
    stateDir: STATE,
    store,
    locate: {
      ...machine({
        'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd': '2.1.258 (Claude Code)',
      }),
      platform: 'win32',
    },
  })
  const resolved = await service.executableFor(store.configs()[0]!, {
    command: 'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd',
    env: 'CLAUDE_PATH',
  })
  assert.equal(resolved?.path, 'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd')
  assert.equal(resolved?.version, '2.1.258')
})

const UNIFIED_VERSION = 'grok 2.0.6 (945b2101f8a1, public 1.0.97) [unified]'

test('Cursor and Grok rows prefer the unified CLI under either name and respect configured or pinned copies', async t => {
  const store = await tempStore(t, [
    { id: 'cursor', name: 'Cursor', command: 'node', args: ['bridge'], executable: { command: 'cursor-agent', env: 'CURSOR_ACP_COMMAND' } },
    { id: 'grok-build', name: 'Grok Build', command: 'grok' },
    { id: 'custom', name: 'Custom', agent: 'grok-build', command: '/work/custom-cli' },
  ])
  const cursor = '/usr/bin/cursor-agent', grok = '/opt/homebrew/bin/grok'
  const files = { [cursor]: '2026.12.01-abc123', [grok]: UNIFIED_VERSION, '/work/custom-cli': UNIFIED_VERSION }
  const service = new InstallService({ stateDir: STATE, store, locate: machine(files) })
  const [cursorRow, grokRow, custom] = store.configs()
  const unified = await service.launchFor(cursorRow!)
  assert.ok(unified && 'command' in unified && unified.unified)
  assert.equal(unified.command, grok)
  service.pin(cursorRow!.id, cursor)
  const legacy = await service.launchFor(cursorRow!)
  assert.ok(legacy && 'command' in legacy)
  assert.equal(legacy.command, 'node')
  assert.deepEqual(legacy.args, ['bridge'])
  assert.deepEqual(legacy.executable, { path: cursor, version: '2026.12.01-abc123' })
  assert.equal(legacy.unified, undefined)
  const native = await service.launchFor(grokRow!)
  assert.ok(native && 'command' in native && native.unified)
  assert.equal(native.command, grok)
  const configured = await service.launchFor(custom!)
  assert.ok(configured && 'command' in configured && configured.unified)
  assert.equal(configured.command, '/work/custom-cli')
  files[cursor] = UNIFIED_VERSION
  files[grok] = 'grok 1.0.46'
  const upgraded = await service.launchFor(grokRow!, 'recheck')
  assert.ok(upgraded && 'command' in upgraded && upgraded.unified)
  assert.equal(upgraded.command, cursor)
  service.pin(grokRow!.id, grok)
  const oldGrok = await service.launchFor(grokRow!, 'recheck')
  assert.ok(oldGrok && 'command' in oldGrok)
  assert.equal(oldGrok.command, grok)
  assert.equal(oldGrok.unified, undefined)
})

test('a configured path to the legacy Cursor CLI launches the bundled bridge', async t => {
  const path = '/work/calendar-cli'
  const store = await tempStore(t, [{ id: 'cursor', name: 'Cursor', command: path }])
  const service = new InstallService({ stateDir: STATE, store, locate: machine({ [path]: '2026.12.01-abc123' }) })
  const decision = await service.launchFor(store.configs()[0]!)
  assert.ok(decision && 'command' in decision)
  assert.equal(decision.command, process.execPath)
  assert.match(decision.args[0] ?? '', /cursor-acp.*main\.js$/)
  assert.equal(decision.executable?.path, path)
})

test('a saved Cursor seat drives the unified CLI, selects only advertised ACP auth and offers headless fallbacks', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-unified-'))
  const binary = join(dir, 'grok')
  await copyFile(new URL('../../../test/fixtures/unified-grok.mjs', import.meta.url), binary)
  await chmod(binary, 0o755)
  await writeFile(binary + '.version', UNIFIED_VERSION)
  // A colliding program must never even receive a version probe.
  await copyFile(binary, join(dir, 'agent'))
  await writeFile(join(dir, 'agent.version'), '9999.0.0')
  const store = await tempStore(t, [
    { id: 'cursor', name: 'Cursor', command: 'node', args: ['bridge'], executable: { command: 'cursor-agent', env: 'CURSOR_ACP_COMMAND' },
      env: { GROK_HOME: dir }, account: { login: { command: 'cursor-agent', args: ['login'] } } },
  ])
  const service = new InstallService({ stateDir: dir, store, locate: { env: { PATH: dir }, home: dir } })
  const config = store.configs()[0]!
  const profile = knowledgeOverlay(config, service.knowledgeFor(config))
  const runtime = new AcpRuntime({ ...config, ...profile, resolveLaunch: occasion => service.launchFor(config, occasion),
    resolveExecutable: () => { throw new Error('a direct launch does not resolve a bridge CLI') },
    resolveSecret: name => name === 'XAI_API_KEY' ? 'fixture' : undefined,
  })
  let host: Host | undefined
  t.after(async () => {
    if (host) await host.dispose()
    else await runtime.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  const calls = async (): Promise<{ binary?: string; args?: string[]; method?: string; methodId?: string; keyPresent?: boolean; bridgeEnv?: string | null }[]> =>
    (await readFile(join(dir, 'calls'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  runtime.restoreObservations({
    launchedVersion: '2026.12.01-abc123',
    account: { accounts: [{ kind: 'cli', label: 'Previously signed in' }], signInMethods: [] },
  })
  await runtime.discoverProgram()
  assert.equal(runtime.launchedVersion, '2.0.6 [unified]')
  assert.equal(runtime.info.name, 'Grok Build')
  assert.deepEqual((await runtime.getAccount()).accounts.filter(account => account.kind === 'cli').map(account => account.label), ['dev@example.com'])
  assert.ok(!(await calls()).some(call => call.args?.join(' ') === 'agent stdio'), 'idle discovery never started ACP')
  assert.ok(!(await calls()).some(call => call.args?.[0] === 'status'), 'whoami identified the account without a fallback')
  for (const status of ['out', 'unknown', 'fallback']) {
    const renamed = new AcpRuntime({ ...config, ...profile, name: 'Work account', env: { ...config.env, FAKE_ACCOUNT: status,
      XAI_API_KEY: '', CURSOR_API_KEY: '', GROK_BUILD_API_KEY: '' },
      resolveLaunch: occasion => service.launchFor(config, occasion) })
    await renamed.discoverProgram()
    assert.equal(renamed.info.name, 'Work account')
    assert.equal(renamed.info.presentation.brand, 'cursor')
    const read = await renamed.getAccount()
    assert.deepEqual(read.accounts, status === 'fallback'
      ? [{ kind: 'cli', label: 'fallback@example.com', email: 'fallback@example.com' }] : [])
    assert.equal(Boolean(read.unchecked), status === 'unknown')
    await renamed.dispose()
  }
  // From idle, a stale Sign in button must use the headless method of the resolved CLI.
  const { loginId, ...flow } = await runtime.login('cli-browser')
  assert.deepEqual(flow, { type: 'deviceCode', url: 'https://example.com/device', code: 'ABCD-EFGH' })
  await runtime.cancelLogin(loginId)
  await runtime.start()
  assert.equal(runtime.info.id, 'cursor')
  assert.equal(runtime.info.name, 'Grok Build')
  assert.equal(runtime.info.presentation.brand, 'cursor')
  assert.equal(runtime.info.drives, null)
  assert.deepEqual(runtime.inventoryProfile, { brand: 'grok', home: dir })
  const account = await runtime.getAccount()
  assert.equal(account.accounts[0]?.email, 'dev@example.com')
  assert.equal(account.accounts[0]?.planType, undefined)
  assert.deepEqual(account.signInMethods.map(method => method.id), [
    'acp:grok.com', 'cli-device', 'apiKey:XAI_API_KEY', 'apiKey:CURSOR_API_KEY', 'apiKey:GROK_BUILD_API_KEY',
  ])
  await t.test('unified sign-in choices, read-only Library and IDE ledger use follow the same selected CLI', async () => {
    assert.deepEqual(new Set(account.signInMethods.map(method => method.flow)), new Set(['browser', 'deviceCode', 'apiKey']))
    const usage = localUsageFor(config, service.knowledgeFor(config), undefined, () => runtime.launchedVersion)
    assert.equal(usage?.meter?.appliesToAccount?.(), false)
    assert.equal(await usage?.remote?.resolveFile(), null)
    await writeFile(join(dir, 'config.toml'), '[mcp_servers.sample]\ncommand = "sample"\n')
    const skills = join(dir, 'skills', 'sample-skill')
    await mkdir(skills, { recursive: true })
    await writeFile(join(skills, 'SKILL.md'), '---\nname: sample-skill\n---\nSample instructions.')
    const library = await readLibrary([{ id: runtime.info.id, brand: 'cursor', inventoryProfile: runtime.inventoryProfile }], { home: dir })
    for (const name of ['sample', 'sample-skill']) {
      assert.equal(library.entries.find(entry => entry.name === name)?.copies[0]?.readOnly, true, name)
    }
  })
  assert.ok((await calls()).some(call => call.keyPresent && call.bridgeEnv === null))
  assert.ok(!(await calls()).some(call => call.method === 'authenticate'))
  await assert.rejects(runtime.login('acp:unadvertised'), /not advertised/)
  const completion = new Promise<void>(resolve => {
    const unsub = runtime.subscribe(e => {
      if (e.type === 'account/loginCompleted') { unsub(); resolve() }
    })
  })
  host = new Host({ logger: new Logger('test', { console: false }), state: new StateStore(join(dir, 'state.json')), version: '1.0.0' })
  host.register(runtime)
  assert.equal(await runtime.stopForIdle(), true)
  const idle = await runtime.getAccount()
  assert.equal(idle.signInMethods[0]?.id, 'acp:grok.com')
  assert.equal(runtime.health().state, 'idle')
  await host.call('runtime/login', { runtime: runtime.info.id, method: 'acp:grok.com' })
  assert.equal(await runtime.stopForIdle(), false, 'the peer must stay alive during its sign-in')
  await writeFile(join(dir, 'signed-in'), '')
  await completion
  assert.equal(runtime.health().state, 'ready')
  const recorded = await calls()
  assert.ok(recorded.filter(call => call.args).every(call => call.binary === 'grok'))
  assert.equal(recorded.filter(call => call.methodId === 'grok.com').length, 1)
  assert.ok(recorded.filter(call => call.args).every(call => [
    '--version', 'version', 'agent stdio', 'whoami --format json', 'status --format json', 'login --device-auth',
  ].includes(call.args!.join(' '))))
})

test('a configured and a pinned symlink retain their selected release after real-path deduplication', async t => {
  const preferred = '/work/pinned/grok'
  const old = '/usr/bin/grok', current = '/opt/homebrew/bin/grok'
  const store = await tempStore(t, [{ id: 'grok-build', name: 'Grok Build', command: preferred }])
  const config = store.configs()[0]!
  const service = new InstallService({ stateDir: STATE, store, locate: machine({
    [old]: '2.0.5 [unified]', [current]: '2.0.6 [unified]', [preferred]: '2.0.5 [unified]',
  }, { [preferred]: old }) })
  const configured = await service.launchFor(config)
  assert.ok(configured && 'command' in configured)
  assert.equal(configured.command, old)
  service.pin(config.id, preferred)
  const pinned = await service.launchFor({ ...config, command: 'grok' })
  assert.ok(pinned && 'command' in pinned)
  assert.equal(pinned.command, old)
})

test('neither unified runtime resolves a bare agent row from PATH', async t => {
  const store = await tempStore(t, ['grok-build', 'cursor'].map(id => ({ id, name: id, command: 'agent' })))
  const locate = machine({ '/usr/bin/agent': UNIFIED_VERSION })
  const service = new InstallService({ stateDir: STATE, store, locate: {
    ...locate, probe: async () => { throw new Error('The colliding agent binary was probed.') },
  } })
  for (const row of store.configs()) {
    const decision = await service.launchFor(row)
    assert.ok(decision && 'blocked' in decision)
    assert.equal(decision.blocked.reason, 'notInstalled')
  }
})
