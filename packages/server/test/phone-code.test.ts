import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { approvalId, itemId, runtimeId, sessionId, turnId, type AgentItem, type Approval, type FileChange, type PhoneSessionChanges, type PhoneWorkFileChange, type Session } from '@harnessdesk/protocol'
import { browserDeskResult } from '../src/browser-desk.js'
import { codeLines, thisComputer } from '../src/phone-code.js'
import { leadContainsSecret } from '../src/lead/secrets.js'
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
}, { home: HOME, seat: 'Agent', hasSecret: looksSecret })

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
  'a sign-in test': [`await login(page, 'dev@example.com', 'x')`, `const user = { email: 'jane@mail.example.org', password: 'abc' }`, `expect(sent.to).toBe('new.person@shop.test')`, `bad('nobody@shop.invalid')`], // hd-secrets-ok: made up
  'a lock file and a pinned action': [
    `  integrity sha512-${'aB3/'.repeat(21)}Zg==`, `"integrity": "sha256-${'aB3+'.repeat(10)}Zgg=",`, `  - uses: actions/checkout@${'3f2a9c1b7d'.repeat(4)} # v5`, `    rev: ${'3f2a9c1b7d'.repeat(4)}`, `  "version": "${'3f2a9c1b7d'.repeat(4)}",`,
  ],
  'a picture of several': [`const team = '👩\u200D💻 and 👨🏽\u200D🚀 and ❤️\u200D🔥'`],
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
    `mail('jane@acme.dev')`, `const password = 'correct horse'`, `const db = 'postgres://shop:hunter2@db.example.com/shop'`,
  ]
  const wanted = [
    `import a from '${MARK}/src/a.js'`, `const notes = '${MARK}/notes.txt'`, `const key = '${MARK}' // keep`,
    `mail('${MARK}')`, `const password = '${MARK}'`, `const db = 'postgres://${MARK}@db.example.com/shop'`,
  ]
  const file = onDisk(t, 'code.ts', 'first\n', `${lines.join('\n')}\n`)
  for (const [where, shown] of everywhere(file)) {
    sameLines(where, shown, wanted)
    assert.equal(shown.hidden, true, where)
    assert.doesNotMatch(JSON.stringify(shown), /jane|Private|hunter2|correct horse|acme|abcdefghij/)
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

/** The lines of one file as a device has them, on a computer whose first folders are these. */
const linesOf = (name: string, lines: readonly string[], folders: readonly string[] = ['Users', 'usr', 'data']) =>
  codeLines(name, cwd, thisComputer({ list: () => folders, home: HOME, platform: 'darwin' }))(lines)

test('a value that an arrow gives a name is hidden, and a function of that name is not', () => {
  for (const [name, line, wanted] of [
    ['db.php', `'password' => 'hunter2pass',`, `'password' => '${MARK}',`],
    ['db.php', `"api_key" => "abc123def456",`, `"api_key" => "${MARK}",`],
    ['db.php', `'password' => env('DB_PASSWORD', 'hunter2pass'),`, `'password' => env('DB_PASSWORD', '${MARK}'),`],
    ['db.php', `'token' => $this->token(), 'secret' => null,`, null],
    ['app.rb', `:password => "correct horse", :host => "db"`, `:password => "${MARK}", :host => "db"`],
    ['app.rb', `{:token=>"abc123def456"}`, `{:token=>"${MARK}"}`],
    ['db.pp', `  password => 'hunter2pass',`, `  password => '${MARK}',`],
    ['db.pp', `  password => swordfish,`, `  password => ${MARK},`],
    ['db.pp', `  password => $db_password,`, null],
    ['load.pl', `my %db = (password => 'hunter2pass', port => 5432);`, `my %db = (password => '${MARK}', port => 5432);`],
    ['a.ts', `const load = token => fetch(url)`, null],
    ['a.ts', `// 'password' => 'hunter2pass'`, `// 'password' => '${MARK}'`],
    ['a.ts', `const php = "'password' => 'hunter2pass'"`, `const php = "'password' => '${MARK}'"`],
  ] as const) {
    const [shown] = linesOf(name, [line])
    assert.equal(shown!.text, wanted ?? line, `${name}: ${line}`)
    assert.equal(shown!.hidden, wanted !== null, `${name}: ${line}`)
  }
})

test('what only looks like an example, a digest or a short value is still hidden', () => {
  const id = '3f2a9c1b7d'.repeat(4)
  for (const line of [
    `mail('jane@example.com.acme.dev')`, `mail('jane@${'my'}example.com')`, `mail('jane@test.acme.dev')`, `const db = 'postgres://shop:hunter2@db.example.com/shop'`, // hd-secrets-ok: made up
    `const id = '${id}'`, `revision: ${id}`, `use(x@${id}ab)`, `const mac = 'sha512-${'aB3_'.repeat(21)}'`, `x = 'sha256-${'aB3/'.repeat(40)}'`, `const password = 'four'`, `PASSWORD=four`,
  ]) assert.equal(linesOf('a.ts', [line])[0]!.hidden, true, line)
})

test('a character nobody sees, or that turns the order of the others, is written out and counts as hidden', () => {
  for (const [line, wanted] of [
    ['if (admin\u202E) {', 'if (admin‹U+202E›) {'], ['a\u200Bb', 'a‹U+200B›b'], ['\uFEFFimport x', '‹U+FEFF›import x'], ['a\u2066\u2069b', 'a‹U+2066›‹U+2069›b'],
    ['a\u200Db', 'a‹U+200D›b'], ['👩\u200D x', '👩‹U+200D› x'],
    [`const password = 'correct horse'\u200B`, `const password = '${MARK}'‹U+200B›`],
    // A name or a key with one in it is one all the same.
    [`const pass\u200Bword = 'correct horse'`, `const pass‹U+200B›word = '${MARK}'`], [`key('${KEY.slice(0, 9)}\u200B${KEY.slice(9)}')`, `key('${MARK}')`],
  ] as const) assert.deepEqual(linesOf('a.ts', [line]), [{ text: wanted, hidden: true, cut: false }], JSON.stringify(line))
  // A cut never falls inside one.
  for (let before = 270; before < 300; before++) assert.match(linesOf('a.ts', [`${'x '.repeat(before / 2)}\u202E${'y '.repeat(60)}`])[0]!.text, /(?:x ?|x ?‹U\+202E›|y ?)‹line goes on›$/)
  const file = { path: 'a.ts', diff: '@@ -1 +1 @@\n-if (admin) {\n+if (admin\u202E) {\n' }
  for (const [where, shown] of everywhere(file)) assert.deepEqual([nowOf(shown), shown.hidden], [['if (admin‹U+202E›) {'], true], where)
  for (const how of ['fileChange', 'permission'] as const) assert.equal(ask([{ ...file, path: `${cwd}/a.ts`, kind: { type: 'update' } }], how).readable, false, how)
})

test('this computer is asked what stands in a folder once a minute, and on a Mac not under /home', () => {
  const asked: string[] = []
  let now = 0
  const computer = (platform: NodeJS.Platform, home: string) => thisComputer({ list: folder => { asked.push(folder); return folder === '/home' ? ['sam'] : ['Data', 'usr', 'home'] }, home, platform, now: () => now })
  const lines = Array.from({ length: 300 }, (_, at) => `load('/srv${at}/a/b.json', '/home/user${at}/x', '/data/client/x')`) // hd-secrets-ok: made up
  const shown = lines.map(line => line.replace('/data/client', MARK))
  const mac = computer('darwin', HOME)
  for (let read = 0; read < 3; read++) assert.deepEqual(codeLines('a.ts', cwd, mac)(lines).map(line => line.text), shown)
  assert.deepEqual(asked, ['/'])
  now = 60_000
  codeLines('b.ts', cwd, mac)(lines)
  assert.deepEqual(asked, ['/', '/'])
  asked.length = 0
  const other = computer('linux', '/home/' + 'jane')
  for (let read = 0; read < 2; read++) assert.equal(codeLines('a.ts', '/work/shop', other)([...lines, `'/home/sam/notes/x.txt'`]).at(-1)!.text, `'${MARK}/x.txt'`) // hd-secrets-ok: made up
  assert.deepEqual(asked.sort(), ['/', '/home'])
  // What cannot be told is taken for a folder of this computer.
  const closed = thisComputer({ list: () => { throw Object.assign(new Error('no'), { code: 'EACCES' }) }, home: HOME, platform: 'darwin' })
  assert.equal(codeLines('a.ts', cwd, closed)([`'/srv/a/b.json'`])[0]!.text, `'${MARK}/b.json'`)
})

test('a note that closes on its line does not end the search for a value', () => {
  for (const [line, wanted] of [
    [`const token = /* made up */ 'correct horse'`, `const token = /* made up */ '${MARK}'`],
    [`call(/* first */ 1); const password = 'correct horse' // keep`, `call(/* first */ 1); const password = '${MARK}' // keep`],
    [` * end */ const password = 'correct horse'`, ` * end */ const password = '${MARK}'`],
    [`run() /* password: swordfish */ + 1`, `run() /* password: ${MARK} */ + 1`],
    [`run() // password: swordfish`, `run() // password: ${MARK}`],
    [`const token = next() /* 'a' and`, null],
  ] as const) assert.equal(linesOf('a.ts', [line])[0]!.text, wanted ?? line, line)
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

test('a request to change a file that holds credentials, or with lines that were not read, is answered at the desk', () => {
  const update = (path: string, diff: string, movePath?: string): FileChange => ({ path: `${cwd}/${path}`, kind: { type: 'update', ...(movePath ? { movePath: `${cwd}/${movePath}` } : {}) }, diff })
  const plain = '@@ -1 +1 @@\n-old\n+PW=swordfish\n'
  const long = (count: number): FileChange => ({ path: `${cwd}/a.txt`, kind: { type: 'add' }, diff: 'line\n'.repeat(count) })
  for (const how of ['fileChange', 'permission'] as const) {
    for (const change of [update('.env', plain), update('keys/site.pem', plain), update('a.txt', plain, '.env'), update('a.txt', `rename from .env\nrename to a.txt\n${plain}`)]) {
      const shown = ask([change], how)
      assert.deepEqual([shown.readable, shown.turn.allowAtDesk, shown.turn.files], [false, true, undefined], `${how}: ${change.path}`)
      assert.match(shown.turn.command, /Hidden: it may hold a secret\. Review it on the desk\.$/)
    }
    for (const changes of [[long(401)], Array.from({ length: 4 }, (_, at) => ({ ...long(400), path: `${cwd}/${at}.txt` }))]) {
      const shown = ask(changes, how)
      assert.deepEqual([shown.readable, shown.turn.allowAtDesk], [false, true], how)
      assert.match(shown.turn.command, /Part of this is hidden here\. Review it on the desk\.$/)
    }
    // A line that goes on was read to its end.
    for (const whole of [long(400), update('a.txt', `@@ -1 +1 @@\n-old\n+${'word '.repeat(90)}\n`)]) assert.equal(ask([whole], how).readable, true, how)
  }
})

test('a turn\'s own changes keep back what a checkout\'s do, and their counts stay whole', () => {
  const file = (path: string, diff: string, kind: FileChange['kind'] = { type: 'update' }): FileChange => ({ path, diff, kind })
  const files = threadOf([
    file('.env', '@@ -0,0 +1,2 @@\n+DB_PW=correct-horse\n+A=1\n'),
    file('old.txt', 'rename from .env.local\nrename to old.txt\n@@ -1 +1 @@\n-a\n+DB_PW=correct-horse\n'),
    file('a.ts', `@@ -1 +1 @@\n-a\n+b\n@@ -9 +9 @@\n-c\n+key('${KEY}')\n`),
    file('new.txt', `one\n${KEY}\n`, { type: 'add' }), file('gone.txt', 'one\ntwo\n', { type: 'delete' }),
    file('b.ts', '@@ -1 +1 @@\n-a\n+b\n'), file(`${cwd}/b.ts`, `@@ -5 +5 @@\n-a\n+key('${KEY}')\n`),
  ]).turns.flatMap(turn => turn.type === 'changes' ? turn.files : [])
  assert.deepEqual(files.map(one => [one.path, one.added, one.removed, one.hidden, one.hunks.length]), [
    ['.env', 2, 0, true, 0], ['old.txt', 1, 1, true, 0], ['a.ts', 2, 2, true, 1], ['new.txt', 2, 0, true, 0], ['gone.txt', 0, 2, undefined, 1], ['b.ts', 2, 2, true, 1],
  ])
  assert.doesNotMatch(JSON.stringify(files), /correct-horse|abcdefghij/)
})

test('a file whose lines were kept back says that part of it is hidden', () => {
  const kept = checkoutChanges([{ path: '.env', diff: '@@ -0,0 +1 @@\n+DB_PW=correct-horse\n' }, { path: 'a.ts', diff: `@@ -1 +1 @@\n-a\n+b\n@@ -9 +9 @@\n-c\n+key('${KEY}')\n` }, { path: 'b.ts', diff: '@@ -1 +1 @@\n-a\n+b\n' }], cwd, looksSecret)
  assert.deepEqual(kept.files.map(file => [file.path, file.hidden, file.hunks.length]), [['.env', true, 0], ['a.ts', true, 1], ['b.ts', undefined, 1]])
})

test('code is cleaned in time that grows with its length', () => {
  for (const line of ['a-'.repeat(60_000), '\\'.repeat(120_000), 'token='.repeat(20_000), `token = ${"('".repeat(40_000)}`, '/a'.repeat(60_000), 'a@'.repeat(60_000), '\u200B'.repeat(60_000), '👩\u200D'.repeat(40_000), '/* a */ '.repeat(20_000), `token = ${'/* a */ '.repeat(20_000)}`, '/* '.repeat(40_000), "'token' => ".repeat(12_000), 'sha512-'.repeat(20_000), '/Users/'.repeat(20_000), 'password: "'.repeat(12_000), `"${'token=a,'.repeat(15_000)}`, 'token=a,'.repeat(15_000), '-----BEGIN PRIVATE KEY'.repeat(6_000)]) {
    const started = performance.now()
    checkoutChanges([{ path: 'a.ts', diff: `@@ -0,0 +1 @@\n+${line}\n` }], cwd, () => false)
    assert.ok(performance.now() - started < 1_500, `${line.slice(0, 12)}: ${Math.round(performance.now() - started)} ms`)
  }
})

/** New lines of a file under the desk's own screen, as a request and as a chat's changes: whether they may be allowed, and what is read. */
const screened = (path: string, text: string, removed = '') => {
  const lines = text.split('\n'), old = removed ? removed.split('\n') : []
  const diff = `@@ -${old.length ? 1 : 0},${old.length} +1,${lines.length} @@\n${[...old.map(line => `-${line}`), ...lines.map(line => `+${line}`)].join('\n')}\n`
  const asked = assessApproval({ id: approvalId('ap'), sessionId: sessionId('chat'), requestedAt: 1, type: 'fileChange', changes: [{ path, kind: { type: 'update' }, diff }],
    options: [{ id: 'yes', label: 'Allow', intent: 'approve' }, { id: 'no', label: 'Deny', intent: 'deny' }] } as unknown as Approval, cwd, { home: HOME, seat: 'Agent', hasSecret: leadContainsSecret })!
  return { may: asked.readable, read: checkoutChanges([{ path, diff }], cwd, leadContainsSecret).files[0]!.hunks.flatMap(hunk => hunk.lines.map(line => line.text)).join('\n') }
}

test('a program that looks a token up is read and may be allowed', () => {
  for (const [path, text] of [
    ['a.ts', 'const token = await getToken()'], ['a.ts', 'const token = await getToken({ refresh: true, user: user.id })'], ['a.ts', 'export const secret = process.env.API_SECRET'],
    ['a.ts', "let token = ''"], ['a.ts', 'let token = null, tries = 0'], ['a.ts', 'user.password = form.password;'], ['a.ts', 'if (token === expected || token == null) return next()'],
    ['a.ts', 'tokens.filter(token => token.live)'], ['a.tsx', '<Row token={token} onClose={close} />'], ['a.ts', 'open(`/callback?token=${token}`)'], ['a.ts', "open('/callback?token=' + encodeURIComponent(token))"],
    ['a.ts', 'const token =\n  await getToken()'], ['a.ts', 'const token = cache.get(user.id)\n  ?? (await getToken())'], ['a.ts', 'const token = await getToken(\n  user.id, // whose it is\n)\nreturn token'],
    ['a.py', 'token = get_token(user)  # per user'], ['a.swift', 'let token = try await session.token()'], ['a.go', 'token = next.Token'],
    ['a.ts', 'call(path, { authorization: `Bearer ${data.token}`, origin: \'\' })'], ['a.ts', 'send({ cookie: req.headers.cookie, body })'], ['a.ts', 'interface Sent { authorization: string; cookie?: string }'],
    ['a.sh', 'TOKEN=$TOKEN'], ['a.toml', 'token = ""'],
  ] as const) assert.deepEqual(screened(path, text), { may: true, read: text }, text)
})

test('a secret written out stays hidden, wherever its statement puts it', () => {
  const VALUE = 'k3y-Q7x9-Wm2p' // hd-secrets-ok: made up
  for (const [path, text] of [
    ['a.ts', `const token = '${VALUE}'`], ['a.ts', `const token =\n  '${VALUE}'`], ['a.ts', `const token = await getToken('${VALUE}')`], ['a.ts', `const token = [\n  '${VALUE}',\n]`],
    ['a.ts', `const token = live\n  ? '${VALUE}' : other`], ['a.ts', `const token = \`\n${VALUE}\n\``], ['a.ts', `const token = first ||\n  second ||\n  '${VALUE}'`], ['a.py', `token = """\n${VALUE}\n"""`],
    ['a.ts', `// token = ${VALUE}`], ['a.ts', `say("token = ${VALUE}")`], ['a.ts', `open('/callback?token=${VALUE}')`], ['a.ts', `const token = await getToken() // ${KEY.replace('sk-', 'sk-ant-')}`],
    ['a.ts', 'password = correct horse battery'], ['a.ts', 'const password = 48151623'], ['a.sh', `TOKEN=${VALUE}`], ['a.sh', `TOKEN=$(echo ${VALUE})`], ['a.toml', `token = """\n${VALUE}\n"""`], ['a.sh', `TOKEN=\\\n${VALUE}`],
    ['a.ts', `call({ authorization: 'Bearer ${VALUE}' })`], ['a.ts', `call({ cookie: 'session=${VALUE}', body })`], ['a.ts', `call({ authorization: live ? header : '${VALUE}' })`], ['a.yaml', `authorization: ${VALUE}`],
    ['a.yaml', 'args: token=hunter'], ['a.ts', `const token =// why\n  '${VALUE}'`], ['a.yaml', `args: token=''\n  + '${VALUE}'`], ['a.py', `say("token = """\n${VALUE}\n""")`],
  ] as const) {
    const one = screened(path, text)
    assert.equal(one.may, false, text)
    assert.doesNotMatch(one.read, /Q7x9|abcdefghij|correct horse|48151623|hunter/, text)
  }
  // One that is taken out counts as much as one that is put in.
  const swapped = screened('a.ts', 'const token = await getToken()', `const token = '${VALUE}'`)
  assert.equal(swapped.may, false)
  assert.doesNotMatch(swapped.read, /Q7x9/)
})

test('a link that lets somebody in is hidden in a file as it is in an answer', () => {
  for (const [line, wanted] of [
    [`const link = 'https://example.com/invite/orbit'`, `const link = 'https://example.com/invite/${MARK}'`], [`open("https://acme.dev/join/happy-tiger?from=mail")`, `open("https://acme.dev/join/${MARK}")`],
    [`see https://acme.dev/password-reset/kitten/now.`, `see https://acme.dev/password-reset/${MARK}`], [`<a href="https://acme.dev/t/invite-happy-tiger">`, `<a href="https://acme.dev/t/${MARK}">`],
    [`open('acme://invite/orbit')`, `open('acme://invite/${MARK}')`], [`"url": "https:\\/\\/acme.dev\\/invite\\/orbit"`, `"url": "https:\\/\\/acme.dev\\/invite\\/${MARK}"`],
    [`go('https://acme.dev/start?invite=orbit&page=2')`, `go('https://acme.dev/start?invite=${MARK}&page=2')`],
    // What stands after a `#` is read as the path is.
    [`go('https://acme.dev/#/invite/orbit')`, `go('https://acme.dev/#/invite/${MARK}')`], [`go('https://acme.dev/app#invite/orbit/now')`, `go('https://acme.dev/app#invite/${MARK}')`], [`go('https://acme.dev/join#4kq9zt7w2m')`, `go('https://acme.dev/join#${MARK}')`], [`go('https://acme.dev/#/invite/4kq9zt7w2m=')`, `go('https://acme.dev/#/invite/${MARK}')`],
    [`go('https://acme.dev/app#invite=orbit&page=2')`, `go('https://acme.dev/app#invite=${MARK}&page=2')`], [`go('https://acme.dev/app#/reset?token=orbit')`, `go('https://acme.dev/app#/reset?token=${MARK}')`], [`go('https://acme.dev/t#invite-happy-tiger')`, `go('https://acme.dev/t#${MARK}')`],
    [`go('https://acme.dev/app?invite=orbit#/join/kitten')`, `go('https://acme.dev/app?invite=${MARK}#/join/${MARK}')`],
    // Only right after the `#` is it a line of a file.
    [`go('https://acme.dev/invite/L123456')`, `go('https://acme.dev/invite/${MARK}')`], [`go('https://acme.dev/#/invite/L123456')`, `go('https://acme.dev/#/invite/${MARK}')`], [`go('https://acme.dev/start?invite=L123456')`, `go('https://acme.dev/start?invite=${MARK}')`], [`go('https://acme.dev/start#invite=L123456')`, `go('https://acme.dev/start#invite=${MARK}')`],
  ] as const) {
    assert.deepEqual(codeLines('a.ts', cwd)([line]), [{ text: wanted, hidden: true, cut: false }], line)
    assert.equal(screened('a.ts', line).may, false, line)
  }
  // A page about it, a route that is filled in later, and a program's own path are the file's words.
  for (const line of [
    `const link = 'https://acme.dev/login'`, `go('https://acme.dev/signup/start')`, `open(\`https://acme.dev/invite/\${code}\`)`, `get('https://acme.dev/invite/:code')`, `url: https://acme.dev/invite/{code}/accept`,
    `app.get('/invite/orbit', show)`, `see https://acme.dev/docs/reset-password.html`, `fetch('https://api.acme.dev/v1/sessions/current')`, `go('https://acme.dev/invite?share=true&page=2')`, `https://acme.dev/reset/password`,
    `https://acme.dev/oauth/token/`, `https://acme.dev/auth/login/callback`, `https://acme.dev/keys/42`,
    `https://acme.dev/docs/invite#how-it-works`, `https://acme.dev/login#form`, `open(\`https://acme.dev/#/invite/\${code}\`)`, `https://acme.dev/#/invite/:code`, `https://git.acme.dev/shop/src/token.ts#L12-L20`, `https://git.acme.dev/shop/src/token#L123456`, `https://acme.dev/#/login/callback`, `https://acme.dev/orders#/list?page=2`,
  ]) assert.deepEqual(codeLines('a.ts', cwd)([line]), [{ text: line, hidden: false, cut: false }], line)
})

test('a value on the lines under its name is hidden to the end of its block', () => {
  const lines = ['name: shop', 'auth:', '  - token: |', '      kite-blue', '', '      orbit  ', '    user: jane-doe', '  password: >-', '    correct horse', '  secret: |', '    ${{ secrets.DEPLOY }}', '  note: |', '    ordinary words']
  const wanted = ['name: shop', 'auth:', '  - token: |', `      ${MARK}`, '', `      ${MARK}`, '    user: jane-doe', '  password: >-', `    ${MARK}`, '  secret: |', '    ${{ secrets.DEPLOY }}', '  note: |', '    ordinary words']
  assert.deepEqual(codeLines('deploy.yaml', cwd)(lines).map(line => line.text), wanted)
  assert.deepEqual(screened('deploy.yaml', lines.join('\n')), { may: false, read: wanted.join('\n') })
  // The block of a line that is taken out ends where the new one begins.
  const swapped = screened('deploy.yaml', 'token: |\n  ${TOKEN}\nuser: jane', 'token: |\n  kite-blue')
  assert.deepEqual(swapped, { may: false, read: ['token: |', `  ${MARK}`, 'token: |', '  ${TOKEN}', 'user: jane'].join('\n') })
  // In a program such a sign is its own.
  assert.equal(screened('a.ts', 'type A = { token: |\n  Held }').may, true)
})

test('a number under a token’s name is its value, and a count of tokens is not', () => {
  for (const line of ['const token = 48151623;', 'let accessToken: number = 481516', 'login({ token: 481516, user })', 'session.token = saved ?? 481516', 'x_auth_token = 48_15_16', 'const tokenSecret = 48151623', 'const token_value = 48151623',
    'const APIToken=481516', 'const JWTToken = 48151623', 'CSRFToken: 481516']) {
    const [shown] = codeLines('a.ts', cwd)([line])
    assert.equal(shown!.text, line.replace(/[\d_]{6,}(?!\w)/, MARK), line)
    assert.equal(screened('a.ts', line).may, false, line)
    assert.doesNotMatch(screened('a.ts', line).read, /48/, line)
  }
  for (const line of ['const maxTokens = 4096', 'const max_token = 128000', 'tokenCount = 481516', 'TOKEN_LIMIT: 200_000,', 'const costPerToken = 4096', 'const pricePerToken = 0.00015', 'const token = 0.1234', 'const EOS_TOKEN = 50256', 'const EOSToken = 50256', 'const APITokens = 4096', 'const APITokenCount = 4096', 'tokenExpiresIn: 86400', 'const token = 0', 'const usage = { inputTokens: 1200, tokenBudget: 64000 }',
    'const token = await getToken(481516)', 'const token = cache.get(id, { ttl: 86400 })']) {
    assert.deepEqual(codeLines('a.ts', cwd)([line]), [{ text: line, hidden: false, cut: false }], line)
    assert.deepEqual(screened('a.ts', line), { may: true, read: line }, line)
  }
})

test('a string on the line under its name is hidden in a program', () => {
  for (const [path, name, value, wanted] of [
    ['a.ts', 'const apiKey =', "  'kite-blue-orbit'", `  '${MARK}'`], ['a.ts', '  password:', '    "correct horse battery", // for now', `    "${MARK}", // for now`],
    ['a.ts', 'const apiKey: string | undefined =', '  `kite-blue-orbit`;', `  \`${MARK}\`;`], ['a.rs', 'pub const API_KEY: &str =', '    "kite-blue-orbit";', `    "${MARK}";`],
    ['a.ts', 'const token = // the shop’s own', "  'kite-blue' +", `  '${MARK}' +`], ['a.ts', "  'x-api-key':", "    'kite-blue-orbit', user: 'jane',", `    '${MARK}', user: 'jane',`],
    ['a.ts', '  cookie:', "    'session=kite-blue' // since 20261229", `    '${MARK}' // since 20261229`],
  ] as const) {
    assert.deepEqual(codeLines(path, cwd)([name, value]).map(line => line.text), [name, wanted], name)
    // The general screen takes the lines of an untyped `name =` whole. The others are read with the mark.
    assert.deepEqual(screened(path, `${name}\n${value}`), { may: false, read: /(?:apiKey|token) =/.test(name) ? '' : `${name}\n${wanted}` }, name)
  }
  // A new value stands under the old one in a change, and under the name in the file.
  const diff = "@@ -1,3 +1,3 @@\n password:\n-  'kite-blue'\n+  'orbit-red'\n 'use strict'\n"
  assert.deepEqual(checkoutChanges([{ path: 'a.ts', diff }], cwd, leadContainsSecret).files[0]!.hunks[0]!.lines.map(line => line.text), ['password:', `  '${MARK}'`, `  '${MARK}'`, "'use strict'"])
  for (const [path, text] of [
    ['a.ts', 'const apiKey =\n  `${env.API_KEY}`'], ['a.ts', 'const apiKey =\n  process.env.API_KEY'], ['a.ts', "const title =\n  'A quiet desk'"], ['a.ts', "const apiKey = read(\n  'settings.json')"],
    ['a.ts', "type Token =\n  'word' | 'sign'"], ['a.py', 'class Token:\n    "A sign-in and how long it lasts."'], ['a.ts', "// The token:\n'use strict'"], ['a.ts', "const token =\n  read(\n  'settings.json')"],
    ['a.ts', "  token: string\n  'last-seen': number"],
  ] as const) assert.deepEqual(codeLines(path, cwd)(text.split('\n')).map(line => line.text).join('\n'), text)
})

test('statements that never end are left to the general screen in good time', () => {
  const line = 'token=('.repeat(280), started = performance.now()
  const diff = Array.from({ length: 200 }, (_, at) => `@@ -${at + 1} +${at + 1},2 @@\n+${line}\n+${line}\n`).join('')
  assert.deepEqual(checkoutChanges([{ path: 'a.ts', diff }], cwd, leadContainsSecret).files[0]!.hunks, [])
  assert.ok(performance.now() - started < 15_000, 'without a limit this takes minutes')
})
