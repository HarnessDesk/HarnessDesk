import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, constants } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { AcpRegistry, parseRegistryDocument, registryPlatform, storedAgentPaths } from '../src/acp-registry.js'

/**
 * The public ACP registry, read and acted on. What these tests hold to: the
 * document is judged against *this* machine (a runner missing from PATH or a
 * platform with no build blocks an entry with the reason, never silently),
 * the cache means the list outlives the network, and a binary entry becomes
 * a real command on disk — verified against the registry's digest before a
 * single byte of it is trusted.
 */

const run = promisify(execFile)

const tempDir = () => mkdtemp(join(tmpdir(), 'hd-acp-registry-'))

/** A registry document with one entry per distribution channel. */
const DOCUMENT = {
  version: '1.0.0',
  agents: [
    {
      id: 'npx-agent',
      name: 'Npx Agent',
      version: '2.0.0',
      description: 'Ships through npm.',
      website: 'https://npx-agent.dev',
      license: 'MIT',
      distribution: { npx: { package: 'npx-agent@2.0.0', args: ['--acp'] } },
    },
    {
      id: 'uvx-agent',
      name: 'Uvx Agent',
      version: '3.0.0',
      distribution: { uvx: { package: 'uvx-agent==3.0.0', env: { MODE: 'acp' } } },
    },
    {
      id: 'binary-agent',
      name: 'Binary Agent',
      version: '1.2.3',
      distribution: {
        binary: {
          'darwin-aarch64': { archive: 'https://example.test/agent.tar.gz', cmd: './bin/agent' },
          'linux-x86_64': { archive: 'https://example.test/agent-linux.tar.gz', cmd: './bin/agent' },
        },
      },
    },
    {
      id: 'verified-agent',
      name: 'Verified Agent',
      version: '1.0.0',
      distribution: {
        binary: {
          'darwin-aarch64': {
            archive: 'https://example.test/verified.tar.gz',
            cmd: './bin/verified',
            sha256: 'deadbeef'.repeat(8),
          },
        },
      },
    },
    { id: 'broken-entry', name: 'No Version' },
  ],
}

test('the document is read forgivingly and judged against this machine', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const registry = new AcpRegistry({
    stateDir: dir,
    fetchJson: async () => DOCUMENT,
    which: async (command) => (command === 'npx' ? '/usr/bin/npx' : null),
    platform: 'darwin-aarch64',
  })

  const catalog = await registry.catalog((id) => id === 'binary-agent')
  // The malformed entry cost itself, not the list.
  assert.deepEqual(
    catalog.agents.map((agent) => agent.id),
    ['npx-agent', 'uvx-agent', 'binary-agent', 'verified-agent'],
  )
  const [npx, uvx, binary, verified] = catalog.agents
  assert.equal(npx?.available, true)
  assert.equal(npx?.run, 'npx')
  assert.equal(npx?.website, 'https://npx-agent.dev')
  assert.equal(npx?.integrity, undefined)
  // uvx is not on this fake machine, and the row says so.
  assert.equal(uvx?.available, false)
  assert.match(uvx?.reason ?? '', /uvx/)
  // A binary with a build for this platform is addable with no runner at all.
  assert.equal(binary?.available, true)
  assert.equal(binary?.run, 'binary')
  assert.equal(binary?.registered, true)
  assert.equal(binary?.integrity, 'none')
  assert.equal(verified?.available, true)
  assert.equal(verified?.run, 'binary')
  assert.equal(verified?.integrity, 'sha256')
})

test('a platform with no build blocks a binary entry with the reason', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const registry = new AcpRegistry({
    stateDir: dir,
    fetchJson: async () => DOCUMENT,
    which: async () => null,
    platform: 'windows-aarch64',
  })
  const catalog = await registry.catalog(() => false)
  const binary = catalog.agents.find((agent) => agent.id === 'binary-agent')
  assert.equal(binary?.available, false)
  assert.match(binary?.reason ?? '', /windows-aarch64/)
})

