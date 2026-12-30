import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { test } from 'node:test'
import { assignmentKeys, folderName, commandForApproval, commandTitle, scrub, scrubAnswer, scrubProjectText, scrubText, textTokens, withoutAddresses, withoutUrlCredentials, type AnswerLstat } from '../src/phone-redact.js'

const cwd = '/Users/jane/proj'

const absent = (): never => { throw Object.assign(new Error('Missing'), { code: 'ENOENT' }) }
const answer = (text: string, lstat: AnswerLstat = absent) => scrubAnswer(text, ['/checkout/demo', '/repos/demo', '/deskhome/jane'], lstat).markdown

for (const route of ['/v2/headers', 'GET /api/users', '/v1/orders/42', 'POST /v1/orders/{id}/refund', '/v2/headers/']) {
  test(`an absent inline route is shown as written: ${route}`, () => {
    const markdown = `Path: \`${route}\`.`
    assert.equal(answer(markdown), markdown)
  })
}

for (const [name, source, baseline] of [
  ['temporary root', '`/tmp/g`', '`…`'],
  ['user root', '`/Users/jane/notes`', '`…`'],
  ['home folder of a user', '`/Users/someone`', '`…`'],
  ['project path', '`/checkout/demo/new/file`', '`new/file`'],
  ['main checkout path', '`/repos/demo/new/file`', '`…/new/file`'],
  ['home path', '`/deskhome/jane/new/file`', '`…`'],
  ['non-ASCII segment', '`/ſtudio/jane/client-list`', '`…`'],
  ['query', '`/oauth/callback?state=x&code=y`', '`…`'],
  ['authorization query', '`GET /callback?authorization=Bearer placeholder`', '`GET /callback?authorization=…'],
  ['command', '`cat /container/acme/.ssh/id_rsa`', '`cat …`'],
  ['assignment', '`/v2/headers=value`', '`…`'],
  ['bare prose path', 'Path: /v2/headers', 'Path: …'],
  ['bare method and path', 'GET /v2/headers', 'GET …'],
  ['link containing a query', '[GET /oauth/callback?code=x](https://example.com/)', '[GET …](https://example.com/)'],
  ['fenced code', '```text\n`/v2/headers`\n```', '```text\n`‹hidden here›`\n```'],
  ['indented code', 'Code:\n\n    `/v2/headers`\n\nAfter.', 'Code:\n\n    `…`\n\nAfter.'],
  ['nested fenced code', '> ~~~\n> `/v2/headers`\n> ~~~', '> ~~~\n> `‹hidden here›`\n> ~~~'],
  ['escaped opener', '\\`/v2/headers`', '\\`…`'],
  ['two-backtick span', '``/v2/headers``', '``…``'],
  ['legacy key shape', '`/v2/sk-abcdefghijklmnop`', '`…`'],
  // A scheme and its credential: the value may go on, so the rest of that line goes, the route after it included.
  ['a preceding secret removes the candidate’s Markdown context', '`GET /callback?authorization=Bearer placeholder` `/v2/headers`', '`GET /callback?authorization=…'],
  ['email redaction removes the closing delimiter', 'Path: `/v2/headers`@example.com', 'Path: `……'],
  ['leading whitespace cleanup opens a fence', '    ```\n`/v2/headers`', '```\n`‹hidden here›`'],
] as const) {
  test(`an answer keeps development redaction for ${name}`, () => {
    assert.equal(answer(source), baseline)
  })
}

test('answer redaction keeps secrets in other text scrubbed and preserves the whole route span', () => {
  assert.equal(answer('password=placeholder\n\nPath: `POST /v1/orders/{id}/refund`. /private/file'),
    'password=…\n\nPath: `POST /v1/orders/{id}/refund`. …')
})

test('an answer redacts a path whose full name exists', () => {
  assert.equal(answer('`/route-probe/present`', path => path === '/route-probe/present' ? {} : absent()), '`…`')
})

test('an answer redacts a path under an existing root', () => {
  assert.equal(answer('`/root-probe/missing`', path => path === '/root-probe' ? {} : absent()), '`…`')
})

test('a root blocked by a local folder is remembered after it disappears', () => {
  const source = '`/root-fixture/profile`'
  const lstat: AnswerLstat = path => path === '/root-fixture' ? {} : absent()
  assert.equal(scrubAnswer(source, ['/root-fixture'], lstat).markdown, '`profile`')
  assert.equal(answer(source), '`…`')
})

test('inline routes in image alt text redact while inline routes in link labels survive', () => {
  assert.equal(answer('![`/v2/headers`](https://example.com/diagram)'), '![`…`](https://example.com/diagram)')
  assert.equal(answer('[`/v2/headers`](https://example.com/diagram)'), '[`/v2/headers`](https://example.com/diagram)')
})

test('local link destinations are redacted in every phone text scrubber', () => {
  for (const redactText of [scrub, scrubText, answer, (text: string) => scrubProjectText(text, cwd)]) {
    assert.equal(redactText('[Open](/tmp/g)'), '[Open](…)')
    assert.equal(redactText('[Open](/oauth/callback?state=(outer(inner))&code=short-example)'), '[Open](…)')
  }
})

test('local image destinations redact whole while URL destinations keep their existing policy', () => {
  assert.equal(scrubText('![Diagram](</tmp/with spaces> "Preview")'), '![Diagram](… "Preview")')
  assert.equal(scrubText('![Diagram](C:\\Private "Preview")'), '![Diagram](… "Preview")')
  assert.equal(scrubText('![Diagram](https://example.com/diagram)'), '![Diagram](https://example.com/…)')
  assert.equal(scrubProjectText('![Diagram](https://example.com/diagram)', cwd), '![Diagram](https://example.com/diagram)')
})

