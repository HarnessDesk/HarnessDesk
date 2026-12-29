import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { approvalId, itemId, runtimeId, sessionId, turnId, type AgentItem, type Approval, type FileChange, type PhoneSessionChanges, type PhoneWorkFileChange, type Session } from '@harnessdesk/protocol'
import { browserDeskResult } from '../src/browser-desk.js'
import { assessApproval, buildThread, checkoutChanges } from '../src/phone-thread.js'

const HOME = '/Users/jane'
const cwd = `${HOME}/code/shop`
const MARK = '‹hidden here›'
const KEY = 'sk-abcdefghijklmnopqrstu' // hd-secrets-ok: a lookalike the screen must catch
const looksSecret = (text: string): boolean => /sk-[A-Za-z0-9]{10,}/.test(text)

/** A file written, committed and changed on disk, and Git's own patch for it. */
const onDisk = (t: TestContext, name: string, before: string, after: string) => {
  const folder = mkdtempSync(join(tmpdir(), 'hd-phone-code-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', '-c', 'core.autocrlf=false', ...args], { cwd: folder, encoding: 'utf8' })
  git('init', '-q')
  writeFileSync(join(folder, name), before)
  git('add', '.')
  git('commit', '-qm', 'start')
  writeFileSync(join(folder, name), after)
  return { path: name, diff: git('diff', '-U1000', '--', name), lines: () => readFileSync(join(folder, name), 'utf8').replace(/\n$/, '').split('\n') }
}

/** The new side of a file as a device has it: what stands in the file now, line by line. */
const nowOf = (file: PhoneWorkFileChange): string[] => file.hunks.flatMap(hunk => hunk.lines.filter(line => line.kind !== 'remove').map(line => line.text))

const threadOf = (changes: readonly FileChange[]) => buildThread({
  id: 'agent:chat', session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('edit'), type: 'fileChange', status: 'completed', changes } as AgentItem] }] } as Session,
  running: false, project: 'shop', pending: [], decided: [],
}, { home: HOME, seat: 'Agent' })

const ask = (changes: readonly FileChange[], how: 'fileChange' | 'permission') => assessApproval({
  id: approvalId('ap'), sessionId: sessionId('chat'), requestedAt: 1, type: how, changes, ...(how === 'permission' ? { summary: 'Edit a file?' } : {}),
  options: [{ id: 'yes', label: 'Allow', intent: 'approve' }, { id: 'no', label: 'Deny', intent: 'deny' }],
} as unknown as Approval, cwd, { home: HOME, seat: 'Agent', hasSecret: looksSecret })!

/** The same change in each place a device draws one: a Team's or a chat's changes, a turn's, and a request's, on a phone and on a page. */
const everywhere = (file: { path: string; diff: string }): [string, PhoneWorkFileChange][] => {
  const update: FileChange[] = [{ ...file, kind: { type: 'update' } }]
  const checkout = checkoutChanges([file], cwd, looksSecret), thread = threadOf(update)
  const asked = { ...thread, turns: [ask(update, 'fileChange').turn] }
  const inTurn = (of: typeof thread): PhoneWorkFileChange => of.turns.flatMap(turn => turn.type === 'changes' ? turn.files : [])[0]!
  const inAsk = (of: typeof thread): PhoneWorkFileChange => of.turns.flatMap(turn => turn.type === 'approval' ? turn.files ?? [] : [])[0]!
  const page = <T>(method: Parameters<typeof browserDeskResult>[0], value: T): T => browserDeskResult(method, value, ['read', 'answer']) as T
  return [
    ['changes', checkout.files[0]!], ['changes on a page', page<PhoneSessionChanges>('workspace/team/changes', checkout).files[0]!],
    ['turn', inTurn(thread)], ['turn on a page', inTurn(page('workspace/thread/read', thread))],
    ['request', inAsk(asked)], ['request on a page', inAsk(page('workspace/thread/read', asked))],
  ]
}

/** A request shows a file's first eight lines, the other places all of it. */
const sameLines = (where: string, shown: PhoneWorkFileChange, lines: readonly string[]): void =>
  assert.deepEqual(nowOf(shown), where.startsWith('request') ? lines.slice(0, nowOf(shown).length) : lines, where)

