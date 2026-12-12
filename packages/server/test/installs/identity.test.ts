import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'

import { identityReaderFor, identityStatusReaderFor, type IdentityContext } from '../../src/installs/identity.js'

/**
 * Who an agent is signed in as, read from files laid out the way each agent
 * writes them — the shapes measured on 2026-09-09 against Gemini CLI 0.59.0,
 * Cline 3.0.61 and the Antigravity ACP server 1.1.1.
 */

const home = (t: TestContext, files: Record<string, unknown>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-identity-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [path, body] of Object.entries(files)) {
    const file = join(dir, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body))
  }
  return dir
}

const read = (id: string, context: IdentityContext) => identityReaderFor({ id }, context)?.() ?? null

test('Gemini CLI signed in with Google is named by the account it cached', async (t) => {
  const dir = home(t, {
    '.gemini/settings.json': { security: { auth: { selectedType: 'oauth-personal' } } },
    '.gemini/google_accounts.json': { active: 'dev@example.com', old: [] },
  })
  assert.deepEqual(await read('gemini', { home: dir, env: {} }), {
    kind: 'agent',
    label: 'dev@example.com',
    email: 'dev@example.com',
  })
})

test('Gemini CLI on a key says so, and names nobody — a cached Google account is not who a key runs as', async (t) => {
  const dir = home(t, {
    '.gemini/settings.json': { security: { auth: { selectedType: 'gemini-api-key' } } },
    '.gemini/google_accounts.json': { active: 'dev@example.com', old: [] },
  })
  assert.deepEqual(await read('gemini', { home: dir, env: {} }), { kind: 'agent', label: 'Gemini API key', anonymous: true })
})

test('a Google sign-in with no cached account says how, not who', async (t) => {
  const dir = home(t, { '.gemini/settings.json': { security: { auth: { selectedType: 'oauth-personal' } } } })
  assert.deepEqual(await read('gemini', { home: dir, env: {} }), { kind: 'agent', label: 'Google account', anonymous: true })
})

test('Gemini CLI: the pre-0.3 key, GEMINI_CLI_HOME, and its own fallback to the environment', async (t) => {
  const legacy = home(t, { '.gemini/settings.json': { selectedAuthType: 'vertex-ai' } })
  assert.equal((await read('gemini', { home: legacy, env: {} }))?.label, 'Vertex AI')

  const moved = home(t, {
    '.gemini/settings.json': { security: { auth: { selectedType: 'oauth-personal' } } },
    '.gemini/google_accounts.json': { active: 'dev@example.com' },
  })
  const empty = home(t, {})
  assert.equal((await read('gemini', { home: empty, env: { GEMINI_CLI_HOME: moved } }))?.email, 'dev@example.com')
  assert.equal((await read('gemini', { home: empty, env: { GEMINI_API_KEY: 'k' } }))?.label, 'Gemini API key')
  assert.equal((await read('gemini', { home: empty, env: { GOOGLE_GENAI_USE_GCA: 'true' } }))?.label, 'Google account')
  assert.equal(await read('gemini', { home: empty, env: {} }), null, 'no method chosen and none implied: nobody')
})

test('a settings file that is not JSON names nobody', async (t) => {
  const dir = home(t, { '.gemini/settings.json': '{ not json' })
  assert.equal(await read('gemini', { home: dir, env: {} }), null)
})