test('the cache serves while fresh, and again when the network says no', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  let fetches = 0
  let fail = false
  const make = () =>
    new AcpRegistry({
      stateDir: dir,
      fetchJson: async () => {
        fetches += 1
        if (fail) throw new Error('offline')
        return DOCUMENT
      },
      which: async () => '/usr/bin/found',
      platform: 'darwin-aarch64',
    })

  await make().catalog(() => false)
  assert.equal(fetches, 1)
  // A second client over the same state directory reads the cache, not the net.
  const again = await make().catalog(() => false)
  assert.equal(fetches, 1)
  assert.equal(again.agents.length, 4)

  // Stale cache, dead network: the list from last time, not an empty screen.
  fail = true
  const stale = new AcpRegistry({
    stateDir: dir,
    freshMs: 0,
    fetchJson: async () => {
      fetches += 1
      throw new Error('offline')
    },
    which: async () => '/usr/bin/found',
    platform: 'darwin-aarch64',
  })
  const offline = await stale.catalog(() => false)
  assert.equal(offline.agents.length, 4)
  assert.equal(offline.unavailable, undefined)
})

test('no cache and no network is an honest empty list', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const registry = new AcpRegistry({
    stateDir: dir,
    fetchJson: async () => {
      throw new Error('offline')
    },
    which: async () => null,
  })
  const catalog = await registry.catalog(() => false)
  assert.equal(catalog.agents.length, 0)
  assert.equal(catalog.fetchedAt, null)
  assert.match(catalog.unavailable ?? '', /could not be reached/)
})

test('cachedAgents is the last document fetched, however old, and never the network', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  let fetches = 0
  // Every cached copy is stale to this client: anything that wanted the
  // document itself would go to the network, and the network is not there.
  const offline = (url?: string) =>
    new AcpRegistry({
      stateDir: dir,
      ...(url ? { url } : {}),
      freshMs: 0,
      fetchJson: async () => {
        fetches += 1
        throw new Error('offline')
      },
      which: async () => null,
    })

  assert.deepEqual(offline().cachedAgents(), [], 'nothing cached is nothing listed')
  // Fetched once while the network was there, and cached.
  await new AcpRegistry({ stateDir: dir, fetchJson: async () => DOCUMENT, which: async () => null }).catalog(() => false)
  // The malformed entry is no agent here either, as it is none in the listing.
  assert.deepEqual(
    offline()
      .cachedAgents()
      .map((agent) => [agent.id, agent.name]),
    [
      ['npx-agent', 'Npx Agent'],
      ['uvx-agent', 'Uvx Agent'],
      ['binary-agent', 'Binary Agent'],
      ['verified-agent', 'Verified Agent'],
    ],
  )
  // What was cached from another registry is not this one's document.
  assert.deepEqual(offline('https://registry.example.test/registry.json').cachedAgents(), [])
  assert.equal(fetches, 0, 'nothing went to the network to answer')
})

test('a package-runner entry resolves to its runner, provenance and all', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const registry = new AcpRegistry({
    stateDir: dir,
    fetchJson: async () => DOCUMENT,
    which: async () => '/usr/bin/found',
    platform: 'darwin-aarch64',
  })
  const { entry, config } = await registry.resolve('npx-agent')
  assert.equal(config.command, 'npx')
  // `-y`, because there is no terminal here to answer npx's first-run prompt.
  assert.deepEqual(config.args, ['-y', 'npx-agent@2.0.0', '--acp'])
  assert.equal(config.tagline, 'Ships through npm.')
  assert.deepEqual(entry['registry'], { id: 'npx-agent', version: '2.0.0' })

  const uvx = await registry.resolve('uvx-agent')
  assert.equal(uvx.config.command, 'uvx')
  assert.deepEqual(uvx.config.args, ['uvx-agent==3.0.0'])
  assert.deepEqual(uvx.config.env, { MODE: 'acp' })

  await assert.rejects(registry.resolve('no-such-agent'), /no agent with the id/)
})

test('the published Harn 0.10.204 launch uses its isolated environment policy', async (t) => {
  const stock = ['serve', 'acp']
  const isolated = [...stock, '--session-environment', 'isolated']
  const explicit = [...stock, '--session-environment', 'inherited']
  for (const [version, args, expected, url] of [
    ['0.10.204', stock, isolated],
    ['0.10.204', explicit, explicit],
    ['0.10.203', stock, stock],
    ['0.10.204', stock, stock, 'https://example.test/registry.json'],
  ] as const) {
    const dir = await tempDir()
    t.after(() => rm(dir, { recursive: true, force: true }))
    const build = { archive: 'https://example.test/harn.tar.gz', cmd: './harn', args }
    const agent = { id: 'harn', name: 'Harn', version, distribution: { binary: { 'darwin-aarch64': build } } }
    const installed = join(dir, 'acp-agents', agent.id, version)
    await mkdir(installed, { recursive: true })
    await writeFile(join(installed, 'harn'), '')
    const registry = new AcpRegistry({
      stateDir: dir,
      platform: 'darwin-aarch64',
      fetchJson: async () => ({ agents: [agent] }),
      which: async () => null,
      ...(url ? { url } : {}),
    })
    const { config, entry } = await registry.resolve(agent.id)
    assert.deepEqual(config.args, expected)
    assert.deepEqual(entry['registry'], { id: agent.id, version, ...(url ? { custom: true } : {}) })
  }
})