const ORDINARY: Record<string, string[]> = {
  'imports and routes': [
    `import { seats } from '/src/seats.js'`, `import view from '../../components/orders/details/summary/panel/view'`, `app.get('/api/v1/orders/:id', list)`,
    `navigate("/home/orders")`, `const page = '/Users/:id/edit'`, `const re = path.replace(/\\/api\\/v1/g, '')`, // hd-secrets-ok: a page of a site
  ],
  'system places': [`#!/usr/bin/env node`, `const hosts = '/etc/hosts'`, `const log = "/tmp/build/out.log"`, `const dir = '~/.config/shop/settings.json'`, `COPY --from=build /app/dist /usr/share/shop`],
  'names of keys': [
    `const token = await getToken()`, `const secret = process.env.API_SECRET ?? ''`, `interface Login { password: string; token?: string }`,
    `headers: { Authorization: \`Bearer \${token}\` },`, `const saved = { token: localStorage.getItem('token') }`, `if (token === undefined) throw new Error('No sign-in')`, `import { HOST_APPROVALS_FOLDERS_SNAPSHOT_PREFERENCE } from './names.js'`,
  ],
  'versions and links': [`"lodash@4.17.21": "4.17.21",`, `see https://api.example.com/v1/orders?page=2#top`, `import x from '@scope/tools@2.0.1'`, `clone('ssh://git@example.com/acme/shop.git')`, `[Read more](/docs/start) and ![a](/img/a.png)`],
  spaces: ['\tkeep()  ', '    trailing\t ', 'two  spaces   inside', '', '  '],
}

for (const [name, lines] of Object.entries(ORDINARY)) test(`a diff shows ordinary code exactly as it is in the file: ${name}`, t => {
  const file = onDisk(t, 'code.ts', 'first\n', `${lines.join('\n')}\n`)
  assert.deepEqual(file.lines(), lines)
  for (const [where, shown] of everywhere(file)) {
    sameLines(where, shown, file.lines())
    assert.equal(shown.hidden, undefined, where)
  }
})

test('what stays hidden in code is marked in its line, the rest of the line is the file\'s own, and the file says so', t => {
  const lines = [
    `import a from '${cwd}/src/a.js'`, `const notes = '${HOME}/Documents/Private Client/notes.txt'`, `const key = '${KEY.replace('sk-', 'pk-')}' // keep`,
    `mail('dev@example.com')`, `const password = 'correct horse'`, `const db = 'postgres://shop:hunter2@db.example.com/shop'`,
  ]
  const wanted = [
    `import a from '${MARK}/src/a.js'`, `const notes = '${MARK}/notes.txt'`, `const key = '${MARK}' // keep`,
    `mail('${MARK}')`, `const password = '${MARK}'`, `const db = 'postgres://${MARK}@db.example.com/shop'`,
  ]
  const file = onDisk(t, 'code.ts', 'first\n', `${lines.join('\n')}\n`)
  for (const [where, shown] of everywhere(file)) {
    sameLines(where, shown, wanted)
    assert.equal(shown.hidden, true, where)
    assert.doesNotMatch(JSON.stringify(shown), /jane|Private|hunter2|correct horse|dev@|abcdefghij/)
  }
})

test('no way to write the home folder shows it, and a mark never stands for a path that is not one', t => {
  const forms = [
    `"${HOME}"`, `cd ${HOME}`, `PATH=${HOME}/bin:${HOME}/.local/bin:/usr/bin`, `file://${cwd}/a.ts`, `https://localhost:5173/@fs${cwd}/src/main.ts`, `re = /\\/Users\\/jane\\/code/`,
    `"C:\\\\Users\\\\jane\\\\shop\\\\a.ts"`, `C:\\Users\\jane\\shop\\a.ts`, `file%3A%2F%2F%2FUsers%2Fjane%2Fcode%2Fshop%2Fa.ts`, `projects/-Users-jane-code-shop/x.jsonl`, `/private/var/folders/ab/${'c'.repeat(30)}/T/run/a.txt`,
    `volumes: - ./data:/Users/jane/data`, `/users/JANE/code/shop/a.ts`,
  ]
  const file = onDisk(t, 'notes.txt', 'first\n', `${forms.join('\n')}\n`)
  const shown = nowOf(checkoutChanges([file], cwd, looksSecret).files[0]!)
  assert.equal(shown.length, forms.length)
  shown.forEach((line, at) => {
    assert.match(line, /‹hidden here›/, forms[at]!)
    assert.doesNotMatch(line, /jane|cccc/i, forms[at]!)
  })
})

test('a value of a settings file is hidden by its name, and what only points to one is not', t => {
  const file = onDisk(t, 'deploy.yaml', 'first: 1\n', ['password: swordfish', 'token: ${{ secrets.TOKEN }}', 'secret: $SHOP_SECRET', 'password: "two words"', 'token: null', 'url: /api/login'].join('\n') + '\n')
  for (const [where, shown] of everywhere(file)) sameLines(where, shown, [`password: ${MARK}`, 'token: ${{ secrets.TOKEN }}', 'secret: $SHOP_SECRET', `password: "${MARK}"`, 'token: null', 'url: /api/login'])
})