test('redacting a local destination preserves inline-route offsets on both sides', () => {
  assert.equal(answer('[`/v2/headers`](/tmp/g) then `/v1/orders/42`'), '[`/v2/headers`](…) then `/v1/orders/42`')
})

test('local reference definitions redact the entire destination', () => {
  const source = '[Open][local]\n\n[local]: /oauth/callback?state=(outer(inner))&code=short-example'
  const shown = '[Open][local]\n\n[local]: …'
  assert.equal(scrubText(source), shown)
  assert.equal(answer(source), shown)
  assert.equal(scrubProjectText(source, cwd), shown)
  assert.equal(scrubText('[local]: </tmp/with spaces> "Preview"'), '[local]: … "Preview"')
  assert.equal(scrubText('[remote]: https://example.com/diagram'), '[remote]: https://example.com/…')
})

test('regex members survive scrubbing', () => {
  for (const text of ['/^x$/.test(s)', '/a+b/.test(x)', '/^x$/.source', '/^x$/g.source', '/^x$/g.exec(s)']) {
    assert.equal(scrubText(text), text)
    assert.equal(scrubProjectText(text, cwd), text)
  }
})

// Path-shaped division is indistinguishable from a path without parsing the language; hiding it costs only a
// display, while guessing it is code is how earlier versions let real paths through.
test('path-shaped division in code is redacted like a path', () => {
  assert.equal(scrubText('`const n = a /b/c?1:0;`'), '`const n = a …;`')
  assert.equal(scrubText('`const n = a /Users/jane/x?1:0;`'), '`const n = a …;`')
  assert.equal(scrubText('![`const n = a /b/c?1:0;`](https://example.com/diagram)'),
    '![`const n = a …;`](https://example.com/…)')
})

test('the written casing of an existing root is checked too', () => {
  assert.equal(answer('`/Case-Probe/missing`', path => path === '/Case-Probe' ? {} : absent()), '`…`')
  assert.equal(answer('`/case-probe/missing`'), '`…`')
})

test('a root observed on disk stays protected after it disappears', () => {
  const source = '`/Unmount-Probe/missing`'
  assert.equal(answer(source, path => path === '/unmount-probe' ? {} : absent()), '`…`')
  assert.equal(answer(source), '`…`')
})

test('any filesystem error except ENOENT keeps a route redacted', () => {
  for (const blocked of ['/error-probe', '/error-probe/path']) {
    assert.equal(answer('`/error-probe/path`', path => {
      if (path === blocked) throw Object.assign(new Error('Denied'), { code: 'EACCES' })
      return absent()
    }), '`…`')
  }
})

for (const path of ['/hd-route-review-missing/staging/../../etc/hosts', '/route-fixture/./orders', '/route-fixture/..', '/.']) {
  test(`a path with traversal syntax is redacted without filesystem probes: ${path}`, () => {
    const checks: string[] = []
    assert.equal(answer(`\`${path}\``, candidate => { checks.push(candidate); return absent() }), '`…`')
    assert.deepEqual(checks, [])
  })
}

test('encoded and backslash spellings still take legacy redaction without filesystem probes', () => {
  for (const path of ['/route-fixture/staging/%2e%2e/orders', '/route-fixture/staging/..\\orders']) {
    const source = `\`${path}\``
    const checks: string[] = []
    assert.equal(answer(source, candidate => { checks.push(candidate); return absent() }), scrubText(source))
    assert.deepEqual(checks, [])
  }
})

test('1,000 inline spans get a bounded number of filesystem checks', { timeout: 1000 }, () => {
  let checks = 0
  const spans = Array.from({ length: 1000 }, (_, i) => `\`/budget-probe/${i}\``)
  const shown = answer(spans.join(' '), () => { checks++; return absent() })
  assert.ok(checks > 0 && checks <= 64, `${checks} checks`)
  assert.ok(shown.startsWith(spans[0]!))
  assert.ok(!shown.includes(spans[64]!))
})

test('repeated probes are cached for one answer', () => {
  const checks: string[] = []
  const source = '`/cache-probe/one` `GET /cache-probe/one` `/cache-probe/two`'
  assert.equal(answer(source, path => { checks.push(path); return absent() }), source)
  assert.deepEqual(checks.sort(), ['/cache-probe', '/cache-probe/one', '/cache-probe/two'])
})

test('the filesystem budget includes distinct root probes', () => {
  const checks: string[] = []
  const spans = Array.from({ length: 64 }, (_, i) => `\`/distinct-probe-${i}/path\``)
  const shown = answer(spans.join(' '), path => { checks.push(path); return absent() })
  assert.equal(checks.length, 64)
  assert.ok(shown.includes(spans[31]!))
  assert.ok(!shown.includes(spans[32]!))
})

test('answer shortening does not cut through a newly shown route span', () => {
  const prefix = 'line '.repeat(6_398)
  assert.equal(answer(`${prefix}\`/v2/headers\` then more`), `${prefix.trimEnd()}…`)
})

test('credentialed URLs redact userinfo for every scheme before shortening', () => {
  for (const scheme of ['postgres', 'redis', 'ftp', 'https']) {
    const shown = scrubProjectText(`${scheme}://demo:placeholder@db:5432/x`, cwd)
    assert.ok(shown.startsWith(`${scheme}://…@db:5432`), shown)
    assert.ok(!shown.includes('demo:placeholder'), shown)
  }
})

