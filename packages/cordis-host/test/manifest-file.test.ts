import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { PluginActionDeclaration } from '@harnessdesk/protocol'

import { parseManifest, type PluginManifestFile, type PluginManifestPermissions, type PluginManifestSecret } from '../src/index.js'

/**
 * `PluginManifestFile` is the manifest half of the plugin API report: it is
 * what `script/plugin-api-report.mjs` reads to say which fields a plugin may
 * write, and what a version step is measured against. Nothing in the
 * compiler ties it to `parseManifest`, which reads the raw JSON by key. So
 * this test does: every field the interface declares is listed below
 * (`satisfies` refuses a missing or an extra one), and the parser is handed a
 * manifest that records each field it reads. A field the parser starts to
 * read without the interface declaring it — or one the interface keeps after
 * the parser stopped — fails here, before it can reach plugins unreported.
 */

type Fields<T> = Record<keyof T, true>
type Block<T> = Exclude<NonNullable<T>, boolean>

const FILE = {
  id: true, name: true, main: true, engines: true, description: true, toolsDescription: true,
  version: true, permissions: true, configSchema: true, proposedApi: true, app: true, actions: true, requires: true, offers: true,
} as const satisfies Fields<PluginManifestFile>
const ENGINES = { harnessdesk: true } as const satisfies Fields<Block<PluginManifestFile['engines']>>
const APP = { entry: true, icon: true } as const satisfies Fields<Block<PluginManifestFile['app']>>
const REQUIRES = { os: true, programs: true } as const satisfies Fields<Block<PluginManifestFile['requires']>>
const PERMISSIONS = {
  workspace: true, shell: true, network: true, agents: true, ui: true, browser: true, computer: true,
  ios: true, android: true, editor: true, team: true, forge: true, secrets: true, app: true, appCommands: true, storage: true, calls: true,
} as const satisfies Fields<PluginManifestPermissions>
const NESTED = {
  workspace: { read: true, write: true } satisfies Fields<Block<PluginManifestPermissions['workspace']>>,
  shell: { programs: true, env: true } satisfies Fields<Block<PluginManifestPermissions['shell']>>,
  network: { hosts: true } satisfies Fields<Block<PluginManifestPermissions['network']>>,
  agents: { invoke: true } satisfies Fields<Block<PluginManifestPermissions['agents']>>,
  ui: { contribute: true, phone: true } satisfies Fields<Block<PluginManifestPermissions['ui']>>,
  forge: { publish: true, write: true } satisfies Fields<Block<PluginManifestPermissions['forge']>>,
} as const
/** The fields of one entry of a list, read as `list[].field`. */
const LISTS = {
  'permissions.secrets': { name: true, label: true, kind: true, hosts: true, header: true, query: true, read: true } satisfies Fields<PluginManifestSecret>,
  actions: { id: true, sentence: true, undoable: true, audience: true, default: true, fromNowOn: true } satisfies Fields<PluginActionDeclaration>,
} as const

const declared = [
  ...Object.keys(FILE),
  ...Object.keys(ENGINES).map((key) => `engines.${key}`),
  ...Object.keys(APP).map((key) => `app.${key}`),
  ...Object.keys(REQUIRES).map((key) => `requires.${key}`),
  ...Object.keys(PERMISSIONS).map((key) => `permissions.${key}`),
  ...Object.entries(NESTED).flatMap(([block, fields]) => Object.keys(fields).map((key) => `permissions.${block}.${key}`)),
  ...Object.entries(LISTS).flatMap(([list, fields]) => Object.keys(fields).map((key) => `${list}[].${key}`)),
].sort()

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Wrap a JSON object so every key read from it, at any depth, is noted by its
 * dotted path. An object inside a list is noted as `list[].key`.
 */
const recording = (value: Record<string, unknown>, reads: Set<string>, prefix = ''): Record<string, unknown> =>
  new Proxy(value, {
    get(target, key, receiver) {
      const inner = Reflect.get(target, key, receiver) as unknown
      if (typeof key !== 'string') return inner
      reads.add(`${prefix}${key}`)
      if (Array.isArray(inner)) return inner.map((one: unknown) => (isObject(one) ? recording(one, reads, `${prefix}${key}[].`) : one))
      return isObject(inner) ? recording(inner, reads, `${prefix}${key}.`) : inner
    },
    has(target, key) {
      if (typeof key === 'string') reads.add(`${prefix}${key}`)
      return Reflect.has(target, key)
    },
  })

/** One of every field, each of a shape the parser accepts. */
const everything: PluginManifestFile = {
  id: 'probe',
  name: 'Probe',
  main: './index.js',
  engines: { harnessdesk: '^1.0' },
  description: 'A synthetic plugin.',
  toolsDescription: 'Tools for a test.',
  version: '1.0.0',
  permissions: {
    workspace: { read: true, write: true }, shell: { programs: ['git'], env: ['QUALITY'] }, network: { hosts: ['api.example.com'] },
    agents: { invoke: true }, ui: { contribute: true }, browser: true, computer: true, ios: true,
    android: true, editor: true, team: true, forge: { publish: true, write: true },
    secrets: ['deploy-token', { name: 'store', label: 'Store key', kind: 'asc-jwt', hosts: ['api.acme.dev'], read: true }, { name: 'maps', kind: 'bearer', header: 'X-Api-Key' }, { name: 'images', kind: 'bearer', query: 'key' }],
    app: true, appCommands: ['publish'], storage: true, calls: ['word-count/count_words'],
  },
  configSchema: { type: 'object', properties: {} },
  proposedApi: ['plugins'],
  app: { entry: 'app/index.html', icon: 'app/icon.svg' },
  actions: [{ id: 'upload', sentence: 'Upload {build} for testing', undoable: true, audience: 'private', default: 'ask', fromNowOn: true }],
  requires: { os: ['macos', 'linux', 'windows'], programs: ['git'] },
  offers: ['probe_count'],
}

const at = { path: '/plugins/probe/harnessdesk.plugin.json', directory: '/plugins/probe', source: { kind: 'local' as const, path: '/plugins/probe' } }

test('the parser reads exactly the fields PluginManifestFile declares', () => {
  const reads = new Set<string>()
  const { manifest } = parseManifest(recording(structuredClone(everything) as unknown as Record<string, unknown>, reads), at)
  assert.equal(manifest.id, 'probe', 'the manifest parsed, so the reads below are the whole of a successful read')
  const forge = manifest.permissions?.forge
  assert.equal(forge && typeof forge === 'object' ? forge.write : null, true)

  const unread = declared.filter((path) => !reads.has(path))
  const undeclared = [...reads].filter((path) => !declared.includes(path)).sort()
  assert.deepEqual(unread, [], 'declared in manifest-file.ts but never read by parseManifest: remove it there, or read it')
  assert.deepEqual(undeclared, [], 'read by parseManifest but not declared in manifest-file.ts: declare it there, then run `pnpm plugin-api`')
})

test('a manifest that names only its id still parses, so every other field is optional', () => {
  const { manifest, entry } = parseManifest({ id: 'probe' } satisfies PluginManifestFile, at)
  assert.equal(manifest.name, 'probe')
  assert.equal(entry, './index.js')
  assert.equal(manifest.permissions?.shell, false)
})
