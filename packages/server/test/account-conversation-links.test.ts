import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import { linkHome, AccountSlots } from '../src/accounts.js'
import { conversationFoldersNamed, type AgentLinks } from '../src/account-links.js'
import { FAKE_RUNTIME_ID } from './fixtures/fake-runtime.js'
import { tempDir } from './scratch.js'

/**
 * An agent writes down each conversation's file by the path it was opened
 * through, and for an added account that path goes through its folder of links.
 * Measured with the real CLI 0.173.0: with the folder gone every such
 * conversation is refused, with its one link back it opens.
 */

const RECORD = { database: 'state.sqlite', table: 'threads', column: 'rollout_path' }

const rig = (name = 'hd-links-') => {
  const root = tempDir(name)
  const primary = join(root, 'agent')
  mkdirSync(join(primary, 'sessions', '2026'), { recursive: true })
  mkdirSync(join(primary, 'archived_sessions'))
  mkdirSync(join(primary, 'skills'))
  writeFileSync(join(primary, 'sessions', '2026', 'one.jsonl'), 'one\n')
  writeFileSync(join(primary, 'archived_sessions', 'two.jsonl'), 'two\n')
  writeFileSync(join(primary, 'config.toml'), 'model = "x"\n')
  const links: AgentLinks = {
    home: primary, conversations: ['sessions', 'archived_sessions'], credentials: ['auth.json', '.credentials.json'], record: RECORD,
  }
  const file = join(root, 'accounts.json')
  const logged: { message: string; details: unknown }[] = []
  const open = () => new AccountSlots(file, (message, details) => logged.push({ message, details }), new Map([[FAKE_RUNTIME_ID, links]]))
  return { root, primary, links, file, logged, open, accounts: join(root, 'accounts') }
}

const id = (hex: string): string => `${FAKE_RUNTIME_ID}-${hex}`