test('secret assignments preserve keys and redact short, quoted and prefixed values', () => {
  for (const key of ['PASSWORD', 'passwd', 'pass', 'DB_PASSWORD', 'AWS_SECRET_ACCESS_KEY', 'secret', 'token', 'api_key', 'Api-Key', 'api key', 'access-key', 'private_key', 'authorization', 'bearer', 'credential', 'db-credentials']) {
    for (const separator of ['=', ': ']) {
      const text = `${key}${separator}placeholder123`
      assert.equal(scrubProjectText(text, cwd), `${key}${separator}…`, text)
    }
  }
  for (const text of ['PASSWORD="two placeholder words"', "DB_PASS='two placeholder words'", 'Authorization: Bearer abc123', 'DATABASE_URL=postgres://u:pw@db:5432/x']) {
    const shown = scrubProjectText(text, cwd)
    assert.ok(!/placeholder|abc123|u:pw/.test(shown), shown)
  }
  assert.equal(scrubProjectText('count=7 monkey: banana', cwd), 'count=7 monkey: banana')
  assert.equal(scrub('PASSWORD=placeholder'), 'PASSWORD=…')
  assert.equal(scrubText('TOKEN: placeholder'), 'TOKEN: …')
  assert.equal(scrubProjectText('PASSWORD=shortplaceholder', cwd, 16), 'PASSWORD=…')
})

test('project line scrubbing preserves comments, regex literals, slash runs and URL paths', () => {
  for (const text of ['// TODO fix', '/// docs', '/', '////', 's.replace(/\\d+/g, 1)', 's.replace(/word/g, 1)', 'https://example.com/docs/page']) assert.equal(scrubProjectText(text, cwd), text)
  assert.equal(scrubProjectText('/Users/jane/proj/src/a.ts', cwd), 'src/a.ts')
  assert.equal(scrubProjectText('~/notes.txt', cwd), 'notes.txt')
  assert.equal(scrubProjectText('/etc/config/app.conf', cwd), 'app.conf')
})

test('relative paths reach the phone as written, in code, diff lines and prose', () => {
  // A slash glued to a relative prefix (`..`, `.`, a glob, a closing bracket) continues that path; it never starts one.
  for (const text of [
    "const { health } = require('../src/health');",
    "+const { health } = require('../src/health');",
    "import x from './lib/util'",
    'Create it again, but require ../src/health instead.',
    'See ../../packages/ui/src/index.ts.',
    'node --test ./test/health.test.js',
    'Run the specs in src/**/test/*.ts and skip **/node_modules/**.',
    'const file = `${root}/src/health.js`',
    'cat $(pwd)/src/health.js',
    'cat ${dirs[0]}/src/health.js',
    'open dirs[0]/src/health.js',
    'node src/../lib/util.js',
    'Edit src/server/index.ts and ./test/health.test.ts.',
    '-import { route } from "../../api/routes/v1"',
    String.raw`dir ..\src\health`,
  ]) {
    assert.equal(scrubProjectText(text, cwd), text, text)
    assert.equal(scrubText(text), text, text)
  }
})

test('an absolute path is still shortened at every place one can begin', () => {
  assert.equal(scrubProjectText("require('/Users/jane/other/health')", cwd), "require('health')")
  assert.equal(scrubProjectText('const p = "/Users/jane/proj/src/a.ts"', cwd), 'const p = "src/a.ts"')
  assert.equal(scrubProjectText('--out=/Users/jane/secret/a.txt', cwd), '--out=a.txt')
  assert.equal(scrubProjectText('(see /etc/config/app.conf)', cwd), '(see app.conf)')
  assert.equal(scrubProjectText('+/Users/jane/other/x.ts', cwd), '+x.ts')
  assert.equal(scrubText('Saved to /Users/jane/notes/a.md.'), 'Saved to ….')
  // A full stop glued to a path is punctuation, not a relative prefix.
  assert.equal(scrubText('Saved file.txt./Users/jane/secret/a.txt'), 'Saved file.txt.…')
  assert.equal(scrubText('Loading.../home/jane/.ssh/id_rsa'), 'Loading...…')
  assert.equal(scrubText(String.raw`Wrote C:\Users\jane\acme\a.txt`), 'Wrote …')
})

test('quoted secret keys and values are redacted in structured output', () => {
  assert.equal(scrubProjectText('{"password": "placeholder", "DB_TOKEN": "short"}', cwd), '{"password": …, "DB_TOKEN": …}')
})

test('an ordinary absolute path ending in a regex flag is still a path', () => {
  assert.equal(scrubProjectText('/tmp/g', cwd), 'g')
  assert.equal(scrubProjectText('/tmp', cwd), '/tmp')
  assert.equal(scrubProjectText('s.replace(/word/g, 1)', cwd), 's.replace(/word/g, 1)')
})

test('credentialed URLs keep their host when schemes or usernames resemble secret keys', () => {
  for (const text of ['token://demo:placeholder@db/x', 'postgres://password:placeholder@db/x']) {
    assert.match(scrubProjectText(text, cwd), /^[a-z]+:\/\/…@db\/x$/)
  }
})

test('URL authorities cannot bypass key-shaped string redaction', () => {
  for (const text of ['https://sk-abcdefghijklmnop.example.com/docs', 'redis://ghp_abcdefghijklmnop:6379/x', `https://${'a'.repeat(40)}.example.com/docs`]) {
    const shown = scrubProjectText(text, cwd)
    assert.ok(!/sk-abcdefghijklmnop|ghp_abcdefghijklmnop|a{40}/.test(shown), shown)
    assert.ok(shown.startsWith(text.split('://')[0]! + '://'), shown)
  }
})