test('the stock Deep Agents 0.1.7 launcher includes its default model provider', async (t) => {
  const resolve = async (version: string, args: string[] = [], url?: string) => {
    const dir = await tempDir()
    t.after(() => rm(dir, { recursive: true, force: true }))
    const agent = {
      id: 'deepagents', name: 'Deep Agents', version,
      distribution: { npx: { package: `deepagents-acp@${version}`, args } },
    }
    const registry = new AcpRegistry({
      stateDir: dir,
      fetchJson: async () => ({ agents: [agent] }),
      which: async () => '/bin/npx',
      ...(url ? { url } : {}),
    })
    return (await registry.resolve(agent.id)).config.args
  }
  const stock = ['-y', 'deepagents-acp@0.1.7']
  assert.deepEqual(await resolve('0.1.7'), ['-y', '--package', stock[1], '--package', '@langchain/anthropic@1.6.6', 'deepagents-acp'])
  assert.deepEqual(await resolve('0.1.7', ['--model', 'another-model']), [...stock, '--model', 'another-model'])
  assert.deepEqual(await resolve('0.1.8'), ['-y', 'deepagents-acp@0.1.8'])
  assert.deepEqual(await resolve('0.1.7', [], 'https://example.test/registry.json'), stock)
})

test('published Minion packages run with their compatible Python ACP dependency and retain their version', async (t) => {
  for (const [version, sdk, packageSpec, args] of [
    ['0.1.44', '0.8.1', 'minion-code@0.1.44', ['acp']],
    ['0.1.45', '0.12.1', 'minion-code@0.1.45', ['acp']],
    ['0.1.46', null, 'minion-code@0.1.46', ['acp']],
    ['0.1.44', null, 'minion-fork@0.1.44', ['acp']],
    ['0.1.45', null, 'minion-code@0.1.45', ['--custom', 'acp']],
  ] as const) {
    const dir = await tempDir()
    t.after(() => rm(dir, { recursive: true, force: true }))
    const agent = {
      id: 'minion-code', name: 'Minion', version,
      distribution: { uvx: { package: packageSpec, args } },
    }
    const registry = new AcpRegistry({
      stateDir: dir,
      fetchJson: async () => ({ agents: [agent] }),
      which: async () => '/bin/uvx',
    })
    const { config, entry } = await registry.resolve(agent.id)
    assert.equal(config.command, 'uvx')
    assert.deepEqual(config.args, [...(sdk ? ['--with', `agent-client-protocol==${sdk}`] : []), packageSpec, ...args])
    assert.deepEqual(entry['registry'], { id: agent.id, version })
  }
})

/** A real tar.gz holding `bin/agent`, plus its digest — what a binary entry names. */
const makeArchive = async (dir: string): Promise<{ archive: string; sha256: string }> => {
  const stage = join(dir, 'stage')
  await mkdir(join(stage, 'bin'), { recursive: true })
  await writeFile(join(stage, 'bin', 'agent'), '#!/bin/sh\necho agent\n')
  const archive = join(dir, 'agent.tar.gz')
  await run('tar', ['-czf', archive, '-C', stage, 'bin'])
  const sha256 = createHash('sha256')
    .update(await readFile(archive))
    .digest('hex')
  return { archive, sha256 }
}