test('a private key is hidden from its first line to its last', () => {
  const body = ['MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7', 'shortEnd'] // hd-secrets-ok: made up
  const lines = ['-----BEGIN PRIVATE KEY-----', ...body, '-----END PRIVATE KEY-----', 'after()'] // hd-secrets-ok: made up
  const whole = threadOf([{ path: 'a.txt', kind: { type: 'add' }, diff: `${lines.join('\n')}\n` }])
  const shown = whole.turns.flatMap(turn => turn.type === 'changes' ? turn.files : [])[0]!
  assert.deepEqual(nowOf(shown), [lines[0], MARK, MARK, lines[3], 'after()'])
  // Code that only names where a key begins and ends has none in it.
  const names = [`const opens = '${lines[0]}'`, 'const at = text.indexOf(opens)', 'if (at < 0) return', `return text.endsWith('${lines[3]}')`]
  const code = threadOf([{ path: 'a.ts', kind: { type: 'add' }, diff: `${names.join('\n')}\n` }])
  assert.deepEqual(nowOf(code.turns.flatMap(turn => turn.type === 'changes' ? turn.files : [])[0]!), names)
  // The change begins inside the key: its last lines are no less of one.
  const inside = threadOf([{ path: 'a.txt', kind: { type: 'update' }, diff: `@@ -3,3 +3,4 @@\n ${body[1]}\n ${lines[3]}\n-x\n+y\n+z\n` }])
  assert.deepEqual(nowOf(inside.turns.flatMap(turn => turn.type === 'changes' ? turn.files : [])[0]!), [MARK, lines[3], 'y', 'z'])
})

test('a line too long for a device says that it goes on, and never ends inside a mark', t => {
  const long = `const text = '${'word '.repeat(90)}'`
  const file = onDisk(t, 'code.ts', 'first\n', `${long}\n${'x '.repeat(141)}'${cwd}/a.ts' ${'y '.repeat(60)}\n`)
  for (const [where, shown] of everywhere(file)) {
    const [first, second] = nowOf(shown)
    assert.equal(first, `${long.slice(0, first!.length - '‹line goes on›'.length)}‹line goes on›`, where)
    assert.ok(nowOf(shown).every(line => line.length <= 300), where)
    assert.match(second!, /x ?'?‹line goes on›$/, where)
  }
  assert.equal(checkoutChanges([file], cwd, looksSecret).truncated, true)
})

test('an edit with a hidden part cannot be allowed from a phone, asked either way, and one that is whole can', () => {
  const edit = (line: string): FileChange[] => [{ path: `${cwd}/src/a.ts`, kind: { type: 'update' }, diff: `@@ -1 +1 @@\n-old()\n+${line}\n` }]
  for (const how of ['fileChange', 'permission'] as const) {
    const whole = ask(edit(`import { seats } from '/src/seats.js'`), how)
    assert.equal(whole.readable, true, how)
    assert.equal(whole.turn.allowAtDesk, undefined, how)
    for (const line of [`read('${cwd}/a.txt')`, `const password = 'correct horse'`, `key('${KEY}')`]) {
      const hidden = ask(edit(line), how)
      assert.equal(hidden.readable, false, `${how}: ${line}`)
      assert.equal(hidden.turn.allowAtDesk, true, `${how}: ${line}`)
      assert.match(hidden.turn.command, /Review it on the desk\.$/, `${how}: ${line}`)
      assert.doesNotMatch(JSON.stringify(hidden.turn), /jane|correct horse|abcdefghij/, `${how}: ${line}`)
    }
  }
})

test('a file whose lines were kept back says that part of it is hidden', () => {
  const kept = checkoutChanges([{ path: '.env', diff: '@@ -0,0 +1 @@\n+DB_PW=correct-horse\n' }, { path: 'a.ts', diff: `@@ -1 +1 @@\n-a\n+b\n@@ -9 +9 @@\n-c\n+key('${KEY}')\n` }, { path: 'b.ts', diff: '@@ -1 +1 @@\n-a\n+b\n' }], cwd, looksSecret)
  assert.deepEqual(kept.files.map(file => [file.path, file.hidden, file.hunks.length]), [['.env', true, 0], ['a.ts', true, 1], ['b.ts', undefined, 1]])
})

test('code is cleaned in time that grows with its length', () => {
  for (const line of ['a-'.repeat(60_000), '\\'.repeat(120_000), 'token='.repeat(20_000), `token = ${"('".repeat(40_000)}`, '/a'.repeat(60_000), 'a@'.repeat(60_000), '/Users/'.repeat(20_000), 'password: "'.repeat(12_000), `"${'token=a,'.repeat(15_000)}`, 'token=a,'.repeat(15_000), '-----BEGIN PRIVATE KEY'.repeat(6_000)]) {
    const started = performance.now()
    checkoutChanges([{ path: 'a.ts', diff: `@@ -0,0 +1 @@\n+${line}\n` }], cwd, () => false)
    assert.ok(performance.now() - started < 1_500, `${line.slice(0, 12)}: ${Math.round(performance.now() - started)} ms`)
  }
})