test('OAT02 runner credentials are scrubbed without changing ordinary prefix words', () => {
  const runnerToken = 'oat02-' + 'EXAMPLE'.repeat(3)
  assert.equal(scrubProjectText(`runner ${runnerToken}`, cwd), 'runner …')
  assert.equal(scrubProjectText(`runner ${'sk-ant-oat01-' + 'EXAMPLE'.repeat(3)}`, cwd), 'runner …')
  assert.equal(scrubProjectText(`runner ${'sk-ant-oat02-' + 'EXAMPLE'.repeat(3)}`, cwd), 'runner …')
  assert.equal(scrubProjectText('runner oat02-mode', cwd), 'runner oat02-mode')
})

test('camelCase secret key names are redacted without changing ordinary assignments', () => {
  for (const key of ['accessToken', 'refreshToken', 'clientSecret', 'dbPassword']) assert.equal(scrubProjectText(`{"${key}":"shortplaceholder"}`, cwd), `{"${key}":…}`)
  assert.equal(scrubProjectText('compass=north tokenizer=plain', cwd), 'compass=north tokenizer=plain')
})

test('pairing and sign-in fields stay on the desk even when their values are short', () => {
  for (const key of ['pairingCode', 'invite_code', 'device-code', 'userCode', 'verificationCode', 'oneTimeCode', 'recovery_code', 'authCode', 'OTP', 'totp', 'code_verifier', 'pushKey']) {
    const field = `${key}=123456`
    assert.equal(scrubText(field), `${key}=…`)
    assert.equal(scrubProjectText(`{"${key}":"123456","ok":true}`, cwd), `{"${key}":…,"ok":true}`)
    assert.deepEqual(commandForApproval(`send --${field}`, cwd, null, () => false), { text: '', whole: false })
  }
  const ordinary = 'exitCode=1 status_code=OK publicKey=sample code=ok'
  assert.equal(scrubText(ordinary), ordinary)
})

test('ordinary assignments cannot hide nested secret assignments or URL query tokens', () => {
  assert.equal(scrubProjectText('https://example.com/docs?foo=1&token=shortplaceholder', cwd), 'https://example.com/docs?foo=1&token=…')
  assert.equal(scrubProjectText('message="PASSWORD=shortplaceholder"', cwd), 'message="PASSWORD=…"')
})


test('command titles unwrap quoted shell scripts before applying the existing stopping rule', () => {
  assert.equal(commandTitle('/bin/zsh -lc "npm install left-pad"'), 'npm install left-pad')
  assert.equal(commandTitle("bash -lc 'pnpm test && pnpm build'"), 'pnpm test')
  for (const shell of ['sh', 'bash', 'zsh', 'dash', 'fish']) {
    for (const flags of ['-c', '-lc', '-ic', '-l -c']) assert.equal(commandTitle(`${shell} ${flags} 'pnpm test'`), 'pnpm test')
  }
  assert.equal(commandTitle('zsh -lc "API_KEY=x curl …"'), 'a command')
  assert.equal(commandTitle('bash -c "git status --short"'), 'git status')
})

test('command titles use the basename of the first program path only', () => {
  assert.equal(commandTitle('/usr/bin/git status'), 'git status')
  assert.equal(commandTitle('./script/x'), 'x')
  assert.equal(commandTitle('../script/check src/file.ts'), 'check')
  assert.equal(commandTitle('bin/check --token placeholder'), 'check')
  assert.equal(commandTitle('API_KEY=placeholder /usr/bin/git status'), 'a command')
})

test('empty and unparseable shell wrappers have no invented command title', () => {
  for (const command of ['', 'zsh -lc ""', "bash -c '   '", 'zsh -lc', 'bash -c unquoted', 'zsh -lc "unterminated', "bash -lc 'pnpm test' extra", "bash -lc 'pnpm test' && another-command"]) {
    assert.equal(commandTitle(command), 'a command', command)
  }
})

test('phone approval text shows the unwrapped script with chains, quotes and project paths intact', () => {
  assert.deepEqual(commandForApproval(`/bin/zsh -lc 'pnpm test && cat "${cwd}/src/a.ts"'`, cwd, '/Users/jane', () => false), {
    text: 'pnpm test && cat "./src/a.ts"', whole: true,
  })
  assert.deepEqual(commandForApproval(String.raw`bash -lc "printf \"hello\""`, cwd, '/Users/jane', () => false), {
    text: 'printf "hello"', whole: true,
  })
  assert.deepEqual(commandForApproval("bash -lc 'printf \\d'", cwd, '/Users/jane', () => false), {
    text: 'printf \\d', whole: true,
  })
})

test('phone approval text refuses secret-bearing or unparseable wrappers', () => {
  for (const command of ['zsh -lc "API_KEY=x curl …"', 'bash -c "unterminated', "bash -c 'pnpm test' extra"]) {
    assert.deepEqual(commandForApproval(command, cwd, '/Users/jane', () => false), { text: '', whole: false })
  }
})

test('phone approval text masks the account in home paths', () => {
  for (const [command, home, expected] of [
    [String.raw`cat /Users/Jane\ Doe/notes.txt`, '/Users/Jane Doe', 'cat ~/notes.txt'], // hd-secrets-ok: made up
    ['cat "/USERS/JANE DOE/notes.txt"', '/Users/Jane Doe', 'cat "~/notes.txt"'],
    [String.raw`type c:/USERS/Jane\notes.txt`, String.raw`C:\Users\Jane`, String.raw`type ~\notes.txt`],
    ['cat ~jane/notes.txt', '/Users/jane', 'cat ~/notes.txt'],
  ] as const) assert.deepEqual(commandForApproval(command, cwd, home, () => false), { text: expected, whole: true })
})