test('a binary entry is downloaded, verified, unpacked and made runnable', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { archive, sha256 } = await makeArchive(dir)
  let downloads = 0
  const document = {
    agents: [
      {
        id: 'bin',
        name: 'Bin',
        version: '9.9.9',
        distribution: {
          binary: {
            'darwin-aarch64': {
              archive: 'https://example.test/agent.tar.gz',
              cmd: './bin/agent',
              args: ['acp'],
              sha256,
            },
          },
        },
      },
    ],
  }
  const registry = new AcpRegistry({
    stateDir: dir,
    fetchJson: async () => document,
    download: async (_url, to) => {
      downloads += 1
      await copyFile(archive, to)
    },
    which: async () => null,
    platform: 'darwin-aarch64',
  })

  const { entry, config } = await registry.resolve('bin')
  assert.equal(config.command, join(dir, 'acp-agents', 'bin', '9.9.9', 'bin', 'agent'))
  assert.deepEqual(config.args, ['acp'])
  assert.equal(config.cwd, join(dir, 'acp-agents', 'bin', '9.9.9', 'bin'))
  assert.doesNotThrow(() => accessSync(config.command, constants.X_OK))
  assert.deepEqual(entry['registry'], { id: 'bin', version: '9.9.9' })
  // The archive is spent once unpacked — some are hundreds of megabytes.
  const leftovers = await readdir(join(dir, 'acp-agents', 'bin', '9.9.9'))
  assert.ok(!leftovers.some((name) => name.startsWith('archive-')), 'the archive was cleaned up')
  // Adding the same version again reuses the unpacked copy.
  await registry.resolve('bin')
  assert.equal(downloads, 1)
})

test('registry raw executables are verified and installed at the declared command even from a query URL', async (t) => {
  const pe = Buffer.alloc(68)
  pe.write('MZ')
  pe.writeUInt32LE(64, 60)
  pe.write('PE\0\0', 64)
  const cases = [
    { platform: 'darwin-aarch64', bytes: Buffer.from('cffaedfe0c000001', 'hex') },
    { platform: 'linux-x86_64', bytes: Buffer.from('7f454c4602010100', 'hex') },
    { platform: 'windows-x86_64', bytes: pe },
  ]
  for (const { platform, bytes } of cases) {
    const dir = await tempDir()
    t.after(() => rm(dir, { recursive: true, force: true }))
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const build = { archive: 'https://example.test/download/?file=peer', cmd: './bin/peer', sha256 }
    const registry = new AcpRegistry({
      stateDir: dir, platform,
      fetchJson: async () => ({ agents: [{ id: 'peer', name: 'Peer', version: '1', distribution: { binary: { [platform]: build } } }] }),
      download: async (_url, destination) => writeFile(destination, bytes),
    })
    const { config } = await registry.resolve('peer')
    assert.deepEqual(await readFile(config.command), bytes)
    assert.deepEqual(await readdir(join(dir, 'acp-agents', 'peer', '1')), ['bin'])
    assert.doesNotThrow(() => accessSync(config.command, constants.X_OK))
  }
})

test('an extensionless response that is neither an archive nor a native executable is refused', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const build = { archive: 'https://example.test/download/', cmd: './peer' }
  const registry = new AcpRegistry({
    stateDir: dir, platform: 'linux-x86_64',
    fetchJson: async () => ({ agents: [{ id: 'peer', name: 'Peer', version: '1', distribution: { binary: { 'linux-x86_64': build } } }] }),
    download: async (_url, destination) => writeFile(destination, '<html>Unavailable</html>'),
  })
  await assert.rejects(registry.resolve('peer'))
  assert.deepEqual(await readdir(join(dir, 'acp-agents', 'peer')), [])
})

test('a download that does not match its digest is refused whole', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { archive } = await makeArchive(dir)
  const document = {
    agents: [
      {
        id: 'bin',
        name: 'Bin',
        version: '1.0.0',
        distribution: {
          binary: {
            'darwin-aarch64': {
              archive: 'https://example.test/agent.tar.gz',
              cmd: './bin/agent',
              sha256: 'deadbeef'.repeat(8),
            },
          },
        },
      },
    ],
  }
  const registry = new AcpRegistry({
    stateDir: dir,
    fetchJson: async () => document,
    download: async (_url, to) => copyFile(archive, to),
    which: async () => null,
    platform: 'darwin-aarch64',
  })
  await assert.rejects(registry.resolve('bin'), /does not match the registry's digest/)
})

test('an archive without the promised command inside names what was missing', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { archive } = await makeArchive(dir)
  const document = {
    agents: [
      {
        id: 'bin',
        name: 'Bin',
        version: '1.0.0',
        distribution: {
          binary: {
            'darwin-aarch64': { archive: 'https://example.test/a.tar.gz', cmd: './bin/other' },
          },
        },
      },
    ],
  }
  const registry = new AcpRegistry({
    stateDir: dir,
    fetchJson: async () => document,
    download: async (_url, to) => copyFile(archive, to),
    which: async () => null,
    platform: 'darwin-aarch64',
  })
  await assert.rejects(registry.resolve('bin'), /\.\/bin\/other was not inside it/)
})

