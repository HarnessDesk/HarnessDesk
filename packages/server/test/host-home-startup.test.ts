import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { acquireDeskWriter } from '../src/goals/writer-lease.js'
import { Host } from '../src/host.js'
import { Logger } from '../src/log.js'
import { StateStore } from '../src/state.js'
import { tempDir } from './scratch.js'

const seedConversation = (file: string, cwd: string): void => {
  const db = new DatabaseSync(file)
  try {
    db.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE sessions(runtime TEXT NOT NULL,id TEXT NOT NULL,origin TEXT NOT NULL,title TEXT,preview TEXT,
        cwd TEXT NOT NULL,repo_root TEXT,created_at REAL,updated_at REAL,archived INTEGER DEFAULT 0,removed_at REAL,team_id TEXT,
        status TEXT DEFAULT '{"type":"notLoaded"}',git TEXT,body TEXT DEFAULT 'none',saved_at REAL,usage TEXT,
        source_path TEXT,source_mtime REAL,source_size INTEGER,last_opened_at REAL,body_bytes INTEGER DEFAULT 0,
        worktree_path TEXT,worktree_branch TEXT,worktree_state TEXT,last_completed_at REAL,last_completed_turn TEXT,
        PRIMARY KEY(runtime,id));
      CREATE TABLE repos(cwd TEXT PRIMARY KEY,repo_root TEXT,origin_url TEXT,worktree INTEGER,"exists" INTEGER,checked_at REAL,identity TEXT);
      CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);
      CREATE TABLE imports(runtime TEXT PRIMARY KEY,imported_at REAL,count INTEGER DEFAULT 0,last_scan_at REAL,state TEXT,error TEXT);
      CREATE TABLE turns(runtime TEXT,id TEXT,seq INTEGER);
      CREATE TABLE items(runtime TEXT,id TEXT,turn_id TEXT,position INTEGER,seq INTEGER);
      CREATE TABLE session_pins(runtime TEXT,id TEXT,position INTEGER,PRIMARY KEY(runtime,id));
      CREATE TABLE session_worktrees(runtime TEXT,id TEXT,path TEXT,branch TEXT,root TEXT,state TEXT,title TEXT,updated_at REAL,
        PRIMARY KEY(runtime,id));
      PRAGMA user_version = 9;`)
    db.prepare(`INSERT INTO sessions(runtime,id,origin,title,cwd,created_at,updated_at)
      VALUES ('example','draft','desk','Draft reply',?,1,1)`).run(cwd)
  } finally { db.close() }
}

// Model the earlier desk's version check before reading its saved conversation.
const readConversation = (file: string, supportedVersion: number): string => {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
    assert.equal(version, supportedVersion, 'the desk can read the conversation database schema')
    return String(db.prepare("SELECT title FROM sessions WHERE id='draft'").get()?.title)
  } finally { db.close() }
}

const launch = (root: string, desk: string, args: string[] = [], input?: string) =>
  spawnSync(process.execPath, [fileURLToPath(new URL('../src/bin.js', import.meta.url)),
    '--codex-binary', join(root, 'no-agent'), ...args], {
    cwd: root, encoding: 'utf8', timeout: 35_000, input,
    env: { PATH: process.env.PATH, HOME: root, SHELL: '/bin/false', HARNESSDESK_HOME: desk, HARNESSDESK_NO_UPDATE_CHECK: '1' },
  })

test('a refused launch leaves the running desk able to reopen its saved conversation', async () => {
  const root = tempDir('hd-host-startup-')
  const desk = join(root, 'desk-home')
  const repo = join(root, 'project')
  const checkout = join(root, 'checkout')
  mkdirSync(desk)
  const git = (...args: string[]) => execFileSync('git', ['-c', `core.hooksPath=${join(root, 'no-hooks')}`, ...args])
  git('init', '-q', repo)
  git('-C', repo, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com',
    '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Start', '--allow-empty')
  git('-C', repo, 'worktree', 'add', '-q', '--detach', checkout)
  const draft = join(checkout, 'draft.txt')
  writeFileSync(draft, 'Uncommitted draft')
  const file = join(desk, 'sessions.sqlite')
  seedConversation(file, checkout)
  const writer = await acquireDeskWriter(desk)
  try {
    const original = readFileSync(file)
    const entries = readdirSync(desk).sort()
    const refused = launch(root, desk)
    assert.ifError(refused.error)
    assert.equal(refused.status, 1, refused.stderr)
    assert.match(refused.stderr, /Another desk holds this state directory/)
    const after = readdirSync(desk).sort()
    assert.equal(readConversation(file, 9), 'Draft reply')
    assert.deepEqual(after, entries)
    assert.ok(readFileSync(file).equals(original), 'the conversation database retains its original bytes')
    assert.equal(readFileSync(draft, 'utf8'), 'Uncommitted draft')
  } finally { await writer.release() }

  const upgrade = await acquireDeskWriter(desk)
  try {
    const host = new Host({ state: new StateStore(join(desk, 'state.json')), deskWriter: upgrade,
      logger: new Logger('test', { console: false }), builtinAgents: root, catalogRefreshMs: 0 })
    try {
      await host.start()
      assert.equal(readConversation(file, 18), 'Draft reply')
      assert.equal(readFileSync(draft, 'utf8'), 'Uncommitted draft')
      assert.deepEqual(host.pendingApprovalEvents(), [])
      await assert.rejects(acquireDeskWriter(desk), /Another desk holds this state directory/)
    } finally { await host.dispose() }
  } finally { await upgrade.release() }
  assert.ok(!existsSync(join(desk, 'desk-writer.lock')))
})

test('a refused background launch leaves the running desk’s files and permissions alone', { skip: process.platform === 'win32' }, async () => {
  const root = tempDir('hd-host-startup-')
  const desk = join(root, 'desk-home')
  mkdirSync(desk)
  writeFileSync(join(root, 'index.html'), 'Test interface')
  const file = join(desk, 'sessions.sqlite')
  seedConversation(file, root)
  const writer = await acquireDeskWriter(desk)
  try {
    for (const options of [[], ['--unlock']]) {
      const mode = statSync(desk).mode
      const entries = readdirSync(desk).sort()
      const refused = launch(root, desk, ['start', '--ui', root, ...options], 'placeholder passphrase\n')
      assert.ifError(refused.error)
      assert.equal(refused.status, 1, refused.stderr)
      assert.match(refused.stderr, /already running or starting/)
      const after = readdirSync(desk).sort()
      assert.equal(readConversation(file, 9), 'Draft reply')
      assert.equal(statSync(desk).mode, mode)
      assert.deepEqual(after.filter(name => name !== 'managed-host.lock.sqlite'),
        entries.filter(name => name !== 'managed-host.lock.sqlite'))
      assert.equal(statSync(join(desk, 'managed-host.lock.sqlite')).size, 0)
    }
  } finally { await writer.release() }
})

test('the next launch can open a desk after startup fails', () => {
  const root = tempDir('hd-host-startup-')
  const desk = join(root, 'desk-home')
  mkdirSync(desk)
  const file = join(desk, 'sessions.sqlite')
  writeFileSync(file, 'Unreadable session database')
  const refused = launch(root, desk)
  assert.ifError(refused.error)
  assert.equal(refused.status, 1, refused.stderr)
  assert.match(refused.stderr, /not a database/)
  assert.ok(!existsSync(join(desk, 'desk-writer.lock')))

  writeFileSync(file, '')
  writeFileSync(join(desk, 'state.json'), '{"version":999}')
  const later = launch(root, desk)
  assert.ifError(later.error)
  assert.equal(later.status, 1, later.stderr)
  assert.match(later.stderr, /state\.json was written by a newer HarnessDesk/)
  assert.ok(!existsSync(join(desk, 'desk-writer.lock')))
})

test('a busy management lease protects the writer even when its PID looks free', { skip: process.platform === 'win32' }, () => {
  const desk = tempDir('hd-managed-writer-')
  const file = join(desk, 'desk-writer.lock')
  // Model the running owner's number being invisible to the new process.
  const owner = JSON.stringify({ version: 1, pid: 2147483647, token: 'running', startedAt: 1 })
  writeFileSync(file, owner)
  const identity = statSync(file).ino
  const managed = new DatabaseSync(join(desk, 'managed-host.lock.sqlite'))
  try {
    managed.exec('BEGIN EXCLUSIVE')
    const refused = launch(desk, desk, ['start'])
    assert.ifError(refused.error)
    assert.equal(refused.status, 1, refused.stderr)
    assert.match(refused.stderr, /already running or starting/)
    assert.equal(readFileSync(file, 'utf8'), owner)
    assert.equal(statSync(file).ino, identity)
  } finally { managed.close() }
})

test('start prints the recovery instructions for an older lock with a reused PID', { skip: process.platform === 'win32' }, () => {
  const desk = tempDir('hd-managed-unverified-')
  const file = join(desk, 'desk-writer.lock')
  const owner = JSON.stringify({ version: 1, pid: process.pid, token: 'old', startedAt: 1 })
  writeFileSync(file, owner)
  const refused = launch(desk, desk, ['start'])
  assert.ifError(refused.error)
  assert.equal(refused.status, 1, refused.stderr)
  assert.match(refused.stderr, /cannot be verified.*If you are sure no desk uses this directory.*desk-writer\.lock/)
  assert.equal(readFileSync(file, 'utf8'), owner)
})

test('one passphrase opens background storage, and a failed start releases the desk', { skip: process.platform === 'win32' }, () => {
  const root = tempDir('hd-host-startup-')
  const desk = join(root, 'desk-home')
  mkdirSync(desk)
  writeFileSync(join(root, 'index.html'), 'Test interface')
  // Stop before the tool gateway listens, after the child has received its key.
  writeFileSync(join(desk, 'state.json'), '{"version":999}')
  const start = (line: string) => launch(root, desk, ['start', '--ui', root, '--unlock'], `${line}\n`)
  const tooShort = start('short')
  assert.ifError(tooShort.error)
  assert.equal(tooShort.status, 1, tooShort.stderr)
  assert.match(tooShort.stderr, /at least 12 characters/)
  assert.ok(!existsSync(join(desk, 'desk-writer.lock')))
  assert.ok(!existsSync(join(desk, 'host-key.json')))

  const accepted = start('placeholder passphrase')
  assert.ifError(accepted.error)
  assert.equal(accepted.status, 1, accepted.stderr)
  assert.match(readFileSync(join(desk, 'logs', 'host.ndjson'), 'utf8'), /state\.json was written by a newer HarnessDesk/)
  const keyRecord = readFileSync(join(desk, 'host-key.json'), 'utf8')
  assert.ok(!existsSync(join(desk, 'desk-writer.lock')))

  const wrong = start('another placeholder passphrase')
  assert.ifError(wrong.error)
  assert.equal(wrong.status, 1, wrong.stderr)
  assert.match(wrong.stderr, /not the passphrase of this host/)
  assert.equal(readFileSync(join(desk, 'host-key.json'), 'utf8'), keyRecord)
  assert.ok(!existsSync(join(desk, 'desk-writer.lock')))
})