test('phone approvals mask the macOS temporary root and still screen the path under it', () => {
  const folder = `/var/folders/q7/${'a0bcd9'.repeat(5)}/T`
  for (const root of [folder, `/private${folder}`]) {
    for (const [given, shown] of [
      [`rm -rf ${root}/some-test-folder`, 'rm -rf $TMPDIR/some-test-folder'],
      [`rm -rf "${root}/test leftovers"`, 'rm -rf "$TMPDIR/test leftovers"'],
      [`ls ${root}`, 'ls $TMPDIR'],
    ] as const) assert.deepEqual(commandForApproval(given, cwd, null, () => false), { text: shown, whole: true })
    const token = 'notHex7'.repeat(7)
    for (const path of [`${root}/${token}`, `${root}/${'12ab'.repeat(16)}`, `${root}-other/some-test-folder`]) {
      assert.deepEqual(commandForApproval(`rm -rf "${path}"`, cwd, null, () => false), { text: '', whole: false })
    }
    assert.deepEqual(commandForApproval(`tool --access-token "${root}/replyRefusalIsVisibleIndependentlyOfComposerRecovery"`, cwd, null, () => false), { text: '', whole: false })
  }
})

test('phone approval text distinguishes long test names and paths from credentials', () => {
  const name = 'replyRefusalIsVisibleIndependentlyOfComposerRecovery'
  for (const command of [
    `xcodebuild test -only-testing:LeadKitTests/SessionControlsTests/${name}`,
    `swift test --filter ${name}`,
    'node --test packages/server/test/fixtures/session-controls/reply-refusal.test.js',
  ]) {
    assert.deepEqual(commandForApproval(command, cwd, null, () => false), { text: command, whole: true })
  }
  for (const secret of [
    'sk-abcdefghijklmnop', // hd-secrets-ok: a synthetic key shape
    'TOKEN=example',
    'notHex7'.repeat(7),
    'Nb9czDE4b8yRwqYK5Vrc/vdskgH56xr0OhUaeKjI3ju',
    `tests/${'12ab'.repeat(16)}/test.swift`,
    `tests/${'AaBbCcDd'.repeat(8)}/test.swift`,
  ]) {
    assert.deepEqual(commandForApproval(`echo "${secret}"`, cwd, null, () => false), { text: '', whole: false })
  }
  assert.deepEqual(commandForApproval(`node cli.js --access-token "${name}"`, cwd, null, () => false), { text: '', whole: false })
  assert.deepEqual(commandForApproval(`git show ${'12ab'.repeat(10)}`, cwd, null, () => false), { text: 'git show …', whole: true })
})

test('the home directory never becomes a project display name', () => {
  assert.equal(folderName(homedir()) === null, true)
  assert.equal(folderName(`${homedir()}/`) === null, true)
  assert.equal(folderName('/workspace/alpha'), 'alpha')
})

test('a cookie header is a secret whole: every pair in it, in a command, in output and in a title', () => {
  for (const [text, gone] of [
    ['curl -H "Cookie: sid=abc123; theme=dark" https://example.com/api', ['sid=abc123', 'abc123', 'theme=dark']],
    ['< Set-Cookie: session=s3cr3t; Path=/; HttpOnly', ['s3cr3t', 'session=']],
    ['cookie: a=1; b=2\nnext line stays', ['a=1', 'b=2']],
  ] as const) {
    const cleaned = scrubText(text)
    for (const leak of gone) assert.ok(!cleaned.includes(leak), `${leak} in ${cleaned}`)
    assert.ok(!scrub(text).includes(gone[0]), scrub(text))
  }
  // What follows the header's value is kept: the closing quote and the rest of the command, and the next line.
  // The quote that ends the header cannot be told from one inside a pair's value, so the rest of the line goes with it.
  assert.equal(scrubText('curl -H "Cookie: sid=abc123; theme=dark" https://example.com/api'), 'curl -H "Cookie: …')
  assert.match(scrubText('cookie: a=1; b=2\nnext line stays'), /next line stays$/)
})

test('every key shape the desk’s own credential screen knows is taken out of what a phone is sent', () => {
  for (const [text, secret] of [
    ['upload --profile ci AKIAIOSFODNN7EXAMPLE', 'AKIAIOSFODNN7EXAMPLE'], // hd-secrets-ok: a made-up lookalike the cleaning must take out
    ['token is eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLXZhbHVlLTEyMw here', 'eyJhbGciOiJIUzI1NiJ9'], // hd-secrets-ok: a made-up lookalike the cleaning must take out
    ['token is eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLXZhbHVlLTEyMw here', 'eyJzdWIiOiIxMjM0In0'], // hd-secrets-ok: a made-up lookalike the cleaning must take out
    ['refresh ghr_abcdefghijklmnopqrstuvwxyz0123456789 now', 'ghr_abcdefghijklmnopqrstuvwxyz0123456789'], // hd-secrets-ok: a made-up lookalike the cleaning must take out
    ['curl -H "x-api-key: k-123456" https://example.com', 'k-123456'],
  ] as const) {
    for (const cleaned of [scrubText(text), scrub(text, 400)]) assert.ok(!cleaned.includes(secret), `${text} → ${cleaned}`)
  }
  assert.match(scrubText('upload --profile ci AKIAIOSFODNN7EXAMPLE'), /^upload --profile ci …$/) // hd-secrets-ok: a made-up lookalike the cleaning must take out
})