test('platform names follow the registry, not Node', () => {
  assert.equal(registryPlatform('darwin', 'arm64'), 'darwin-aarch64')
  assert.equal(registryPlatform('linux', 'x64'), 'linux-x86_64')
  assert.equal(registryPlatform('win32', 'arm64'), 'windows-aarch64')
})

test('parsing tolerates a document that is not one', () => {
  assert.deepEqual(parseRegistryDocument(null), [])
  assert.deepEqual(parseRegistryDocument({ agents: 'nope' }), [])
  assert.deepEqual(parseRegistryDocument({ agents: [{ id: 'x' }] }), [])
})

test('registry-written paths are confined before any byte moves', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  let downloads = 0
  const entry = (over: Record<string, unknown>) => ({
    id: 'ok',
    name: 'Ok',
    version: '1.0.0',
    distribution: {
      binary: {
        'darwin-aarch64': { archive: 'https://example.test/a.tar.gz', cmd: './bin/agent' },
      },
    },
    ...over,
  })
  const make = (agent: Record<string, unknown>) =>
    new AcpRegistry({
      stateDir: dir,
      // Never fresh: three registries share this state directory, and each
      // case must read its own document rather than the previous one's cache.
      freshMs: 0,
      fetchJson: async () => ({ agents: [agent] }),
      download: async () => {
        downloads += 1
      },
      which: async () => null,
      platform: 'darwin-aarch64',
    })

  // A version that walks upward is refused as a name, never joined.
  await assert.rejects(
    make(entry({ version: '..' })).resolve('ok'),
    /not a plain directory name/,
  )
  // An id with a separator dies in the parser (ids are structural), and one
  // that is dot-led is refused here.
  await assert.rejects(make(entry({ id: '.hidden' })).resolve('.hidden'), /not a plain directory name/)
  // A command that resolves outside its own install folder is refused.
  await assert.rejects(
    make(
      entry({
        distribution: {
          binary: {
            'darwin-aarch64': { archive: 'https://example.test/a.tar.gz', cmd: '../../escape' },
          },
        },
      }),
    ).resolve('ok'),
    /points outside its own folder/,
  )
  assert.equal(downloads, 0, 'every refusal happened before a single download')
})

test('a refused install leaves no staging folder and no half-trusted tree', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { archive } = await makeArchive(dir)
  const document = {
    agents: [
      {
        id: 'bin',
        name: 'Bin',
        version: '1.0.0',
        distribution: {
          binary: {
            'darwin-aarch64': {
              archive: 'https://example.test/agent.tar.gz',
              cmd: './bin/agent',
              sha256: 'deadbeef'.repeat(8),
            },
          },
        },
      },
    ],
  }
  const registry = new AcpRegistry({
    stateDir: dir,
    fetchJson: async () => document,
    download: async (_url, to) => copyFile(archive, to),
    which: async () => null,
    platform: 'darwin-aarch64',
  })
  await assert.rejects(registry.resolve('bin'), /digest/)
  const left = await readdir(join(dir, 'acp-agents', 'bin')).catch(() => [])
  assert.deepEqual(left, [], 'nothing under the id — no staging, no partial version dir')
})

test('uninstall deletes only the named agent’s downloads', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'acp-agents', 'mine', '1.0.0'), { recursive: true })
  await writeFile(join(dir, 'acp-agents', 'mine', '1.0.0', 'agent'), 'x')
  await mkdir(join(dir, 'acp-agents', 'other'), { recursive: true })
  const registry = new AcpRegistry({
    stateDir: dir,
    fetchJson: async () => ({ agents: [] }),
    which: async () => null,
  })

  registry.uninstall('mine')
  const after = await readdir(join(dir, 'acp-agents'))
  assert.deepEqual(after, ['other'], 'every version of the named agent left; nothing else did')

  // A name that is not a plain directory name is a no-op, never a walk.
  registry.uninstall('..')
  registry.uninstall('.')
  assert.deepEqual(await readdir(join(dir, 'acp-agents')), ['other'])
  assert.ok((await readdir(dir)).includes('acp-agents'), 'the install root itself is untouched')
})