test('Antigravity says how it signed in and never who — its address is in the keychain', async (t) => {
  const dir = home(t, {
    '.gemini/antigravity-acp/settings.json': { auth: { type: 'oauth-personal' } },
    // Gemini CLI's cache sits one folder up. It is not Antigravity's.
    '.gemini/google_accounts.json': { active: 'dev@example.com' },
  })
  assert.deepEqual(await read('antigravity-acp', { home: dir, env: {} }), {
    kind: 'agent',
    label: 'Google account',
    anonymous: true,
  })

  // GEMINI_HOME is the `.gemini` folder itself; `vertex-ai` is the old spelling.
  const moved = home(t, { 'antigravity-acp/settings.json': { auth: { type: 'vertex-ai' } } })
  assert.equal((await read('antigravity-acp', { home: dir, env: { GEMINI_HOME: moved } }))?.label, 'Agent Platform')

  assert.equal(await read('antigravity-acp', { home: home(t, {}), env: {} }), null, 'never signed in: nobody')
  const unknown = home(t, { '.gemini/antigravity-acp/settings.json': { auth: { type: 'something-new' } } })
  assert.equal(await read('antigravity-acp', { home: unknown, env: {} }), null, 'a method the reader does not know names nobody')
})

test('OpenCode is named by the providers it has credentials for, never by their values — #749', async (t) => {
  // The shape opencode 1.18.30 writes: one object per provider id, the
  // credential inside it. `opencode auth list` draws this file and nothing
  // else, which is why the row asks it nothing and this reads the file.
  const dir = home(t, {
    '.local/share/opencode/auth.json': { opencode: { type: 'api', key: 'sk-live-not-a-real-key' } },
  })
  const one = await read('opencode', { home: dir, env: {} })
  assert.deepEqual(one, { kind: 'agent', label: 'opencode', anonymous: true })
  assert.equal(JSON.stringify(one).includes('sk-live'), false, 'a credential never reaches the surface')

  // XDG_DATA_HOME moves the whole folder, measured by pointing it at an
  // empty one and watching `auth list` report zero credentials.
  const moved = home(t, {
    'opencode/auth.json': {
      anthropic: { type: 'oauth' },
      openai: { type: 'api', key: 'x' },
      'github-copilot': { type: 'oauth' },
      openrouter: { type: 'api', key: 'x' },
    },
  })
  assert.equal(
    (await read('opencode', { home: dir, env: { XDG_DATA_HOME: moved } }))?.label,
    'anthropic, openai, github-copilot +1 more',
    'a long list is cut rather than run off the line',
  )

  // Nobody: the observation says "Signed in" for these, rather than this
  // claiming a provider that is not there.
  assert.equal(await read('opencode', { home: home(t, {}), env: {} }), null, 'no file at all')
  assert.equal(await read('opencode', { home: home(t, { '.local/share/opencode/auth.json': {} }), env: {} }), null, 'signed out of every provider')
  assert.equal(
    await read('opencode', { home: home(t, { '.local/share/opencode/auth.json': 'not json' }), env: {} }),
    null,
    'a file the reader cannot read names nobody',
  )
  assert.equal(
    await read('opencode', { home: home(t, { '.local/share/opencode/auth.json': ['anthropic'] }), env: {} }),
    null,
    'a shape that is not a map of providers names nobody',
  )
})

/**
 * OpenCode 2 keeps its sign-ins in `opencode.db`, a `credential` table with
 * one row per sign-in (`integration_id`, `active`, and the credential itself
 * in `value`), beside or instead of `auth.json`. Measured on opencode 2.0.32
 * on 2026-10-17, reading the integration and time columns only (#1776).
 */
const credentials = (
  folder: string,
  rows: readonly { integration: string; active: 0 | 1 }[],
  options: { readonly wal?: boolean; readonly keepOpen?: boolean } = {},
): DatabaseSync | null => {
  mkdirSync(folder, { recursive: true })
  const db = new DatabaseSync(join(folder, 'opencode.db'))
  // OpenCode's own database is in WAL mode; the plainer files below are not.
  if (options.wal) db.exec('PRAGMA journal_mode = WAL')
  db.exec(`CREATE TABLE credential (id TEXT PRIMARY KEY, integration_id TEXT NOT NULL, label TEXT, value TEXT NOT NULL,
    connector_id TEXT, method_id TEXT, active INTEGER NOT NULL, time_created INTEGER, time_updated INTEGER)`)
  const insert = db.prepare('INSERT INTO credential (id, integration_id, label, value, active) VALUES (?, ?, ?, ?, ?)')
  rows.forEach((row, index) => insert.run(`credential-${index}`, row.integration, null, 'sk-live-not-a-real-key', row.active))
  if (options.keepOpen) return db
  db.close()
  return null
}