// What a secret's or a cookie's name is followed by is either a shape read whole, or everything to the end of its line.
const HIDES = [
  // A cookie's value is a list of pairs in whatever quoting its printer used: the rest of the line goes.
  ['Set-Cookie: sid="abc123def"; Path=/', ['abc123def', 'Path=/']],
  ['{"cookie":"sid=abc123def; theme=dark"}', ['abc123def', 'theme=dark']],
  ["'set-cookie': [ 'sid=abc123def; Path=/' ]", ['abc123def']],
  ["cookie: 'sid=abc123def',", ['abc123def']],
  ['Cookie: sid="abc123def"; uid=777', ['abc123def', '777']],
  // A header's value runs to the end of its line, whatever scheme word it begins with.
  ['Authorization: Token abc123def', ['abc123def']],
  ['Authorization: Digest username="jane", response="abc123def"', ['abc123def', 'jane']],
  ['x-api-key: live abc123def', ['abc123def']],
  ['token: abc123def and more', ['abc123def', 'and more']],
  // A quote that never closes, and a value that goes on past where a plain one would end.
  ['password="abc123def ghi', ['abc123def', 'ghi']],
  ['password=abc"123def ghi"', ['123def', 'ghi']],
  ['authorization=Bearer abc123def', ['abc123def']],
  ['token=Token abc123def', ['abc123def']],
  ['password=my abc123def phrase', ['abc123def', 'phrase']],
  // A name inside JSON that is itself inside a string: the quote after it is escaped, once or more.
  ['body: "{\\"password\\":\\"abc123def\\"}"', ['abc123def']],
  ['{\\"cookie\\":\\"sid=abc123def\\"}', ['abc123def']],
  ['{\\\\\\"api_key\\\\\\":\\\\\\"abc123def\\\\\\"}', ['abc123def']],
  // A line break or a tab that is written out, not real, stands right before the name: in a command, in a string.
  ["printf 'GET /\\r\\nCookie: sid=abc123def'", ['abc123def']],
  ['"ok\\npassword=abc123def"', ['abc123def']],
  ['x\\tapi_key=abc123def', ['abc123def']],
  ['log\\rtoken: abc123def', ['abc123def']],
  // White space that is written out, between the name's closing quote and the colon, at any depth of escaping.
  ["printf '%s' '{\\\"password\\\"\\t:\\\"abc123def\\\"}'", ['abc123def']],
  ['{\\"cookie\\" \\n : \\"sid=abc123def\\"}', ['abc123def']],
  ['{\\\\\\"secret\\\\\\"\\\\\\t\\\\\\r:\\\\\\"abc123def\\\\\\"}', ['abc123def']],
  ['password\\t=abc123def', ['abc123def']],
  ["secret='abc123def", ['abc123def']],
] as const

test('a secret or a cookie whose value is not a shape read whole loses the rest of its line, and nothing after that line', () => {
  for (const [text, secrets] of HIDES) {
    for (const [how, cleaned] of [['text', scrubText(text)], ['title', scrub(text, 400)], ['with a line after', scrubText(`${text}\nthe next line stays`)]] as const) {
      for (const secret of secrets) assert.ok(!cleaned.includes(secret), `${how}: ${text} → ${cleaned}`)
    }
    assert.match(scrubText(`${text}\nthe next line stays`), /the next line stays$/, text)
  }
  // The shapes that are read whole keep what follows them on the line.
  assert.equal(scrubText('PASSWORD="hunter2 x"'), 'PASSWORD=…')
  assert.equal(scrubText('{"token":"abc123","user":"jane"}'), '{"token":…,"user":"jane"}')
  assert.equal(scrubText('api_key=abc123def; next=1'), 'api_key=…; next=1')
  assert.equal(scrubText('message="PASSWORD=hunter2"'), 'message="PASSWORD=…"')
  assert.equal(scrubText('password: hunter2'), 'password: …')
  // A plain value with more words after it may go on, as a scheme and its credential do: the line ends there.
  assert.equal(scrubText('authorization=Bearer abc123def'), 'authorization=…')
  assert.equal(scrubText('password=hunter2 --verbose'), 'password=…')
  // Cleaning what was already cleaned changes nothing: a line is cleaned once as its message and again as a search hit.
  for (const [text] of HIDES) assert.equal(scrubText(scrubText(text)), scrubText(text), text)
  assert.equal(scrubText('{"token":…,"user":"jane"}'), '{"token":…,"user":"jane"}')
  // The mark is no cover for what follows it: a value that begins with it and goes on is hidden like any other.
  assert.equal(scrubText('Cookie: … sid=abc123def'), 'Cookie: …')
  assert.equal(scrubText('Authorization: … abc123def'), 'Authorization: …')
  assert.equal(scrubText('password=… abc123def'), 'password=…')
  assert.equal(scrubText('PASSWORD="hunter2 x" abc123def'), 'PASSWORD=…')
  // A value in quotes over two lines is hidden to its closing quote and on to the end of that line, not only on its first line.
  assert.equal(scrubText('password="first-part\nabc123def" is set\nthe next line stays'), 'password=…\nthe next line stays')
  assert.equal(scrubText('{"token": "first\nabc123def", "user": "jane"}'), '{"token": …, "user": "jane"}')
})

test('a name that only looks like one after a written-out break is left alone when it is no secret’s', () => {
  // `\nname=` is `name`, which is nobody's secret; and a word that really begins with n, r or t is still read as it is.
  assert.equal(scrubText('"ok\\nname=Jane"'), '"ok\\nname=Jane"')
  assert.equal(scrubText('retries=3 timeout=30'), 'retries=3 timeout=30')
  assert.equal(scrubText('token=abc123def'), 'token=…')
})