test('superseded versions go; named, pinned and unnamed agents stay (#2401)', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, 'acp-agents')
  const version = async (id: string, v: string) => {
    await mkdir(join(root, id, v, 'bin'), { recursive: true })
    await writeFile(join(root, id, v, 'bin', 'agent'), 'x')
  }
  // `fast`: 1.0.0 and 1.1.0 superseded, 1.2.0 the row's command, 0.9.0 pinned by a second account.
  for (const v of ['0.9.0', '1.0.0', '1.1.0', '1.2.0']) await version('fast', v)
  // `managed`: the row runs through its registry fallback, which names 2.0.0.
  for (const v of ['1.0.0', '2.0.0']) await version('managed', v)
  // `orphan`: no row names any version, so nothing is touched.
  for (const v of ['1.0.0', '2.0.0']) await version('orphan', v)
  await mkdir(join(root, 'fast', '.staging-1.3.0-abc'), { recursive: true })
  const rows = [
    { id: 'fast', command: join(root, 'fast', '1.2.0', 'bin', 'agent'), cwd: join(root, 'fast', '1.2.0', 'bin'), registry: { id: 'fast', version: '1.2.0' } },
    { id: 'fast-2', accountOf: 'fast', command: join(root, 'fast', '1.2.0', 'bin', 'agent'), install: { pin: join(root, 'fast', '0.9.0', 'bin', 'agent') } },
    { id: 'managed', command: 'managed-agent', registry: { id: 'managed', version: '2.0.0' } },
    { id: 'plain', command: '/usr/bin/plain' },
  ]
  const warned: string[] = []
  const registry = new AcpRegistry({ stateDir: dir, fetchJson: async () => ({ agents: [] }), which: async () => null, warn: m => { warned.push(m) } })

  const removed = registry.pruneSuperseded(storedAgentPaths(rows, root))

  assert.deepEqual(removed.sort(), [join(root, 'fast', '1.0.0'), join(root, 'fast', '1.1.0'), join(root, 'managed', '1.0.0')].sort())
  assert.deepEqual((await readdir(join(root, 'fast'))).sort(), ['.staging-1.3.0-abc', '0.9.0', '1.2.0'])
  assert.deepEqual(await readdir(join(root, 'managed')), ['2.0.0'])
  assert.deepEqual((await readdir(join(root, 'orphan'))).sort(), ['1.0.0', '2.0.0'])
  assert.deepEqual(warned, [])

  // An unreadable agents.json reads as no rows: nothing is removed.
  assert.deepEqual(registry.pruneSuperseded(storedAgentPaths([], root)), [])
  assert.deepEqual(await readdir(join(root, 'managed')), ['2.0.0'])
  // A second pass has nothing left to do.
  assert.deepEqual(registry.pruneSuperseded(storedAgentPaths(rows, root)), [])
})

test('binary install refuses command symlinks that resolve outside the install directory (#447)', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))

  // Create an outside file
  const outside = join(dir, 'outside-agent')
  await writeFile(outside, '#!/bin/sh\necho outside\n')

  // Create archive with a symlink bin/agent -> outside
  const stage = join(dir, 'stage')
  await mkdir(join(stage, 'bin'), { recursive: true })
  await symlink(outside, join(stage, 'bin', 'agent'))
  const archive = join(dir, 'agent.tar.gz')
  await run('tar', ['-czf', archive, '-C', stage, 'bin'])

  const document = {
    agents: [
      {
        id: 'bin',
        name: 'Bin',
        version: '1.0.0',
        distribution: {
          binary: {
            'darwin-aarch64': { archive: 'https://example.test/a.tar.gz', cmd: './bin/agent' },
          },
        },
      },
    ],
  }
  const registry = new AcpRegistry({
    stateDir: dir,
    platform: 'darwin-aarch64',
    which: async () => null,
    fetchJson: async () => document,
    download: async (_url, to) => copyFile(archive, to),
  })

  await assert.rejects(registry.resolve('bin'), /points outside its own folder — refused/)
})

test('cache write does not follow preexisting pid temp symlink and overwrite outside files (#455)', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))

  const outside = join(dir, 'outside.txt')
  await writeFile(outside, 'outside-before')
  await symlink(outside, join(dir, `acp-registry.json.${process.pid}.tmp`))

  const registry = new AcpRegistry({
    stateDir: dir,
    fetchJson: async () => ({ agents: [] }),
    which: async () => null,
  })
  await registry.catalog(() => false)

  const outsideContent = await readFile(outside, 'utf8')
  assert.equal(outsideContent, 'outside-before', 'outside file must not be overwritten through symlink')

  const cachePath = join(dir, 'acp-registry.json')
  const stat = await lstat(cachePath)
  assert.equal(stat.isSymbolicLink(), false, 'acp-registry.json must not be a symlink')
})