test('OpenCode 2 is named by the active sign-ins in its own database, never by their values — #1776', async (t) => {
  const dir = home(t, {})
  credentials(join(dir, '.local/share/opencode'), [
    { integration: 'opencode', active: 1 },
    { integration: 'anthropic', active: 0 },
  ])
  const one = await read('opencode', { home: dir, env: {} })
  assert.deepEqual(one, { kind: 'agent', label: 'opencode', anonymous: true })
  assert.ok(!JSON.stringify(one).includes('sk-live'), 'the value is never read into the account')
})

test('OpenCode 2 names a provider once whether auth.json or the database holds it', async (t) => {
  const dir = home(t, { '.local/share/opencode/auth.json': { deepseek: { type: 'api', key: 'sk-live-not-a-real-key' } } })
  credentials(join(dir, '.local/share/opencode'), [{ integration: 'opencode', active: 1 }, { integration: 'deepseek', active: 1 }])
  assert.equal((await read('opencode', { home: dir, env: {} }))?.label, 'deepseek, opencode')
})

test('an OpenCode row with its own data home reads that home only, and nothing there names nobody — #1776', async (t) => {
  // The default home is signed in; the row's own is the fresh one the row's
  // `opencode serve` made, with an empty credential table.
  const dir = home(t, {})
  credentials(join(dir, '.local/share/opencode'), [{ integration: 'opencode', active: 1 }])
  const moved = join(dir, 'row-data')
  credentials(join(moved, 'opencode'), [])
  assert.equal(await read('opencode', { home: dir, env: { XDG_DATA_HOME: moved } }), null)
  assert.equal(await read('opencode', { home: dir, env: { XDG_DATA_HOME: join(dir, 'never-started') } }), null, 'no database at all')
  // Signed out of every provider: the rows stay, inactive.
  const out = join(dir, 'signed-out')
  credentials(join(out, 'opencode'), [{ integration: 'opencode', active: 0 }])
  assert.equal(await read('opencode', { home: dir, env: { XDG_DATA_HOME: out } }), null)
})

test('reading an OpenCode database leaves nothing beside it, whether OpenCode is running or not — #1776', async (t) => {
  // Closed, a WAL database has no side files; a plain read-only open would
  // create `-shm` and `-wal` in OpenCode's folder and leave them there.
  const dir = home(t, {})
  const folder = join(dir, '.local/share/opencode')
  credentials(folder, [{ integration: 'opencode', active: 1 }], { wal: true })
  assert.deepEqual(readdirSync(folder), ['opencode.db'])
  assert.equal((await read('opencode', { home: dir, env: {} }))?.label, 'opencode')
  assert.deepEqual(readdirSync(folder), ['opencode.db'], 'no side file is created in OpenCode\'s folder')

  // Running, with the sign-in still in its log: read, and the folder is as OpenCode has it.
  const live = home(t, {})
  const liveFolder = join(live, '.local/share/opencode')
  const owner = credentials(liveFolder, [{ integration: 'deepseek', active: 1 }], { wal: true, keepOpen: true })!
  t.after(() => owner.close())
  const before = readdirSync(liveFolder).sort()
  assert.equal((await read('opencode', { home: live, env: {} }))?.label, 'deepseek')
  assert.deepEqual(readdirSync(liveFolder).sort(), before)
})