test('an address is found by reading each character a few times, however long the run it stands in', () => {
  // The rule as it was written, kept here as the measure of what the reading must find.
  const before = /[^\s@<>()"']+@[^\s@<>()"']+\.[^\s@<>()"']+/g
  for (const text of [
    'mail dev@example.com today', 'dev@example.com', 'a@b', 'a@b.', 'a@.b', 'a@b.c.', '@example.com', 'x @example.com', 'dev@@example.com', 'a@b.c@d.e',
    'a@b@c.d', '<dev@example.com>', '("dev@example.com")', 'one@example.com two@acme.dev', 'no address here', 'trailing@', 'a.b.c@d-e.f.g/h?i=j', 'dev@example.com\njane@acme.dev',
    'a@b.c d@e', 'x'.repeat(50) + '@example.com' + 'y'.repeat(50), '@@@', 'a@b.c@', '.@..', 'a@b..c', 'a@..b', 'a@b.c.d.', 'a@.b.c', 'a@a@a@a.b',
    'no.dot.before@sign', 'a.b@c', 'x@y.z'.repeat(4),
  ]) assert.equal(withoutAddresses(text), text.replace(before, '…'), JSON.stringify(text))
  // The work is counted, not timed: characters looked at, against the length of the text.
  for (const [what, make] of [
    ['one long run', (n: number) => 'x'.repeat(n)], ['a long run and then an address', (n: number) => `${'x'.repeat(n)}@example.com`], ['an address and then a long run', (n: number) => `dev@${'x'.repeat(n)}`],
    ['at signs all the way', (n: number) => 'a@'.repeat(n / 2)], ['dots all the way', (n: number) => 'a.'.repeat(n / 2)], ['many addresses', (n: number) => 'dev@example.com '.repeat(n / 16)],
  ] as const) {
    for (const n of [20_000, 200_000]) {
      const work = { steps: 0 }
      withoutAddresses(make(n), work)
      assert.ok(work.steps <= 3 * (n + 16), `${what}, ${n} characters: ${work.steps} steps`)
      // And it is counted: the run before an address is read once, back from the sign.
      if (what === 'a long run and then an address') assert.ok(work.steps >= n, `${work.steps} steps were counted for ${n} characters`)
    }
  }
})