/** The agent's record, in write-ahead mode as the real one is. */
const record = (path: string, paths: readonly string[], table = 'threads', column = 'rollout_path TEXT NOT NULL'): DatabaseSync => {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA journal_mode = WAL; CREATE TABLE ${table} (id TEXT PRIMARY KEY, ${column}, title TEXT)`)
  const insert = db.prepare(`INSERT INTO ${table} VALUES (?, ?, 'a title')`)
  db.exec('BEGIN')
  paths.forEach((entry, index) => insert.run(String(index), entry))
  db.exec('COMMIT')
  return db
}

test('removing an account keeps only the links its conversations are recorded through', () => {
  const { primary, accounts, open } = rig()
  const slots = open()
  const slot = slots.add(FAKE_RUNTIME_ID, primary, join(accounts, '..'))
  writeFileSync(join(slot.home, 'auth.json'), '{"token":"second"}')
  writeFileSync(join(slot.home, '.credentials.json'), '{"token":"tool"}')
  mkdirSync(join(slot.home, 'tmp', 'arg0'), { recursive: true })
  const conversation = join(slot.home, 'sessions', '2026', 'one.jsonl')
  const archived = join(slot.home, 'archived_sessions', 'two.jsonl')

  slots.remove(slot.id)

  assert.equal(readFileSync(conversation, 'utf8'), 'one\n', 'the recorded path still leads to the conversation')
  assert.equal(readFileSync(archived, 'utf8'), 'two\n', 'and so does an archived one')
  assert.deepEqual(readdirSync(slot.home).sort(), ['archived_sessions', 'sessions'], 'the sign-in and everything else is gone')
  assert.equal(readlinkSync(join(slot.home, 'sessions')), join(primary, 'sessions'))
})

test('a folder kept for its conversations is no account, and adding again works', () => {
  const { primary, accounts, open, root } = rig()
  const slots = open()
  const slot = slots.add(FAKE_RUNTIME_ID, primary, root)
  slots.remove(slot.id)
  for (const roster of [slots, open()]) {
    assert.deepEqual(roster.list(), [])
    assert.equal(roster.find(slot.id), null)
    assert.deepEqual(roster.pruneEmpty(FAKE_RUNTIME_ID), [])
    assert.deepEqual(roster.pruneDuplicates(FAKE_RUNTIME_ID, primary), [])
    roster.relink(FAKE_RUNTIME_ID, primary)
  }
  assert.deepEqual(readdirSync(join(accounts, slot.id)).sort(), ['archived_sessions', 'sessions'], 'a start leaves it as it is')
  const again = slots.add(FAKE_RUNTIME_ID, primary, root)
  assert.notEqual(again.home, slot.home, 'a new account never takes a kept folder')
  assert.equal(existsSync(join(again.home, 'config.toml')), true)
  assert.equal(slots.list().length, 1)
})

test('a duplicate dropped at the start keeps its conversations readable', () => {
  const { primary, root, open } = rig()
  const key = JSON.stringify({ OPENAI_API_KEY: 'fixture' })
  writeFileSync(join(primary, 'auth.json'), key)
  const slots = open()
  const slot = slots.add(FAKE_RUNTIME_ID, primary, root)
  writeFileSync(join(slot.home, 'auth.json'), key)
  assert.deepEqual(slots.pruneDuplicates(FAKE_RUNTIME_ID, primary), [slot.id])
  assert.equal(readFileSync(join(slot.home, 'sessions', '2026', 'one.jsonl'), 'utf8'), 'one\n')
  assert.equal(existsSync(join(slot.home, 'auth.json')), false)
})

test('an account nothing ever ran as is dropped whole', () => {
  const { primary, root, open } = rig()
  const slots = open()
  const slot = slots.add(FAKE_RUNTIME_ID, primary, root)
  slots.discard(slot)
  assert.equal(existsSync(slot.home), false)
  assert.deepEqual(slots.list(), [])
})

test('what is not a link stays when the account goes', () => {
  const { primary, root, open, logged } = rig()
  // Made by the agent in the account's own folder: conversations it archived
  // there, and the record of a newer version.
  const slots = open()
  const slot = slots.add(FAKE_RUNTIME_ID, primary, root)
  rmSync(join(slot.home, 'archived_sessions'))
  mkdirSync(join(slot.home, 'archived_sessions'))
  writeFileSync(join(slot.home, 'archived_sessions', 'mine.jsonl'), 'mine\n')
  writeFileSync(join(slot.home, 'state_9.sqlite'), 'newer')
  rmSync(join(slot.home, 'config.toml'))
  writeFileSync(join(slot.home, 'config.toml'), 'edited here\n')
  writeFileSync(join(slot.home, 'auth.json'), '{}')

  slots.remove(slot.id)

  assert.equal(readFileSync(join(slot.home, 'archived_sessions', 'mine.jsonl'), 'utf8'), 'mine\n')
  assert.equal(readFileSync(join(slot.home, 'state_9.sqlite'), 'utf8'), 'newer')
  assert.equal(readFileSync(join(slot.home, 'config.toml'), 'utf8'), 'edited here\n')
  assert.deepEqual(readdirSync(slot.home).sort(), ['archived_sessions', 'config.toml', 'sessions', 'state_9.sqlite'])
  assert.deepEqual(logged.find(entry => /not links/.test(entry.message))?.details,
    { home: slot.home, kept: ['archived_sessions', 'config.toml', 'state_9.sqlite'] })
})

test("a gateway account's own settings file goes with it", () => {
  const { primary, root, open } = rig()
  const slots = open()
  const slot = slots.add(FAKE_RUNTIME_ID, primary, root, { name: 'Acme', endpoint: 'https://gw.acme.dev', credentialRef: 'ref' })
  writeFileSync(join(slot.home, 'config.toml'), 'base_url = "http://127.0.0.1:1/token"\n')
  slots.remove(slot.id)
  assert.deepEqual(readdirSync(slot.home).sort(), ['archived_sessions', 'sessions'])
})

test('a start never replaces a real conversations folder, and shares one from the first', () => {
  const { primary, root } = rig()
  const slot = join(root, 'slot')
  const conversations = ['sessions', 'archived_sessions']
  mkdirSync(join(slot, 'archived_sessions'), { recursive: true })
  writeFileSync(join(slot, 'archived_sessions', 'mine.jsonl'), 'mine\n')
  linkHome(primary, slot, undefined, conversations)
  assert.equal(readFileSync(join(slot, 'archived_sessions', 'mine.jsonl'), 'utf8'), 'mine\n')
  assert.equal(readlinkSync(join(slot, 'sessions')), join(primary, 'sessions'))

  // Before the agent has archived anything there is no folder to link to, and
  // an account would make a private one.
  const fresh = join(root, 'fresh')
  mkdirSync(fresh)
  linkHome(fresh, join(root, 'other'), undefined, conversations)
  assert.equal(readlinkSync(join(root, 'other', 'archived_sessions')), join(fresh, 'archived_sessions'))
})

test('folders an older version removed are made again with only their conversation links', () => {
  const { primary, accounts, open, root } = rig()
  mkdirSync(accounts)
  const kept = open().add(FAKE_RUNTIME_ID, primary, root)
  const before = readdirSync(kept.home).sort()
  mkdirSync(join(accounts, id('bbbbbb')))
  const slots = open()
  const named = [id('aaaaaa'), id('bbbbbb'), String(kept.id), 'someone-else', id('xyz'), `../${id('cccccc')}`, '..', '']
  assert.deepEqual(slots.restoreConversations(FAKE_RUNTIME_ID, named), [id('aaaaaa')])
  assert.deepEqual(readdirSync(join(accounts, id('aaaaaa'))).sort(), ['archived_sessions', 'sessions'])
  assert.equal(readFileSync(join(accounts, id('aaaaaa'), 'sessions', '2026', 'one.jsonl'), 'utf8'), 'one\n')
  assert.deepEqual(readdirSync(join(accounts, id('bbbbbb'))), [], 'a folder that is there is left alone')
  assert.deepEqual(readdirSync(kept.home).sort(), before)
  assert.deepEqual(readdirSync(accounts).sort(), [id('aaaaaa'), id('bbbbbb'), String(kept.id)].sort())
  assert.deepEqual(slots.list().map(slot => slot.id), [kept.id], 'none of them is an account')
  assert.deepEqual(slots.restoreConversations(FAKE_RUNTIME_ID, named), [], 'and there is nothing to do twice')
})

test('nothing is made again on any doubt', () => {
  const nowhere = rig()
  assert.deepEqual(nowhere.open().restoreConversations(FAKE_RUNTIME_ID, [id('aaaaaa')]), [], 'no accounts folder')
  assert.equal(existsSync(nowhere.accounts), false)

  const elsewhere = rig()
  mkdirSync(join(elsewhere.root, 'other'))
  symlinkSync(join(elsewhere.root, 'other'), elsewhere.accounts)
  assert.deepEqual(elsewhere.open().restoreConversations(FAKE_RUNTIME_ID, [id('aaaaaa')]), [], 'an accounts folder that is a link')
  assert.deepEqual(readdirSync(join(elsewhere.root, 'other')), [])

  const empty = rig()
  mkdirSync(empty.accounts)
  rmSync(empty.primary, { recursive: true })
  assert.deepEqual(empty.open().restoreConversations(FAKE_RUNTIME_ID, [id('aaaaaa')]), [], 'no home to point at')
  assert.deepEqual(readdirSync(empty.accounts), [])

  const inside = rig()
  mkdirSync(inside.accounts)
  renameSync(inside.primary, join(inside.accounts, 'agent'))
  const slots = new AccountSlots(inside.file, undefined, new Map([[FAKE_RUNTIME_ID, { ...inside.links, home: join(inside.accounts, 'agent') }]]))
  assert.deepEqual(slots.restoreConversations(FAKE_RUNTIME_ID, [id('aaaaaa')]), [], "a home that is one of the desk's own folders")
})

test("the agent's record is read for this desk's folders and nothing is written beside it", async () => {
  const { primary, links, accounts } = rig()
  mkdirSync(accounts)
  const path = join(primary, RECORD.database)
  const db = record(path, [
    join(primary, 'sessions', '2026', 'one.jsonl'),
    join(accounts, id('aaaaaa'), 'sessions', '2026', 'a.jsonl'),
    join(accounts, id('aaaaaa'), 'sessions', '2025', 'b.jsonl'),
    join(accounts, id('bbbbbb'), 'archived_sessions', 'c.jsonl'),
    join(accounts, id('cccccc'), 'elsewhere', 'd.jsonl'),
    join(accounts, id('dddddd'), 'sessions'),
    join(accounts, 'another-eeeeee', 'sessions', 'e.jsonl'),
    join(accounts, id('ffffff'), '..', 'sessions', 'f.jsonl'),
    `${accounts}-other/${id('abcdef')}/sessions/g.jsonl`,
    `/elsewhere/accounts/${id('abcdef')}/sessions/h.jsonl`,
  ])
  const state = () => readdirSync(primary).filter(name => name.startsWith(RECORD.database)).map(name => {
    const { size, mtimeMs } = statSync(join(primary, name))
    return [name, size, mtimeMs]
  })
  const open = state()
  assert.equal(open.length, 3, 'read while its owner has it open')
  assert.deepEqual([...await conversationFoldersNamed(FAKE_RUNTIME_ID, links, accounts)].sort(), [id('aaaaaa'), id('bbbbbb')])
  assert.deepEqual(state(), open)
  db.close()
  const closed = state()
  assert.deepEqual([...await conversationFoldersNamed(FAKE_RUNTIME_ID, links, accounts)].sort(), [id('aaaaaa'), id('bbbbbb')])
  assert.deepEqual(state(), closed)
})

test('a record in another form names nothing', async () => {
  const named = async (make: (path: string, paths: string[]) => void): Promise<readonly string[]> => {
    const { primary, links, accounts } = rig()
    mkdirSync(accounts)
    make(join(primary, RECORD.database), [join(accounts, id('aaaaaa'), 'sessions', 'a.jsonl')])
    return conversationFoldersNamed(FAKE_RUNTIME_ID, links, accounts)
  }
  assert.deepEqual(await named((path, paths) => record(path, paths).close()), [id('aaaaaa')], 'the form we know')
  assert.deepEqual(await named(() => {}), [], 'no record')
  assert.deepEqual(await named(path => writeFileSync(path, 'not a database at all, only some text')), [])
  assert.deepEqual(await named((path, paths) => record(path, paths, 'conversations').close()), [], 'another table')
  assert.deepEqual(await named((path, paths) => record(path, paths, 'threads', 'rollout_file TEXT').close()), [], 'another column')
  assert.deepEqual(await named((path, paths) => record(path, paths, 'threads', 'rollout_path BLOB').close()), [], 'another type')
})

/* The real wiring, with the scripted agent and a home of its own. */
const REMOVE = `
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
const root = process.env.HD_STATE
const codexHome = join(root, 'codex')
mkdirSync(join(codexHome, 'sessions'), { recursive: true })
writeFileSync(join(codexHome, 'sessions', 'one.jsonl'), 'one\\n')
const gone = join(root, 'accounts', 'codex-abc123')
const db = new DatabaseSync(join(codexHome, 'state_5.sqlite'))
db.exec('PRAGMA journal_mode = WAL; CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL)')
db.prepare('INSERT INTO threads VALUES (?, ?)').run('one', join(gone, 'sessions', 'one.jsonl'))
db.close()
const { AccountSlots } = await import(process.env.HD_ACCOUNTS)
const extra = new AccountSlots(join(root, 'accounts.json')).add('codex', codexHome, root)
writeFileSync(join(extra.home, 'auth.json'), '{"OPENAI_API_KEY":"fixture"}')
const { createDefaultHost } = await import(process.env.HD_BOOTSTRAP)
const { host, extensions, pathReady } = createDefaultHost({
  stateDir: root, codexHome, codexBinaryPath: process.env.HD_NATIVE_FIXTURE, console: false, logLevel: 'error',
})
try {
  await pathReady
  await host.start()
  await host.call('runtime/account/remove', { runtime: extra.id })
  assert.equal(readFileSync(join(extra.home, 'sessions', 'one.jsonl'), 'utf8'), 'one\\n', 'a removed account keeps the way to its conversations')
  assert.deepEqual(readdirSync(extra.home).sort(), ['archived_sessions', 'sessions'])
  const until = Date.now() + 10_000
  while (!existsSync(join(gone, 'archived_sessions')) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(readFileSync(join(gone, 'sessions', 'one.jsonl'), 'utf8'), 'one\\n', 'the folder an older version removed is back')
  assert.deepEqual(readdirSync(gone).sort(), ['archived_sessions', 'sessions'])
  const ids = host.syncPayload().params.runtimes.map(info => info.id)
  assert.equal(ids.includes(extra.id) || ids.includes('codex-abc123'), false, 'neither is an account')
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'accounts.json'), 'utf8')).accounts, [])
} finally {
  await host.dispose()
  await extensions.dispose()
}
`

test('the desk keeps and restores the way to conversations of removed accounts', { timeout: 30_000 }, async () => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: tempDir('hd-links-home-'),
    HARNESSDESK_NO_UPDATE_CHECK: '1',
    HD_STATE: tempDir('hd-links-desk-'),
    HD_BOOTSTRAP: new URL('../src/bootstrap.js', import.meta.url).href,
    HD_ACCOUNTS: new URL('../src/accounts.js', import.meta.url).href,
    HD_NATIVE_FIXTURE: new URL('../../../adapter-codex/test/fixtures/fake-codex.mjs', import.meta.url).pathname,
  }
  delete env['SHELL']
  delete env['CODEX_HOME']
  const child = spawn(process.execPath, ['--input-type=module', '-e', REMOVE], { env, stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
  const code = await new Promise<number | null>(resolve => {
    const deadline = setTimeout(() => child.kill('SIGKILL'), 25_000)
    child.once('exit', value => { clearTimeout(deadline); resolve(value) })
  })
  assert.equal(code, 0, stderr)
})

test('a home that is itself a link is let go, and its conversations stay reachable', () => {
  const { primary, root, accounts, open } = rig()
  const slots = open()
  const slot = slots.add(FAKE_RUNTIME_ID, primary, root)
  const real = join(accounts, 'moved')
  renameSync(slot.home, real)
  symlinkSync(real, slot.home)
  slots.remove(slot.id)
  assert.equal(lstatSync(slot.home).isSymbolicLink(), false)
  assert.equal(readFileSync(join(slot.home, 'sessions', '2026', 'one.jsonl'), 'utf8'), 'one\n')
  assert.equal(existsSync(join(real, 'config.toml')), true, 'what it pointed at is not touched')
})