test('an unchanged OpenCode database is not read again on every account check — #1776', async (t) => {
  // The account is asked for on every read of a row, and a running OpenCode's
  // database is copied to be read; the answer is kept until the files change.
  const dir = home(t, {})
  const folder = join(dir, '.local/share/opencode')
  credentials(folder, [{ integration: 'opencode', active: 1 }])
  assert.equal((await read('opencode', { home: dir, env: {} }))?.label, 'opencode')
  // Unreadable now, but the same size and time: the answer stands.
  chmodSync(join(folder, 'opencode.db'), 0o000)
  assert.equal((await read('opencode', { home: dir, env: {} }))?.label, 'opencode')
  chmodSync(join(folder, 'opencode.db'), 0o600)
  // Changed: read again.
  const db = new DatabaseSync(join(folder, 'opencode.db'))
  db.exec("UPDATE credential SET active = 0; INSERT INTO credential (id, integration_id, value, active) VALUES ('later', 'anthropic', 'x', 0)")
  db.close()
  assert.equal(await read('opencode', { home: dir, env: {} }), null)
})

test('routine provider reads bound WAL-only updates without lending a cached value to logout', async t => {
  const dir = home(t, {})
  const writer = credentials(join(dir, '.local/share/opencode'), [{ integration: 'first', active: 1 }], { wal: true, keepOpen: true })!
  t.after(() => writer.close())
  writer.exec('PRAGMA wal_autocheckpoint = 0; PRAGMA wal_checkpoint(TRUNCATE)')
  const status = identityStatusReaderFor({ id: 'opencode' }, { home: dir, env: {} })!
  const poll = (purpose: 'account' | 'logout') => status(purpose, true)
  assert.equal((await status('account'))?.label, 'first')
  writer.prepare('UPDATE credential SET integration_id = ?').run('second')
  assert.equal((await poll('account'))?.label, 'first')
  assert.equal(await poll('logout'), undefined)
  const explicit = status('account')
  assert.equal((await poll('logout'))?.label, 'second', 'a fresh snapshot of this exact WAL is already in progress')
  assert.equal((await explicit)?.label, 'second')
  assert.equal((await poll('account'))?.label, 'second')
  writer.prepare('UPDATE credential SET integration_id = ?').run('third')
  assert.equal((await status('logout'))?.label, 'third')
  writer.prepare('UPDATE credential SET integration_id = ?').run('fourth')
  t.mock.method(Date, 'now', () => new Date().getTime() + 30_001)
  assert.equal((await poll('account'))?.label, 'fourth')
})

test('the sign-out record identifies all providers independently of storage order and label truncation', async t => {
  const relative = '.local/share/opencode/auth.json'
  const dir = home(t, { [relative]: { alpha: {}, beta: {}, gamma: {}, delta: {} } })
  const db = credentials(dirname(join(dir, relative)), [], { keepOpen: true })!
  t.after(() => db.close())
  const status = identityStatusReaderFor({ id: 'opencode' }, { home: dir, env: {} })!
  const initial = await status('logout')
  assert.ok(initial?.recordKey)
  writeFileSync(join(dir, relative), JSON.stringify({ beta: {}, gamma: {}, delta: {} }))
  db.exec("INSERT INTO credential (integration_id, active, value) VALUES ('alpha', 1, '{}')")
  const moved = await status('logout')
  assert.equal(moved?.recordKey, initial.recordKey)
  db.exec("UPDATE credential SET integration_id = 'epsilon'")
  const changed = await status('logout')
  assert.equal(changed?.label, moved?.label)
  assert.notEqual(changed?.recordKey, initial.recordKey)
  assert.equal((await status('account'))?.recordKey, undefined)
})