// Three more rules were each one pattern that began again at every word of a long run and read to its end: a name
// before `=` or `:`, a link's scheme, and a link's credentials. Each is now read in one pass. The patterns as they
// were written are kept here as the measure of what the reading must find.
const NAME_BEFORE = /\b([a-z][a-z0-9_-]*(?:[ \t]+key)?(?:\\*["'])?(?:[ \t]|\\+[tnr])*(?:=|:(?!\/\/))[ \t]*)/gi
const LINK_BEFORE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`)\]]+/gi
const REGEX_BEFORE = /(?<![\w/])\/(?:\\.|[^\\/\r\n])+\/[dgimsuvy]*(?=[\s,);.\]}]|$)/g
const PATH_BEFORE = /(?<![\w:/*)\]}])(?<!(?:^|[\s"'`(\[{<>=,;|&/])\.{1,2})(?:[A-Za-z]:\\[^\s"'`)<>{}\[\]\\/]+(?:\\[^\s"'`)<>{}\[\]\\/]+)+|~\/[^\s"'`)<>{}\[\]\\/]+(?:\/[^\s"'`)<>{}\[\]\\/]+)*|\/(?:[^\s"'`)<>{}\[\]\\/]+\/)+[^\s"'`)<>{}\[\]\\/]+)/g
const TOKEN_BEFORE = new RegExp(`${LINK_BEFORE.source}|${REGEX_BEFORE.source}|${PATH_BEFORE.source}`, 'gi')
const CREDENTIALS_BEFORE = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi

/** Many short texts made of the pieces these rules turn on, the same ones at every run. */
const madeTexts = (count: number): string[] => {
  const pieces = ['a', 'n', 't', 'r', 'k', 'key', 'KEY', 'e', 'y', 'Z', '0', '9', '_', '-', '.', '+', '\\', '\\\\', '"', "'", '`', '=', ':', '/', '//', '://', ' ', '  ', '\t', '\n', '\r\n', '@', '#', '?',
    '(', ')', '[', ']', '{', '}', '<', '>', '*', ',', ';', '~', '~/', 'C:\\', 'http', 'https', 'ssh', 'password', 'Cookie', 'token', 'x', 'é', '\u00a0', '\u2028', 'g', 'i', '|', '&', '!',
    '/a/b', '/srv', 'ab://', 'u@h', 'a://b@', '://x', 'k=', 'n:']
  let seed = 0x9e3779b9
  const next = (): number => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  return Array.from({ length: count }, () => Array.from({ length: 1 + Math.floor(next() * 22) }, () => pieces[Math.floor(next() * pieces.length)]!).join(''))
}
const WRITTEN = [
  'password=hunter2', 'api key: abc', 'api  key = abc', 'x-api-key=abc', '9-api-key=abc', '9a_b-token: x', '"password":"x"', '\\"password\\"\\t:\\"x\\"', 'printf \'GET /\\r\\nCookie: sid=abc\'', 'a\\n\\n\\n=b', 'a\\n key=b',
  'see https://example.com/a/b?c=d and ssh://git@example.com/repo.git', 'https://dev:hunter2@example.com/x', 'a://b@c d://e@f', 'x-http://host/a', 'http:// nothing', 'a.b+c-d://e', '9http://x', '_http://x', 'http://://',
  'at /srv/app/server.log and ~/notes/today.md', 'replace(/a\\/b/g, "x") then /v1/orders/42', 'C:\\Users\\jane\\proj\\a.ts', 'time: 10:30', 'url: http://example.com', 'key=', ':', '=', '', 'a:// b', 'a://b://c://d@e',
]
const namesOf = (matches: Iterable<{ index: number; 0?: string; prefix?: string }>): [number, string][] => [...matches].map(one => [one.index, one.prefix ?? one[0]!])
const tokensOf = (matches: Iterable<{ index: number; 0?: string; token?: string }>): [number, string][] => [...matches].map(one => [one.index, one.token ?? one[0]!])

test('a name, a link and a link’s credentials are found as the patterns found them', () => {
  const texts = [...WRITTEN, ...madeTexts(30_000)]
  for (const text of texts) {
    assert.deepEqual(namesOf(assignmentKeys(text)), namesOf(text.matchAll(NAME_BEFORE)), `names in ${JSON.stringify(text)}`)
    assert.deepEqual(tokensOf(textTokens(text)), tokensOf(text.matchAll(TOKEN_BEFORE)), `tokens in ${JSON.stringify(text)}`)
    const edits: [number, number, number][] = [], expected: [number, number, number][] = []
    const before = text.replace(CREDENTIALS_BEFORE, (match: string, scheme: string, at: number) => { expected.push([at, at + match.length, scheme.length + 2]); return `${scheme}…@` })
    assert.equal(withoutUrlCredentials(text, (from, to, size) => edits.push([from, to, size])), before, `credentials in ${JSON.stringify(text)}`)
    assert.deepEqual(edits, expected, `edits in ${JSON.stringify(text)}`)
  }
  // The made texts do reach the rules: a test that compared nothing with nothing would pass too.
  const found = (count: (text: string) => number): number => texts.reduce((sum, text) => sum + count(text), 0)
  const reach = [found(text => [...text.matchAll(NAME_BEFORE)].length), found(text => [...text.matchAll(TOKEN_BEFORE)].length), found(text => [...text.matchAll(CREDENTIALS_BEFORE)].length)]
  assert.ok(reach[0]! > 5000 && reach[1]! > 5000 && reach[2]! > 500, `names, tokens, credentials found: ${reach.join(', ')}`)
})

/** How long one reading of 200,000 characters may take. Loose on purpose: it is there to catch a square, not a slow day. */
const CLOCK_BAR_MS = 5000

test('a name, a link and a link’s credentials are read in work that grows with the text, not with its square', () => {
  const runs = [
    ['words joined by hyphens', (n: number) => 'a-'.repeat(n / 2)], ['words joined by dots', (n: number) => 'a.'.repeat(n / 2)], ['words joined by plus signs', (n: number) => 'a+'.repeat(n / 2)],
    ['line breaks written out', (n: number) => `a${'\\n'.repeat(n / 2)}`], ['tabs written out with spaces', (n: number) => `a${'\\t '.repeat(n / 3)}`], ['backslashes', (n: number) => `a${'\\'.repeat(n)}`],
    ['one long word', (n: number) => 'x'.repeat(n)], ['a long scheme and no link', (n: number) => `${'a.'.repeat(n / 2)}://`], ['links with nobody in them', (n: number) => 'a://b '.repeat(n / 6)],
    ['a long scheme and then credentials', (n: number) => `${'a-'.repeat(n / 2)}://user@host`], ['schemes in a row', (n: number) => 'a://'.repeat(n / 4)], ['many names', (n: number) => 'port=1 '.repeat(n / 7)],
    ['spaces', (n: number) => `a${' '.repeat(n)}`], ['many links', (n: number) => 'https://example.com/a '.repeat(n / 22)],
  ] as const
  const counted = { names: 0, tokens: 0, credentials: 0 }
  for (const [what, make] of runs) {
    for (const n of [20_000, 200_000]) {
      const text = make(n)
      const names = { steps: 0 }, tokens = { steps: 0 }, credentials = { steps: 0 }
      const took = { names: 0, tokens: 0, credentials: 0 }
      const timed = (rule: keyof typeof took, read: () => void): void => { const began = performance.now(); read(); took[rule] = performance.now() - began }
      timed('names', () => { for (const _ of assignmentKeys(text, names)) { /* read to the end */ } })
      timed('tokens', () => { for (const _ of textTokens(text, tokens)) { /* read to the end */ } })
      timed('credentials', () => { withoutUrlCredentials(text, undefined, credentials) })
      for (const [rule, work] of [['names', names], ['tokens', tokens], ['credentials', credentials]] as const) {
        assert.ok(work.steps <= 6 * (text.length + 16), `${rule}, ${what}, ${text.length} characters: ${work.steps} steps`)
        counted[rule] = Math.max(counted[rule], work.steps / text.length)
        // The clock too, with room for a busy computer: these take milliseconds, where a pattern took from twenty
        // seconds to over a minute on the hyphen and dot runs at this length.
        if (n === 200_000) assert.ok(took[rule] < CLOCK_BAR_MS, `${rule}, ${what}, ${text.length} characters: ${Math.round(took[rule])} ms`)
      }
    }
  }
  // And the steps are counted: somewhere each rule read most of a text.
  for (const [rule, most] of Object.entries(counted)) assert.ok(most >= 0.5, `${rule}: at most ${most} steps a character were counted`)
})

test('the whole cleaning of a long run stays within the clock’s bar', () => {
  for (const [what, text] of [['hyphens', 'a-'.repeat(100_000)], ['dots', 'a.'.repeat(100_000)], ['one word', 'x'.repeat(200_000)], ['line breaks written out', '\\n'.repeat(100_000)], ['at signs', 'a@'.repeat(100_000)]] as const) {
    const began = performance.now()
    scrubText(text, Infinity)
    const took = performance.now() - began
    assert.ok(took < CLOCK_BAR_MS, `${what}: ${Math.round(took)} ms`)
  }
})

