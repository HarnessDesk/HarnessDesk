import assert from 'node:assert/strict'
import { test } from 'node:test'

import { approvalId, sessionId, type Approval, type ApprovalOption, type FileChange } from '@harnessdesk/protocol'

import { assessApproval } from '../src/phone-thread.js'

/** A card offers Allow only when it says all that will be done. What it does not say is decided at the computer, and Decline stays. */

const HOME = '/home/dev', CWD = '/home/dev/acme-api'
const allow: ApprovalOption = { id: 'allow', label: 'Yes', intent: 'approve' }
const forTool: ApprovalOption = { id: 'always', label: 'Yes, and stop asking this session', intent: 'approveAlways', grant: 'session-tool' }
const deny: ApprovalOption = { id: 'deny', label: 'No', intent: 'deny' }
const base = { id: approvalId('ask'), sessionId: sessionId('s'), requestedAt: 1, options: [allow, forTool, deny] }
const context = { home: HOME, seat: 'Agent A', hasSecret: (text: string) => /sk-[A-Za-z0-9]{10,}/.test(text) }
const card = (over: object, cwd: string | null = CWD) => assessApproval({ ...base, ...over } as unknown as Approval, cwd, context)!
type Card = ReturnType<typeof card>

const LINES = '@@ -1 +1 @@\n-const n = 1\n+const n = 2\n'
const edit = (path: string, over: Partial<FileChange> = {}): FileChange => ({ path, kind: { type: 'update' }, diff: LINES, ...over })
const write = (...changes: FileChange[]) => card({ type: 'fileChange', changes })
const asked = (...changes: FileChange[]) => card({ type: 'permission', summary: 'Edit', cwd: CWD, changes, options: [allow, deny] })
const run = (command: string, cwd?: string) => card({ type: 'command', command, actions: [], ...(cwd === undefined ? {} : { cwd }) })
const said = (one: Card): string[] => one.turn.command.split('\n')

const atDesk = (one: Card, name: string): void => {
  assert.deepEqual([one.readable, one.turn.allowAtDesk, one.turn.sessionGrant], [false, true, undefined], name)
  assert.equal(one.options.deny?.id, 'deny', `${name}: Decline stays`)
  assert.match(`${one.turn.command}\n${one.turn.why}`, /[Rr]eview (?:.{0,20} )?on the desk/, name)
}
const onCard = (one: Card, name: string): void => {
  assert.deepEqual([one.readable, one.turn.allowAtDesk], [true, undefined], name)
}