test('a provider moving from JSON into a busy WAL stays visible to a routine account read', async t => {
  const dir = home(t, {})
  const folder = join(dir, '.local/share/opencode'), auth = join(folder, 'auth.json')
  const writer = credentials(folder, [], { wal: true, keepOpen: true })!
  t.after(() => writer.close())
  writer.exec('PRAGMA wal_autocheckpoint = 0; PRAGMA wal_checkpoint(TRUNCATE)')
  const status = identityStatusReaderFor({ id: 'opencode' }, { home: dir, env: {} })!
  assert.equal(await status('account'), null)
  writeFileSync(auth, JSON.stringify({ first: {}, second: {} }))
  assert.equal((await status('account'))?.label, 'first, second')
  writer.exec("INSERT INTO credential (id, integration_id, value, active) VALUES ('one', 'first', 'x', 1)")
  writeFileSync(auth, JSON.stringify({ second: {} }))
  assert.equal((await status('account', true))?.label, 'second, first')
})

test('a read of OpenCode\'s database that failed is tried again, not kept — #1776', async (t) => {
  const dir = home(t, {})
  const folder = join(dir, '.local/share/opencode')
  credentials(folder, [{ integration: 'opencode', active: 1 }])
  chmodSync(join(folder, 'opencode.db'), 0o000)
  if (process.getuid?.() !== 0) assert.equal(await read('opencode', { home: dir, env: {} }), null)
  chmodSync(join(folder, 'opencode.db'), 0o600)
  assert.equal((await read('opencode', { home: dir, env: {} }))?.label, 'opencode')
})

test('a busy OpenCode\'s log is not copied on every account check — #1776', async (t) => {
  // Every turn writes the log, so its size and time alone would mean a copy
  // per check; a sign-in in the log shows within the short interval instead.
  const dir = home(t, {})
  const folder = join(dir, '.local/share/opencode')
  const owner = credentials(folder, [{ integration: 'opencode', active: 1 }], { wal: true, keepOpen: true })!
  t.after(() => owner.close())
  assert.equal((await read('opencode', { home: dir, env: {} }))?.label, 'opencode')
  owner.exec("INSERT INTO credential (id, integration_id, value, active) VALUES ('turn', 'deepseek', 'x', 1)")
  assert.equal((await read('opencode', { home: dir, env: {} }))?.label, 'opencode', 'the log changed, the database did not')
})

test('an OpenCode database the reader does not recognise names nobody', async (t) => {
  const dir = home(t, { '.local/share/opencode/opencode.db': 'not a database' })
  assert.equal(await read('opencode', { home: dir, env: {} }), null)
  const other = home(t, {})
  mkdirSync(join(other, '.local/share/opencode'), { recursive: true })
  const db = new DatabaseSync(join(other, '.local/share/opencode/opencode.db'))
  db.exec('CREATE TABLE session (id TEXT)')
  db.close()
  assert.equal(await read('opencode', { home: other, env: {} }), null, 'a database without the table')
})

test('a legacy OpenCode database without credentials leaves providers in auth.json visible', async t => {
  const dir = home(t, { '.local/share/opencode/auth.json': { fixture: {} } })
  const folder = join(dir, '.local/share/opencode')
  const db = new DatabaseSync(join(folder, 'opencode.db'))
  db.exec('CREATE TABLE session (id TEXT)')
  db.close()
  const status = identityStatusReaderFor({ id: 'opencode' }, { home: dir, env: {} })!
  assert.equal((await status('account'))?.label, 'fixture')
  assert.equal((await status('logout'))?.label, 'fixture')
  writeFileSync(join(folder, 'auth.json'), '{}')
  assert.equal(await status('logout'), null, 'both sources are readable and empty')
})

test('one readable OpenCode source can confirm a provider but cannot settle logout for both', async t => {
  const dir = home(t, { '.local/share/opencode/auth.json': { fixture: {} }, '.local/share/opencode/opencode.db': 'invalid' })
  const folder = join(dir, '.local/share/opencode')
  const status = identityStatusReaderFor({ id: 'opencode' }, { home: dir, env: {} })!
  assert.equal((await status('account'))?.label, 'fixture')
  assert.equal(await status('logout'), undefined)
  writeFileSync(join(folder, 'auth.json'), '{}')
  assert.equal(await status('account'), undefined, 'one empty source cannot prove sign-out')
  rmSync(join(folder, 'opencode.db'))
  credentials(folder, [{ integration: 'fixture-db', active: 1 }])
  writeFileSync(join(folder, 'auth.json'), '{')
  assert.equal((await status('account'))?.label, 'fixture-db')
  assert.equal(await status('logout'), undefined)
})

test('moving a provider from SQLite to auth.json cannot establish a momentary sign-out', async t => {
  const dir = home(t, { '.local/share/opencode/auth.json': {} })
  const folder = join(dir, '.local/share/opencode')
  const owner = credentials(folder, [{ integration: 'fixture', active: 1 }], { wal: true, keepOpen: true })!
  t.after(() => owner.close())
  const status = identityStatusReaderFor({ id: 'opencode' }, { home: dir, env: {} })!
  assert.equal((await status('logout'))?.label, 'fixture')
  owner.exec('CREATE TABLE session (id TEXT)')
  // The first file read runs synchronously. Its post-worker check resumes after the writes below.
  const reading = status('logout')
  writeFileSync(join(folder, 'auth.json'), JSON.stringify({ fixture: {} }))
  owner.exec('DELETE FROM credential')
  assert.equal(await reading, undefined, 'the changed file makes this observation inconclusive')
  assert.equal((await status('logout'))?.label, 'fixture')
})

test('Cline is named by the account its provider in use signed in to', async (t) => {
  const providers = (lastUsedProvider: string) => ({
    version: 1,
    lastUsedProvider,
    modes: {},
    providers: {
      cline: {
        settings: {
          provider: 'cline',
          auth: {
            accessToken: 'token',
            metadata: { provider: 'cline', userInfo: { email: 'dev@example.com', name: 'Dev' } },
          },
        },
        updatedAt: '2026-09-09T00:00:00.000Z',
        tokenSource: 'oauth',
      },
      anthropic: {
        settings: { provider: 'anthropic', apiKey: 'key' },
        updatedAt: '2026-09-09T00:00:00.000Z',
        tokenSource: 'manual',
      },
    },
  })
  const signedIn = home(t, { '.cline/data/settings/providers.json': providers('cline') })
  assert.deepEqual(await read('cline', { home: signedIn, args: ['-y', 'cline@3.0.61', '--acp'] }), {
    kind: 'agent',
    label: 'dev@example.com',
    email: 'dev@example.com',
  })

  const onAKey = home(t, { '.cline/data/settings/providers.json': providers('anthropic') })
  assert.equal(await read('cline', { home: onAKey }), null, 'a provider on a bare key names nobody')

  const moved = home(t, { 'state/settings/providers.json': providers('cline') })
  const elsewhere = home(t, {})
  assert.equal((await read('cline', { home: elsewhere, args: ['--acp', '--data-dir', join(moved, 'state')] }))?.email, 'dev@example.com')
  assert.equal((await read('cline', { home: elsewhere, args: ['--acp', `--data-dir=${join(moved, 'state')}`] }))?.email, 'dev@example.com')
  assert.equal(await read('cline', { home: signedIn, args: ['--acp', '--config', '/elsewhere'] }), null, '--config alone is not guessed at')
})

test("Gemini CLI's environment fallback is its own, branch for branch — and GOOGLE_API_KEY alone chooses nothing", async (t) => {
  const empty = home(t, {})
  assert.equal((await read('gemini', { home: empty, env: { CLOUD_SHELL: 'true' } }))?.label, 'Google Cloud credentials')
  assert.equal((await read('gemini', { home: empty, env: { GEMINI_CLI_USE_COMPUTE_ADC: 'true' } }))?.label, 'Google Cloud credentials')
  // Gemini reads GOOGLE_API_KEY only inside a method already chosen; on its
  // own it chooses none, and no session opens (getAuthTypeFromEnv, 0.59.0).
  assert.equal(await read('gemini', { home: empty, env: { GOOGLE_API_KEY: 'k' } }), null)
})