test('a request that leaves out its command, its files or its lines is decided at the computer', () => {
  atDesk(run('', CWD), 'no command')
  atDesk(run('  ', CWD), 'a blank command')
  atDesk(card({ type: 'command', command: '(unknown command)', unsaid: true, cwd: CWD, actions: [] }), 'a command the agent did not send')
  assert.doesNotMatch(run('', CWD).turn.command, /^\n/)
  atDesk(write(), 'no files')
  atDesk(write(edit('')), 'a file with no name')
  atDesk(card({ type: 'fileChange', changes: [edit('src/new.ts', { kind: { type: 'add' }, diff: '' })], unsaid: true }), 'a new file whose text did not come')
  assert.doesNotMatch(write().turn.title, /0 files/)
  for (const [name, one] of [
    ['an edit with no lines', edit('src/a.ts', { diff: '' })],
    ['a file that is no text', edit('logo.png', { diff: 'Binary files a/logo.png and b/logo.png differ\n' })],
    ['a heading and nothing under it', edit('src/a.ts', { diff: '@@ -1 +1 @@\n' })],
    ['only lines that stay', edit('src/a.ts', { diff: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n const n = 1\n run()\n' })],
    ['a blank line for a change', edit('src/a.ts', { diff: '\n' })],
    ['a move whose lines are left out', edit('src/a.ts', { kind: { type: 'update', movePath: 'src/b.ts' }, diff: '@@ -1 +1 @@\n' })],
    ['lines with no place in the file', edit('src/a.ts', { diff: '-const n = 1\n+const n = 2\n' })],
    ['more lines than its heading says', edit('src/a.ts', { diff: `${LINES}+run()\n` })],
  ] as const) {
    atDesk(write(one), name)
    atDesk(asked(one), `${name}, asked as a permission`)
    atDesk(asked(edit('src/b.ts'), one), `${name}, beside one that is whole`)
  }
})

test('lines this computer has and a card cannot show are not said to be missing', () => {
  const HERE = 'The desk has this change but can’t show it here. Review it on the desk.', SENT = 'The agent did not send every change to show here. Review it on the desk.'
  for (const [name, one, words] of [
    ['lines without a place in the file', write(edit('src/a.ts', { diff: '-a\n+b\n' })), HERE],
    ['the same, asked as a permission', asked(edit('src/a.ts', { diff: '-a\n+b\n' })), HERE],
    ['a file that is no text', write(edit('a.png', { diff: 'Binary files a/a.png and b/a.png differ' })), HERE],
    ['no lines at all', asked(edit('src/a.ts', { diff: '' })), SENT],
    ['a heading and nothing under it', write(edit('src/a.ts', { diff: '@@ -1 +1 @@' })), SENT],
    ['only lines that stay', write(edit('src/a.ts', { diff: '@@ -1 +1 @@\n x\n' })), SENT],
    ['a change of mode', write(edit('run.sh', { diff: 'old mode 100644\nnew mode 100755\n' })), HERE],
    ['one of each', asked(edit('src/a.ts', { diff: '-a\n+b\n' }), edit('src/b.ts', { diff: '' })), SENT],
  ] as const) {
    atDesk(one, name)
    assert.equal(said(one).at(-1), words, name)
  }
  const bare = card({ type: 'permission', summary: 'Edit a file', cwd: CWD, unsaid: true, options: [allow, deny] })
  atDesk(bare, 'an edit of no file')
  assert.deepEqual(said(bare), ['Edit a file', 'The agent did not say which files. Review it on the desk.'])
  const deploy = card({ type: 'permission', summary: 'Run the deploy script', cwd: CWD, unsaid: 'command', options: [allow, deny] })
  atDesk(deploy, 'a command that is only described')
  assert.deepEqual(said(deploy), ['Run the deploy script', 'The agent did not say which command. Review it on the desk.'])
})

test('a change that says all it does without lines may be allowed as before', () => {
  onCard(write(edit('src/empty.ts', { kind: { type: 'add' }, diff: '' })), 'a new empty file')
  onCard(asked(edit(`${CWD}/src/old.ts`, { kind: { type: 'delete' }, diff: '' })), 'a deletion')
  assert.deepEqual(said(asked(edit(`${CWD}/src/old.ts`, { kind: { type: 'delete' }, diff: '' }))).slice(1), ['delete src/old.ts'])
  onCard(write(edit('src/a.ts')), 'an edit')
  onCard(write(edit('src/a.ts', { diff: '@@ -1,2 +1,2 @@\n--- note\n+-- note 2\n x\n\\ No newline at end of file\n' })), 'lines that begin as a heading does')
  onCard(write(edit('src/new.ts', { kind: { type: 'add' }, diff: 'one\ntwo' })), 'a new file')
})

test('a move says both its ends', () => {
  const move = (to: string, over: Partial<FileChange> = {}, from = 'src/foo.ts') => edit(from, { kind: { type: 'update', movePath: to }, ...over })
  assert.deepEqual(said(write(move('other.ts'))), ['edit src/foo.ts and move it to other.ts'])
  assert.deepEqual(said(write(move('other.ts', { diff: '' }))), ['move src/foo.ts to other.ts'])
  assert.deepEqual(said(write(move(`${CWD}/lib/foo.ts`, { diff: '' }, `${CWD}/src/foo.ts`))), ['move src/foo.ts to lib/foo.ts'])
  assert.deepEqual(said(write(move('/etc/foo.ts', { diff: '' }))), ['move src/foo.ts to /etc/foo.ts'])
  // An agent can say the new name once more where the lines go.
  onCard(write(move('other.ts', { diff: '\n\nMoved to: other.ts' })), 'a move with its new name under it')
  onCard(write(move('other.ts', { diff: `${LINES}\n\nMoved to: other.ts` })), 'an edit with its new name under it')
  atDesk(write(move('other.ts', { diff: 'Binary files a/x and b/x differ\nMoved to: other.ts' })), 'a move of a file that is no text')
  assert.deepEqual(said(asked(move(`${HOME}/other/foo.ts`))).slice(1), ['edit src/foo.ts and move it to ~/other/foo.ts'])
  for (const one of [write(move('other.ts')), write(move('other.ts', { diff: '' })), write(move('/etc/foo.ts')), asked(move(`${HOME}/other/foo.ts`))]) onCard(one, one.turn.command)
  assert.equal(write(move('/etc/foo.ts')).turn.highRisk, true)
  // A notification says the first name alone, so it opens the card.
  assert.equal(write(edit('src/foo.ts')).notice, true)
  assert.equal(write(move('other.ts')).notice, false)
})

test('a path that cannot be shown whole takes Allow away, whichever end it is', () => {
  const key = '9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a3928'
  for (const path of [`src/${key}.ts`, `${CWD}/${key}/a.ts`, `/srv/${key}/a.ts`, `/Volumes/dev/a.ts`, 'src/a\u202Ets.ts', 'src/a\nb.ts', `${'a/'.repeat(150)}b.ts`]) {
    atDesk(write(edit(path)), JSON.stringify(path.slice(0, 40)))
    atDesk(write(edit('src/a.ts', { kind: { type: 'update', movePath: path } })), `to ${JSON.stringify(path.slice(0, 40))}`)
    atDesk(asked(edit(path)), `asked: ${JSON.stringify(path.slice(0, 40))}`)
    assert.doesNotMatch(write(edit(path)).turn.command, new RegExp(`${key}|/Volumes/dev`))
  }
  // Every file is named, or the request is decided where they are.
  const many = (count: number) => write(...Array.from({ length: count }, (_, at) => edit(`src/${at}.ts`)))
  onCard(many(12), 'as many as a card names')
  assert.equal(said(many(12)).at(-1), 'edit src/11.ts')
  atDesk(many(13), 'more than a card names')
  assert.ok(said(many(13)).includes('and 1 more'))
})

test('ordinary names of files are shown whole', () => {
  for (const path of ['app/[id]/page.tsx', 'app/(shop)/cart/page.tsx', 'icon@2x.png', 'docs/2026-12-29-orders.md', 'packages/@acme/ui/index.ts', 'src/a b.ts', 'src/été.ts', 'test/__snapshots__/orders.test.ts.snap', '.github/workflows/ci.yml',
    'src/components/VeryLongComponentNameForOrders/VeryLongComponentNameForOrders.module.css', 'migrations/20261229101112_add_orders.sql', 'src/$lib/index.ts', "src/it's.ts", 'src/token.ts', 'src/a+b=c.ts']) {
    const one = write(edit(path))
    assert.deepEqual([said(one)[0], one.readable], [`edit ${path}`, true], path)
  }
})

test('a command in another folder names that folder, and is read from the session’s own project', () => {
  for (const [folder, named] of [['/tmp/other', '/tmp/other'], [`${HOME}/other`, '~/other'], [`${HOME}/acme-api-2`, '~/acme-api-2'], [HOME, '~']] as const) {
    const one = run('pnpm test', folder)
    assert.deepEqual(said(one), ['pnpm test', `Folder: ${named}`], folder)
    assert.deepEqual([one.readable, one.turn.highRisk, one.turn.caution, one.turn.sessionGrant, one.notice], [true, true, true, undefined, false], folder)
  }
  // The same words, asked as a permission.
  const permission = (cwd?: string) => card({ type: 'permission', asks: 'command', summary: 'pnpm test', command: 'pnpm test', ...(cwd ? { cwd } : {}) })
  assert.deepEqual(said(permission('/tmp/other')), ['pnpm test', 'Folder: /tmp/other'])
  assert.deepEqual([permission('/tmp/other').turn.highRisk, permission('/tmp/other').turn.caution], [true, true])
  assert.deepEqual(said(permission(CWD)), ['pnpm test'])
  // In the project's own folder nothing changes, however it is written.
  for (const folder of [CWD, `${CWD}/`, `${CWD}/packages/..`, '.']) {
    const one = run('pnpm test', folder)
    assert.deepEqual([said(one), one.turn.highRisk, one.turn.caution, one.notice], [['pnpm test'], false, false, true], folder)
  }
  assert.deepEqual(said(card({ type: 'command', command: 'pnpm test', actions: [], cwd: '/private/tmp/acme' }, '/tmp/acme')), ['pnpm test'], 'one folder by its two names on a Mac')
  // A folder of the project is named, and stays one tap on its card.
  const below = run('pnpm test', `${CWD}/packages/web`)
  assert.deepEqual([said(below), below.turn.highRisk, below.turn.caution, below.notice], [['pnpm test', 'Folder: ./packages/web'], false, false, false])
  assert.deepEqual(said(run('pnpm test', 'packages/web')), said(below), 'said from the session’s folder')
  assert.deepEqual(said(run('pnpm test', '../other')), ['pnpm test', 'Folder: ~/other'])
  // What a folder is known for counts for what runs there.
  assert.equal(run('cat config', `${CWD}/.aws`).turn.highRisk, true)
  assert.equal(run('cat config', `${CWD}/.aws`).turn.caution, true)
  // A path is said from the folder it runs in.
  assert.deepEqual(said(run(`cat ${CWD}/a.ts`, `${CWD}/packages/web`)), ['cat ~/acme-api/a.ts', 'Folder: ./packages/web'])
})

test('a command’s paths are shortened only where they are in its folder', () => {
  // `subdir` in a path is no folder it runs in: `mv ./a.ts b.ts` would be another file.
  assert.deepEqual(said(run('mv subdir/a.ts b.ts', 'subdir')), ['mv subdir/a.ts b.ts', 'Folder: ./subdir'])
  assert.deepEqual(said(run('mv ../a.ts b.ts', '..')), ['mv ../a.ts b.ts', 'Folder: ~'])
  for (const [command, shown] of [
    ['mv /app/a.ts b.ts', 'mv ./a.ts b.ts'], ['mv "/app/a.ts" --to=/app/b.ts', 'mv "./a.ts" --to=./b.ts'],
    ['mv /srv/app/a.ts b.ts', 'mv /srv/app/a.ts b.ts'], ['mv src/app/a.ts b.ts', 'mv src/app/a.ts b.ts'], ['rm -rf ~/app/a', 'rm -rf ~/app/a'],
    ['rm -rf $ROOT/app/a', 'rm -rf $ROOT/app/a'], ['rm -rf ${ROOT}/app/a', 'rm -rf ${ROOT}/app/a'], ['rm -rf "$ROOT"/app/a', 'rm -rf "$ROOT"/app/a'], ['rm -rf */app/a', 'rm -rf */app/a'],
  ] as const) assert.equal(said(card({ type: 'command', command, actions: [], cwd: '/app' }, '/app'))[0], shown)
})

test('a command that does not say where it runs, or in a folder that cannot be shown, is decided at the computer', () => {
  atDesk(run('pnpm test', ''), 'no folder')
  atDesk(run('pnpm test', '/srv/9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a3928'), 'a folder that may be a secret')
  atDesk(card({ type: 'permission', asks: 'command', summary: 'pnpm test', command: 'pnpm test' }), 'none, asked as a permission')
})

test('a request for more permission says each place, read or write, and how long it holds', () => {
  const turn: ApprovalOption = { ...allow, lasts: 'turn' }
  const wider = (over: object) => card({ type: 'permission', summary: 'The tests write outside the project.', options: [turn, deny], ...over })
  const access = [{ path: `${HOME}/notes`, may: 'read' }, { path: `${HOME}/notes`, may: 'write' }, { path: '/opt/tools', may: 'read' }, { path: `${CWD}/out`, may: 'write' }, { path: '/etc', may: 'none' }]
  const filesystem = [`${HOME}/notes`, '/opt/tools', `${CWD}/out`, '/etc']
  const one = wider({ filesystem, access, network: ['Network access'] })
  assert.deepEqual(said(one), ['The tests write outside the project.', 'Read and write: ~/notes', 'Read: /opt/tools', 'Write: ./out', 'No access: /etc', 'Network access', 'Until this turn ends'])
  onCard(one, 'all of it is on the card')
  assert.equal(one.turn.highRisk, true)
  const until = (lasts: ApprovalOption['lasts']) => said(wider({ network: ['Network access'], options: [{ ...allow, lasts }, deny] })).at(-1)
  assert.deepEqual([until('conversation'), until('project')], ['For the whole conversation', 'For this project from now on'])
  // A place with no word of what may be done there, and a part the desk could not read.
  atDesk(wider({ filesystem: ['/opt/tools'] }), 'neither read nor write')
  atDesk(wider({ filesystem, access: access.slice(0, 3) }), 'one of several says neither')
  atDesk(wider({ filesystem: ['/opt/tools'], access: [{ path: '/opt/tools', may: 'read' }], extraGrants: [{ label: 'Additional permissions', value: '{}' }] }), 'a part that was not read')
})

test('a sentence that ends in the same place does not take away what may be done there', () => {
  const wider = (may: readonly string[], over: object = {}) => card({ type: 'permission', summary: 'Access /opt/tools', filesystem: ['/opt/tools'], access: may.map(one => ({ path: '/opt/tools', may: one })), options: [allow, deny], ...over })
  assert.deepEqual(said(wider(['read'])), ['Access /opt/tools', 'Read: /opt/tools'])
  assert.deepEqual(said(wider(['write'])), ['Access /opt/tools', 'Write: /opt/tools'])
  assert.deepEqual(said(wider(['read', 'write'])), ['Access /opt/tools', 'Read and write: /opt/tools'])
  const facts = (label: string, summary = 'Access /opt/tools', value = '/opt/tools') => said(card({ type: 'permission', summary, facts: [{ label, value }], options: [allow, deny] }))
  // A fact that says what is done with it stays. One that is only the place, or its address, is not said twice.
  assert.deepEqual(facts('Delete'), ['Access /opt/tools', 'Delete: /opt/tools'])
  assert.deepEqual(said(card({ type: 'permission', summary: 'Access /opt/tools', cwd: '/opt/tools', options: [allow, deny] })), ['Access /opt/tools', 'Folder: /opt/tools'])
  for (const label of ['File', 'File 1', 'Path', 'File path']) assert.deepEqual(facts(label), ['Access /opt/tools'], label)
  assert.deepEqual(facts('Address', 'Fetch https://example.com/a', 'https://example.com/a'), ['Fetch https://example.com/a'])
})

test('a file change that also opens a folder for writing says so', () => {
  const one = card({ type: 'fileChange', changes: [edit('src/a.ts')], grantRoot: `${HOME}/other` })
  assert.deepEqual(said(one), ['edit src/a.ts', 'and write anywhere in ~/other for this session'])
  assert.deepEqual([one.readable, one.turn.highRisk], [true, true])
  atDesk(card({ type: 'fileChange', changes: [edit('src/a.ts')], grantRoot: '/Volumes/dev' }), 'a folder that cannot be shown')
})

test('a server’s tool is allowed from a card that says all it is given', () => {
  const tool = (facts: readonly object[], over: object = {}) => card({ type: 'permission', summary: 'tracker__save_issue', cwd: CWD, facts, options: [allow, deny], ...over })
  const steps = (count: number) => Array.from({ length: count }, (_, at) => ({ label: `Step ${at + 1}`, value: `do ${at + 1}` }))
  const plain = tool([{ label: 'Title', value: 'Fix the cart' }, { label: 'Priority', value: '2' }, { label: 'Notify', value: 'false' }])
  onCard(plain, 'three short inputs')
  assert.deepEqual(said(plain), ['tracker__save_issue', 'Title: Fix the cart', 'Priority: 2', 'Notify: false'])
  const parts = tool([{ label: 'Filter', value: `{"state":"open","file":"${CWD}/src/a.ts"}` }, { label: 'Assignee', value: '(none)' }, { label: 'Page token', value: '(empty)' }])
  onCard(parts, 'an object, and two that are empty')
  assert.deepEqual(said(parts), ['tracker__save_issue', 'Filter: {"state":"open","file":"./src/a.ts"}', 'Assignee: (none)', 'Page token: (empty)'])
  onCard(tool(steps(12)), 'twelve inputs')

  const many = tool([...steps(12), { label: 'Also', value: '3 more inputs are not shown here', full: 'Step 13: a\nStep 14: b\nStep 15: c' }])
  atDesk(many, 'fifteen inputs')
  assert.deepEqual(said(many).slice(-3), ['Step 12: do 12', 'Also: 3 more inputs are not shown here', '(cut short: review it on the desk)'])
  const long = 'word '.repeat(300).trim(), cut = tool([{ label: 'Body', value: `${long.slice(0, 500)}…`, full: long }])
  atDesk(cut, 'a long value')
  assert.deepEqual(said(cut).slice(1), [`Body: ${long.slice(0, 500)}…`, '(cut short: review it on the desk)'])
  // A key that begins before the cut and ends behind it is read whole before a part of it could be shown.
  const key = `sk-${'a1B2'.repeat(6)}`, over = `${'word '.repeat(98)}${key} and more`
  const split = tool([{ label: 'Body', value: `${over.slice(0, 500)}…`, full: over }])
  atDesk(split, 'a key across the cut')
  assert.doesNotMatch(split.turn.command, /sk-/)

  const left = tool([{ label: 'Body', value: '[Payload omitted due to length]' }], { unsaid: 'input' })
  atDesk(left, 'a part the agent left out')
  assert.match(left.turn.command, /\nThe agent left out a part of what it asks\. Review it on the desk\.$/)
  // What an agent sends in words of its own is said whole, or decided on the desk.
  const reason = (text: string) => card({ type: 'permission', summary: 'save_issue(title: Fix the cart)', reason: text, options: [allow, deny] })
  onCard(reason(long.slice(0, 480)), 'a long reason')
  assert.equal(reason(long.slice(0, 480)).turn.why, long.slice(0, 480).trim())
  atDesk(reason(long), 'a reason that is cut')
})

test('what a tool is given under a secret’s name is not shown', () => {
  const tool = (label: string, value: string) => card({ type: 'permission', summary: 'tracker__save_issue', facts: [{ label, value }], options: [allow, deny] })
  for (const [label, given] of [
    ['Auth', { user: 'jane', password: 'kite-blue' }], ['Options', { db: { pass: 'kite-blue' } }], ['Headers', { 'x-api-key': 'kite-blue' }], ['Data', { secret: ['kite-blue'] }], ['Data', { credentials: { value: 'kite-blue' } }],
    ['Env', [{ name: 'API_KEY', value: 'kite-blue' }]], ['Headers', [{ value: 'kite-blue', key: 'Authorization' }]], ['Data', { pwd: 'kite-blue' }], ['Data', { sessionCookies: ['kite-blue'] }], ['Data', { 'a"password': 'kite-blue' }],
  ] as const) {
    const one = tool(label, JSON.stringify(given))
    atDesk(one, JSON.stringify(given))
    assert.doesNotMatch(one.turn.command, /kite|blue/, JSON.stringify(given))
  }
  atDesk(tool('Pwd', 'kite-blue'), 'a plain value')
  assert.doesNotMatch(tool('Pwd', 'kite-blue').turn.command, /kite/)
  for (const given of [{ labels: ['token', 'password'] }, { maxTokens: 4096 }, { pin: true }, [{ name: 'Fix the token page', id: 4 }], [{ name: 'colour', value: 'blue' }]]) onCard(tool('Data', JSON.stringify(given)), JSON.stringify(given))
})

test('a value of more than one line is read on one, exactly', () => {
  const tool = (value: string, over: object = {}, cwd: string | null = CWD) => card({ type: 'permission', summary: 'Save an issue', facts: [{ label: 'Body', value }], options: [allow, deny], ...over }, cwd)
  for (const [value, shown] of [
    ['First line\nSecond line', String.raw`"First line\nSecond line"`], ['First\r\n\tSecond', String.raw`"First\r\n\tSecond"`], ['a.ts"\nNetwork: none', String.raw`"a.ts\"\nNetwork: none"`],
    ['"First" line', String.raw`"\"First\" line"`], [String.raw`First\nline`, String.raw`"First\\nline"`], ['The "first" line', 'The "first" line'],
    [`See ${HOME}/notes.md\n${CWD}/src/a.ts`, String.raw`"See ~/notes.md\n./src/a.ts"`],
    // An object is JSON already, and a path of Windows is one line.
    [String.raw`{"body":"First\nSecond"}`, String.raw`{"body":"First\nSecond"}`], [String.raw`C:\work\new.txt`, String.raw`C:\work\new.txt`],
    // The spaces around it are a part of it.
    ['    first\n    second', String.raw`"    first\n    second"`], ['first\n    second\n', String.raw`"first\n    second\n"`], ['  first ', '"  first "'], ['[x] done ', '"[x] done "'], ['[x] done', '[x] done'],
    ['## Steps\n\n1. Open the cart\n2. Press **Pay**\n\n```ts\nconst n = 1\n```\nSee https://example.com/issues/12.', String.raw`"## Steps\n\n1. Open the cart\n2. Press **Pay**\n\n${'```'}ts\nconst n = 1\n${'```'}\nSee https://example.com/issues/12."`],
  ] as const) {
    onCard(tool(value), value)
    assert.deepEqual(said(tool(value)), ['Save an issue', `Body: ${shown}`])
  }
  // What else nobody sees in it is shown by its number, and a long one is cut.
  for (const value of ['First\rSecond', 'First\u200b\nSecond', 'First\u2028Second\nThird']) {
    atDesk(tool(value), JSON.stringify(value))
    assert.match(tool(value).turn.command, /\u2039U\+/)
  }
  const long = 'word word\n'.repeat(80), cut = tool(`${long.slice(0, 500)}…`, { facts: [{ label: 'Body', value: `${long.slice(0, 500)}…`, full: long }] })
  atDesk(cut, 'a long one')
  assert.match(cut.turn.command, /\nBody: "word word\\nword word\\n.*…\n\(cut short: review it on the desk\)$/)
  assert.equal(cut.turn.command.split('\n').length, 3)
  // A sentence of two lines is still two sentences, and beside a change a value reads as it does here.
  atDesk(tool('First', { summary: 'Save an issue\nBody: Second' }), 'a sentence')
  const beside = card({ type: 'permission', summary: 'Edit src/a.ts', cwd: CWD, changes: [edit(`${CWD}/src/a.ts`)], facts: [{ label: 'File', value: `${CWD}/src/a.ts` }, { label: 'Note', value: 'First\nSecond' }], options: [allow, deny] })
  onCard(beside, 'beside a change')
  assert.deepEqual(said(beside), ['Edit src/a.ts', 'edit src/a.ts', String.raw`Note: "First\nSecond"`])
})

test('a secret on any line of a value is not shown', () => {
  const key = `ghp_${'aB3dE5fG7h'.repeat(4).slice(0, 36)}`
  for (const value of [
    `First\n${key}`, `First...\n${key}`, `First\t${key}`, JSON.stringify({ body: `First\n${key}` }), String.raw`First\n${key}`, `First\u200b\n${key}`,
    'A=1\nDB_PASSWORD=kite-blue', 'name: x\npassword: kite-blue', 'name: x\npassword:\n  kite-blue', JSON.stringify({ a: 1, password: 'kite-blue' }, null, 2), JSON.stringify({ a: 1, password : 'kite-blue' }, null, 2).replace('":', '" :'),
    JSON.stringify({ body: 'A=1\nDB_PASSWORD=kite-blue' }), 'First\nsk-abcdefghijklmnop', 'Authorization: Bearer\n kite-blue-kite-blue',
    // Under a name of an input's own, on a line of its own.
    'First\nPIN: kite-blue', 'Notes:\nPIN: kite-blue', 'Notes:\n\n  pwd: kite-blue', 'pwd: kite-blue\nSecond', 'First\n- cookie=kite-blue; a=b\nSecond', 'First\n"passcode" : "kite-blue"', 'First\nsessionCookie:\n  kite-blue', JSON.stringify({ body: 'First\nPIN: kite-blue' }), 'First\r\n  export JWT=kite-blue',
  ]) for (const facts of [[{ label: 'Body', value }], [{ label: 'Body', value: `${value.slice(0, 500)}…`, full: `${value}\n${'word '.repeat(120)}` }]]) {
    const one = card({ type: 'permission', summary: 'Save an issue', facts, options: [allow, deny] })
    atDesk(one, JSON.stringify(facts))
    assert.doesNotMatch(one.turn.command, /kite|ghp_|aB3d|sk-/, JSON.stringify(facts))
  }
})

test('a secret under a name is hidden in a tool’s command, and in a value with more that is not shown', () => {
  const tool = (facts: readonly object[], over: object = {}) => card({ type: 'permission', summary: 'tracker__save_issue', cwd: CWD, facts, options: [allow, deny], ...over })
  for (const [name, one] of [
    ['an object named command', tool([{ label: 'Command', value: JSON.stringify({ sessionCookies: ['kite-blue'] }) }])],
    ['a list named command', tool([{ label: 'Command', value: JSON.stringify([{ name: 'API_KEY', value: 'kite-blue' }]) }])],
    ['a command beside a change', tool([{ label: 'File', value: `${CWD}/src/a.ts` }, { label: 'Command', value: JSON.stringify({ pwd: 'kite-blue' }) }], { changes: [edit(`${CWD}/src/a.ts`)] })],
    ['a value that says it goes on', tool([{ label: 'Data', value: JSON.stringify({ pwd: 'kite-blue', description: 'Wait...' }) }])],
    ['one with a space before it', tool([{ label: 'Data', value: ` ${JSON.stringify({ pwd: 'kite-blue' })}` }])],
    ['a list written with spaces', tool([{ label: 'Env', value: '[{"name": "API_KEY", "value": "kite-blue"}]' }])],
    ['a name with a space after it', tool([{ label: 'Data', value: '{"pwd" : "kite-blue"}' }])],
  ] as const) {
    atDesk(one, name)
    assert.doesNotMatch(one.turn.command, /kite|blue/, name)
  }
  onCard(tool([{ label: 'Command', value: '[ -f a.ts ] && npm test' }]), 'a command that begins like a list')
  // One the desk's card cuts is read past the cut first, and shown as far as there.
  const long = (text: string) => tool([{ label: 'Command', value: `${text.slice(0, 500)}…`, full: text }]), key = `ghp_${'aB3dE5fG7h'.repeat(4).slice(0, 36)}`
  for (const text of [`${'echo word '.repeat(49)}${key} ${'word '.repeat(60)}`, `${'echo word '.repeat(48)}TOKEN=kite-blue-orbit-${'moon-'.repeat(40)}`]) {
    atDesk(long(text), text)
    assert.doesNotMatch(long(text).turn.command, /ghp_|aB3d|kite/, text)
  }
  // Also with spaces before it, beside a change to a file, and where the name of a value comes after it.
  const cut = (label: string, value: string, full: string) => ({ label, value: `${value.slice(0, 500)}…`, full }), note = `${' '.repeat(8)}${'word '.repeat(96)}${key}`
  const late = JSON.stringify([{ value: 'kite-blue', description: 'word '.repeat(410), name: 'API_KEY' }])
  for (const [name, one] of [
    ['spaces before a command', tool([cut('Command', `echo ${key}`, `${' '.repeat(1985)}echo ${key}${' word'.repeat(200)}`)])],
    ['a note beside a change', tool([{ label: 'File', value: `${CWD}/src/a.ts` }, cut('Note', note, `${note} ${'word '.repeat(60)}`)], { changes: [edit(`${CWD}/src/a.ts`)] })],
    ['a name after its value, in a command', tool([cut('Command', late, late)])],
    ['a name after its value', tool([cut('Env', late, late)])],
  ] as const) {
    atDesk(one, name)
    assert.doesNotMatch(one.turn.command, /ghp_|aB3d|kite/, name)
  }
  // The break before a name counts, and spaces before "(none)" do not make a cut value an empty one.
  const pin = `\nPIN: 481516${' word'.repeat(150)}`, blank = `${' '.repeat(500)}(none)`
  for (const one of [tool([cut('Prompt', pin.trim(), pin)]), tool([{ label: 'File', value: `${CWD}/src/a.ts` }, cut('Prompt', pin.trim(), pin)], { changes: [edit(`${CWD}/src/a.ts`)] })]) {
    atDesk(one, 'a name after a break')
    assert.doesNotMatch(one.turn.command, /481516/)
  }
  atDesk(tool([{ label: 'Prompt', value: '…', full: blank }], { summary: 'Save an issue' }), 'spaces, then (none)')
  const listed = JSON.stringify({ message: ' word'.repeat(810) })
  assert.ok(tool([cut('Prompt', listed, listed)]).turn.command.length > 500)
  const plain = long('echo word '.repeat(300))
  atDesk(plain, 'a long command')
  assert.deepEqual(said(plain), ['tracker__save_issue', `${'echo word '.repeat(50)}…`, '(cut short: review it on the desk)'])
  // Prose, and words a program has of them, name none.
  for (const value of ['Fix the cookies\nThe banner stays: it is asked for', 'pin: true\ncookies: null\nNext']) onCard(tool([{ label: 'Body', value }]), value)
})

test('a command that asks for more says what for, and where it runs', () => {
  const more = [{ label: 'Command', value: 'pnpm test' }, { label: 'Sandbox permissions', value: 'require_escalated' }, { label: 'Workdir', value: 'packages/web' }]
  const one = (over: object = {}) => card({ type: 'permission', summary: 'Bash', cwd: `${CWD}/packages/web`, facts: more, options: [allow, deny], ...over })
  onCard(one(), 'all of it is said')
  assert.deepEqual([...said(one())].sort(), ['Bash', 'Folder: ./packages/web', 'Sandbox permissions: require_escalated', 'Workdir: packages/web', 'pnpm test'])
  assert.equal(one().turn.highRisk, true)
  atDesk(one({ unsaid: 'input', cwd: undefined }), 'a folder nobody can place')
})

test('a command that carries a mark of a part left out is decided at the computer, with what there is of it', () => {
  const one = card({ type: 'permission', asks: 'command', summary: 'Run it', command: 'npm test [output omitted]', unsaid: 'input', cwd: CWD, options: [allow, deny] })
  atDesk(one, 'a command with a mark')
  assert.deepEqual(said(one), ['npm test [output omitted]', 'The agent left out a part of what it asks. Review it on the desk.'])
  assert.deepEqual([one.runsChecks, one.turn.highRisk], [false, true])
})