test('a provider named on the row outranks the one Cline last used', async (t) => {
  const settings = {
    version: 1,
    lastUsedProvider: 'anthropic',
    modes: {},
    providers: {
      cline: { settings: { auth: { metadata: { userInfo: { email: 'dev@example.com' } } } } },
      anthropic: { settings: { apiKey: 'key' } },
    },
  }
  const dir = home(t, { '.cline/data/settings/providers.json': settings })
  assert.equal(await read('cline', { home: dir, args: ['--acp'] }), null, 'the key provider in use names nobody')
  assert.equal((await read('cline', { home: dir, args: ['--acp', '-P', 'cline'] }))?.email, 'dev@example.com')
  assert.equal((await read('cline', { home: dir, args: ['--acp', '--provider=cline'] }))?.email, 'dev@example.com')
})

test("an option given twice is its last value, every spelling alike — as Cline's own parser reads it", async (t) => {
  const email = { settings: { auth: { metadata: { userInfo: { email: 'dev@example.com' } } } } }
  const key = { settings: { apiKey: 'key' } }
  const root = home(t, {
    'named/settings/providers.json': { lastUsedProvider: 'cline', providers: { cline: email } },
    'keyed/settings/providers.json': { lastUsedProvider: 'anthropic', providers: { anthropic: key } },
    '.cline/data/settings/providers.json': { lastUsedProvider: 'anthropic', providers: { cline: email, anthropic: key } },
  })
  const cline = async (...args: string[]) => (await read('cline', { home: root, cwd: root, args: ['--acp', ...args] }))?.email ?? null
  assert.equal(await cline('--data-dir', 'keyed', '--data-dir', 'named'), 'dev@example.com')
  assert.equal(await cline('--data-dir', 'named', '--data-dir', 'keyed'), null)
  assert.equal(await cline('-P', 'anthropic', '--provider', 'cline'), 'dev@example.com')
  assert.equal(await cline('--provider', 'cline', '-P', 'anthropic'), null)
})

test('a relative --data-dir is relative to where Cline runs, not to the desk', async (t) => {
  const moved = home(t, {
    'state/settings/providers.json': {
      version: 1,
      lastUsedProvider: 'cline',
      modes: {},
      providers: { cline: { settings: { auth: { metadata: { userInfo: { email: 'dev@example.com' } } } } } },
    },
  })
  assert.equal((await read('cline', { home: home(t, {}), cwd: moved, args: ['--acp', '--data-dir', 'state'] }))?.email, 'dev@example.com')
})

test('devin reads identity from credentials.json (#355)', async (t) => {
  const dir = home(t, {
    '.devin/credentials.json': { email: 'dev@example.com' },
  })
  assert.deepEqual(await read('devin', { home: dir, env: {} }), {
    kind: 'agent',
    label: 'dev@example.com',
    email: 'dev@example.com',
  })
})

test('an agent the desk keeps no reader for gets none, and the observation stands', () => {
  assert.equal(identityReaderFor({ id: 'claude-code' }), undefined)
  assert.equal(identityReaderFor(undefined), undefined)
})

test('the first read of a live OpenCode database leaves the host free to serve other requests', async t => {
  const dir = home(t, {})
  const folder = join(dir, '.local/share/opencode')
  credentials(folder, [{ integration: 'provider', active: 1 }])
  const writer = new DatabaseSync(join(folder, 'opencode.db'))
  t.after(() => writer.close())
  writer.exec('PRAGMA journal_mode=WAL; UPDATE credential SET active = 1')
  let served = false
  setImmediate(() => { served = true })
  const [first, second] = await Promise.all([read('opencode', { home: dir, env: {} }), read('opencode', { home: dir, env: {} })])
  assert.equal(first?.label, 'provider')
  assert.deepEqual(second, first)
  assert.equal(served, true)
})
