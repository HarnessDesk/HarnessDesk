/** What somebody reads in a conversation from a phone or the page: links that can be opened, and files by a name (D136). */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { approvalId, sessionId, type Approval } from '@harnessdesk/protocol'
import { scrub, scrubAnswer, scrubBrief, scrubOutput, scrubStrict, scrubText, scrubTextStrict, scrubWords } from '../src/phone-redact.js'
import { assessApproval } from '../src/phone-thread.js'

const CWD = '/Users/jane/work/shop', MAIN = '/Users/jane/code/shop', HOME = '/Users/jane'
const missing = (): never => { throw Object.assign(new Error('Missing'), { code: 'ENOENT' }) }
const READ = {
  answer: (text: string) => scrubAnswer(text, [CWD, MAIN, HOME], missing).markdown,
  words: (text: string) => scrubWords(text, [CWD, MAIN, HOME], missing).markdown,
} as const
const each = (cases: readonly (readonly [text: string, shown: string])[]): void => {
  for (const [how, read] of Object.entries(READ)) for (const [text, shown] of cases) {
    assert.equal(read(text), shown, `${how}: ${text}`)
    assert.equal(read(shown), shown, `${how}, cleaned once more: ${text}`)
  }
}
const whole = (links: readonly string[]): void => each(links.map(link => [link, link] as const))
const cut = (links: readonly string[]): void => {
  // A program's output is read too. A named secret takes the rest of its line with it, as it does everywhere.
  for (const [how, read] of Object.entries({ ...READ, output: (text: string) => scrubOutput(text, CWD) })) for (const link of links) {
    assert.ok([`See ${new URL(link).origin}/… now`, `See ${new URL(link).origin}/…`].includes(read(`See ${link} now`)), `${how}: ${link} is ${read(`See ${link} now`)}`)
  }
}

test('a link stays whole when nothing in it looks like a key', () => {
  whole([
    'https://example.com', 'https://example.com/', 'https://example.com/runbook/nightly', '[the runbook](https://example.com/runbook/nightly)', '<https://docs.example.com/guides/getting-started>',
    'https://github.com/acme/shop/pull/2916', 'https://github.com/acme/shop/pull/2916/files#r1234567890', 'https://github.com/acme/shop/issues/2979#issuecomment-1234567890',
    'https://github.com/acme/shop/blob/main/packages/server/src/phone-redact.ts#L10-L20', 'https://github.com/acme/shop/blob/main/src/hooks/useOrders.ts#L12',
    'https://github.com/acme/shop/commit/488f59937d221d1ad5a802bad279c3a7999fc526', 'https://github.com/acme/shop/commit/488f599', 'https://github.com/acme/shop/blob/488f59937d221d1ad5a802bad279c3a7999fc526/src/index.ts#L10-L20',
    'https://github.com/acme/shop/releases/tag/v2.1.0', 'https://github.com/acme/shop/compare/v2.0.0...v2.1.0', 'https://www.npmjs.com/package/@types/node', 'https://github.com/qxzvby/shop', 'https://git.example.com/qxzvby/shop/issues/4', 'https://nodejs.org/api/fs.html#file-descriptors',
    'https://example.com/blog/2026/12/29/what-changed-in-the-checkout', 'https://example.com/docs/i18n/README.md', 'https://example.com/search?q=order+numbers&page=2', 'https://example.com/a?tab=readme#usage',
    'http://localhost:5173/orders/42', 'http://127.0.0.1:3000/', 'http://localhost:5173/orders?page=2', 'https://example.com/caf%C3%A9/%E8%AE%A2%E5%8D%95', 'https://example.com/login', 'https://example.com/wiki/Order_(sales)',
  ])
  each([
    ['Read https://example.com/runbook/nightly.', 'Read https://example.com/runbook/nightly.'], ['**https://example.com/a/b**', '**https://example.com/a/b**'],
    ['| [PR](https://github.com/acme/shop/pull/3) | https://example.com/a |', '| [PR](https://github.com/acme/shop/pull/3) | https://example.com/a |'],
  ])
})

test('a link that could let somebody in, or carries a key, a name or a password, ends at its host', () => {
  cut([
    // Addresses to post to, whose last part is the secret, however short it is.
    'https://hooks.example.com/services/T024BE7LH/B0X4KQ1ZP/a8f3k2m9q4w7e1r5t6y8u2i3', 'https://hooks.example.com/hooks/catch/123456/abcdefg', 'https://example.com/api/webhooks/1234567890/notify', 'https://hook.eu1.example.com/orders',
    'https://example.com/webhook/orders', 'https://example.com/hooks/orders/nightly',
    // Links that let in whoever has them.
    'https://example.com/invite/orbit', 'https://example.com/invite/abcdefghijklmno', 'https://example.com/reset/velvet', 'https://example.com/password-reset/river', 'https://example.com/accept-invite/river', 'https://example.com/join/candle', 'https://join.example.com/candle',
    'https://example.com/verify/river', 'https://example.com/verify-email/river', 'https://example.com/confirm/river', 'https://example.com/login/river', 'https://example.com/magic/river', 'https://example.com/magic-link/river', 'https://example.com/token/river',
    'https://example.com/keys/river', 'https://example.com/key/river', 'https://example.com/share/river', 'https://example.com/s/river', 'https://example.com/s/river/report.pdf', 'https://example.com/#/invite/river', 'https://example.com/en/invite//river',
    'https://example.com/file/d/1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT/view', 'https://example.com/watch/dQw4w9WgXcQ', 'https://example.com/v1/keys/k9Xq2Lm7Zp4', 'https://example.com/x/k9xq2lm7', 'https://example.com/0b5c1e6e-2f4a-4c3d-9a51-7d0e4f6b8a12', 'https://example.com/n/4242-4242-4242-4242',
    // What follows the `?` or the `#`.
    'https://example.com/a?token=abc', 'https://example.com/a?code=482913', 'https://example.com/oauth/callback?code=x', 'https://example.com/a?page=2&sig=orders', 'https://example.com/a?x=k9Xq2Lm7', 'https://example.com/a?next=https%3A%2F%2Fexample.com', 'https://example.com/a?email=jane',
    'https://files.example.com/shop/report.pdf?X-Amz-Date=20261229T190000Z&X-Amz-Expires=300&X-Amz-Signature=0123456789abcdef', 'https://files.example.com/report.pdf?Expires=1767000000&Signature=orders', 'https://files.example.com/report.pdf?sv=2022-11-02&se=2026-12-29&sig=orders',
    'https://example.com/a#access_token=orders', 'https://example.com/a#k9Xq2Lm7Zp4', 'https://example.com/a?k9Xq2Lm7Zp4', 'https://example.com/a;jsessionid=orders',
    // Short addresses, and a meeting's.
    'https://acme.gg/orbit', 'https://ac.ly/orbit', 'https://meet.example.com/abc-defg-hij',
    // Where a name somebody made up may stand, a long run of letters is none.
    'https://github.com/acme/qzxkvbnwrtplmgfdqzxk', 'https://github.com/qzxkvbnwrtplmgfdqzxk/shop/pull/3', 'https://git.example.com/invite/orbit/pull/3', 'https://gitlab.com/-/invites/orbit', 'https://example.com/app/invite/-/orbit',
    // Written in another way.
    'https://example.com/x/%6B9%58q2%4Cm7Zp4', 'https://example.com/x/%256B9Xq2Lm7Zp4', 'https://example.com/%69nvite/river', 'https://example.com/a%2Finvite%2Friver', 'https://example.com/%zz', 'https://example.com/x/ｋ９Xq2Lm7Zp4',
    'https://example.com/users/jane@example.com', 'https://example.com/a?who=jane@example.com', 'https://example.com/sk-abcdefghijklmnop', // hd-secrets-ok: made up
    // A place on this computer inside a link.
    'http://localhost:5173/@fs/Users/jane/work/shop/src/a.ts', 'http://localhost:5173/@fs/Users/someone/x.ts',
  ])
  for (const link of ['https://jane:hunter2@example.com/runbook', 'https://jane@example.com/runbook', 'https://ghp_abcdefghijklmnop@example.com/acme/shop']) { // hd-secrets-ok: made up
    for (const [how, read] of Object.entries(READ)) assert.equal(read(link), 'https://example.com/…', `${how}: ${link}`)
  }
  each([
    ['[Join us](https://example.com/invite/orbit)', '[Join us](https://example.com/…)'],
    ['my seed phrase is https://example.com/orbit/velvet', 'my seed phrase is https://example.com/…'],
  ])
})

test('a file of the project goes by its path from the project’s folder', () => {
  each([
    [`${CWD}/src/File.ts:1184:27`, 'src/File.ts:1184:27'], [`See ${CWD}/src/a.ts, line 12.`, 'See src/a.ts, line 12.'], [`\`${CWD}/src/a b.ts:12\``, '`src/a b.ts:12`'], [`"${CWD}/src/a.ts"`, '"src/a.ts"'],
    [`[File.ts:12](${CWD}/src/File.ts:12)`, '[File.ts:12](src/File.ts:12)'], [`[a b](<${CWD}/docs/a b.md#L10-L20>)`, '[a b](<docs/a b.md#L10-L20>)'], [`[a b](${CWD}/docs/a%20b.md)`, '[a b](<docs/a b.md>)'],
    [`**${CWD}/src/a.ts**`, '**src/a.ts**'], [`at file://${CWD}/src/a.mjs:3:1`, 'at src/a.mjs:3:1'], ['~/work/shop/src/a.ts', 'src/a.ts'], [`${CWD}/app/[id]/page.tsx`, 'app/[id]/page.tsx'], [`file:${CWD}/src/a.ts`, 'file:src/a.ts'],
    ['```\n' + CWD + '/src/a.ts\n```', '```\nsrc/a.ts\n```'], [CWD, '…/shop'], ['`' + CWD + '/`', '`…/shop/`'],
    // Its main checkout is the same project in another place, and says so.
    [`${MAIN}/src/a.ts:12`, '…/src/a.ts:12'],
    // Up and out of the project is not in it.
    [`${CWD}/../other/plan.md`, '…/plan.md'],
  ])
  const spaced = '/Users/jane/My Shop'
  assert.equal(scrubAnswer(`It is in ${spaced}/src/a.ts:12 and "${spaced}/src/b.ts".`, [spaced, null, HOME], missing).markdown, 'It is in src/a.ts:12 and "src/b.ts".')
  assert.equal(scrubAnswer('See /Users/jane/taxes/2026.pdf', [HOME, null, HOME], missing).markdown, 'See …/2026.pdf', 'a chat in the home folder has no project to show')
})

test('any other place keeps the name of the file and the line, and says that the rest is left out', () => {
  each([
    ['/Users/jane/notes/plan.md', '…/plan.md'], ['~/notes/plan.md:12', '…/plan.md:12'], ['See (/var/log/nightly.log).', 'See (…/nightly.log).'], ['`/Users/jane/My Notes/plan b.md:12`', '`…/plan b.md:12`'], ['"/Users/jane/My Notes/plan b.md"', '"…/plan b.md"'],
    ['[plan](</Users/jane/My Notes/plan b.md#L12>)', '[plan](<…/plan b.md#L12>)'], ['[plan](/Users/jane/notes/plan.md:12)', '[plan](…/plan.md:12)'], ['C:\\Users\\jane\\notes\\plan.md:12', '…/plan.md:12'], ['C:/Users/jane/notes/plan.md', '…/plan.md'],
    ['file:///Users/jane/notes/plan.md', '…/plan.md'], ['*/Users/jane/notes/plan.md*', '*…/plan.md*'], ['Desktop: /Users/jane/Desktop/run-logs', 'Desktop: …'], ['vscode://file/Users/jane/notes/plan.md:12', 'vscode://file/…'],
    ['cat /etc/hosts', 'cat /etc/hosts'],
  ])
})

test('a place whose name is a key, a home folder or somebody’s name is hidden whole', () => {
  each([
    ['/Users/jane/.keys/x7K9m2P4q8W3z6V1b5N0', '…'], ['/Users/jane/.keys/k9Xq2Lm7Zp4.pem', '…'], ['/tmp/0b5c1e6e-2f4a-4c3d-9a51-7d0e4f6b8a12.log', '…'], ['/tmp/sk-abcdefghijklmnop', '…'], // hd-secrets-ok: made up
    [`${CWD}/keys/x7K9m2P4q8W3z6V1b5N0.pem`, 'keys/…'], ['/Users/jane', '…'], ['/Users/someone', '…'], ['/home/someone', '…'], ['C:\\Users\\someone', '…'], ['/Volumes/backup/jane', '…'],
    ['/tmp/agent/-Users-jane-work-shop', '…'], ['/srv/invite/orbit', '…'], ['[key](/Users/jane/.keys/x7K9m2P4q8W3z6V1b5N0)', '[key](…)'],
    // With a space in a folder's name nothing says where the path ends.
    ['It is in /Users/jane/My Notes/plan b.md', 'It is in … Notes/plan b.md'],
    // Not a place on this computer, and no route in code: as before.
    ['my recovery key is /Users/jane/notes/plan.md', 'my recovery key is …'],
  ])
  assert.equal(READ.answer('GET /v1/orders/97566'), 'GET …')
  // A program and its file are no folder with a space in its name, and are not told apart from one either.
  assert.equal(READ.answer('`/opt/tools/bin/node src/a.ts`'), '`… src/a.ts`')
  assert.equal(READ.answer('`/usr/bin/node src/a.ts`'), '`/usr/bin/node src/a.ts`')
})

test('a part of a request path after a word that lets somebody in is hidden whatever its length', () => {
  each([
    ['`GET /v1/keys/k9Xq2Lm7Zp4`', '`GET /v1/keys/…`'], ['`/invite/abcdefghijklmno`', '`/invite/…`'], ['`/v1/webhooks/orbit/velvet`', '`/v1/webhooks/…/…`'], ['`/v1/reset/river`', '`/v1/reset/…`'], ['`/v1/orders/k9xq2lm7`', '`/v1/orders/…`'],
    ['`/v1/login`', '`/v1/login`'], ['`/v1/orders/97566`', '`/v1/orders/97566`'], ['`/v1/invite/:code`', '`/v1/invite/:code`'], ['`/v1/keys/{id}/rotate`', '`/v1/keys/{id}/rotate`'], ['`/v2.1.0/orders/a1b2c3`', '`/v2.1.0/orders/a1b2c3`'],
  ])
  assert.equal(READ.words('GET /v1/keys/k9Xq2Lm7Zp4 200'), 'GET /v1/keys/… 200')
  // A link behind a path is no text that merely follows it.
  assert.equal(READ.words('GET /v1/login?next=https://example.com/invite/orbit 302'), 'GET /v1/login?… 302')
  for (const read of [...Object.values(READ), (text: string) => scrubOutput(text, CWD)]) for (const path of ['/v1/login?next=', '/v1/next=', 'to:/v1/next=', '*/v1/next=', '/Users/jane/x?']) {
    assert.ok(!read(`GET ${path}https://example.com/invite/orbit 302`).includes('orbit'), path)
  }
})

test('what is asked, a title, a note and a seat’s brief hide links and places as before', () => {
  const text = `See https://example.com/runbook/nightly and ${CWD}/src/a.ts`
  for (const clean of [scrub, scrubText, scrubStrict, scrubTextStrict]) assert.equal(clean(text), 'See https://example.com/… and …')
  assert.equal(scrubBrief(text).markdown, 'See https://example.com/… and …')
  for (const value of ['link: "https://example.com/runbook/nightly"', `file: "${CWD}/src/a.ts"`]) {
    const asked = assessApproval({ id: approvalId('ask'), sessionId: sessionId('s'), requestedAt: 1, type: 'permission', asks: 'tool', summary: 'Use a tool', facts: [{ label: 'Server', value: 'files' }, { label: 'Tool', value: 'open' }, { label: 'Arguments', value }],
      options: [{ id: 'yes', label: 'Allow', intent: 'approve' }, { id: 'no', label: 'Deny', intent: 'deny' }] } as unknown as Approval, CWD, { home: HOME, seat: 'Agent' })!
    assert.equal(asked.readable, false, 'what is hidden in a request keeps it on the desk')
    assert.ok(!/runbook|src/.test(JSON.stringify(asked.turn)))
  }
})

test('a text made only of link marks is read as plain text, soon, and hides every place', () => {
  for (const unit of ['[a](', '![a](', '\\[a](', `[a](${CWD}/a.ts) `, '[a](</Users/jane/My Notes/a b.md>) ']) for (const [how, read] of Object.entries(READ)) {
    const text = unit.repeat(Math.ceil(100_000 / unit.length)), from = performance.now(), shown = read(text), took = performance.now() - from
    assert.ok(took < 1_000, `${how}: ${unit} took ${Math.round(took)} ms`)
    assert.ok(!/jane|Notes/.test(shown), `${how}: ${unit}`)
  }
})

test('more words that let somebody in, codes and long numbers cut a link, and pages about them stay', () => {
  cut([
    ...['code', 'codes', 'pin', 'mfa', '2fa', 'pair', 'device', 'devices', 'meeting', 'meetings', 'room', 'rooms', 'session', 'sessions', 'ticket', 'access', 'accept', 'approve', 'sign', 'link', 'connect', 'license']
      .flatMap(word => [`https://example.com/${word}/happy-tiger`, `https://example.com/${word}/4821`, `https://docs.example.com/${word}/happy-tiger`]),
    'https://example.com/invite-happy-tiger', 'https://example.com/team-invite-happy-tiger', 'https://example.com/invite.happy-tiger', 'https://example.com/invite_river', 'https://example.com/a/room-482913', 'https://example.com/docs/invite/overview',
    'https://example.com/workspace/orbit/pwd/river', 'https://example.com/gift/river', 'https://example.com/onboard/river', 'https://example.com/report.pdf?se=2026&sp=r&sv=2020',
    'https://example.com/join?happy-tiger', 'https://example.com/a?happy-tiger', 'https://example.com/a?page=2&river',
    'https://example.com/482913', 'https://example.com/j/482913', 'https://example.com/order/482913/track', 'https://example.com/a?p=482913', 'https://example.com/a/482-913', 'https://example.com/a#482913',
  ])
  each([['myapp://invite/happy-tiger', 'myapp://invite/…'], ['myapp://room/river', 'myapp://room/…']])
  whole([
    'https://docs.example.com/sessions', 'https://docs.example.com/sessions/overview', 'https://example.com/docs/devices/getting-started', 'https://example.com/docs/api/sessions/list.html', 'https://example.com/devices', 'https://example.com/docs/how-to-reset-your-password',
    'https://github.com/acme/shop/actions/runs/1234567890/job/9876543210', 'https://stackoverflow.com/questions/12345678/how-to-sort-a-list', 'https://git.example.com/acme/shop/-/merge_requests/123456', 'https://github.com/acme/shop/blob/main/src/session/invite-code.ts#L123456',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://pkg.go.dev/golang.org/x/tools@v0.21.0', 'https://esm.sh/react@18.2.0', 'https://nodejs.org/api/fs.html#fslstatsyncpath-options', 'https://example.com/changes/2026-12-29', 'https://docs.python.org/3/library/os.path.html#os.path.join',
  ])
})

test('a folder outside the project is not named, in a step’s output neither, and the system’s own folders are read whole', () => {
  const folders: readonly (readonly [string, string])[] = [['/Users/jane/code/acme-client', '…'], ['`/Users/jane/code/acme-client/`', '`…/`'], ['~/code/acme-client', '…'], ['/Users/jane/code/acme.com', '…'], ['/tmp/acme-export', '…'], ['/Users/jane/.ssh/id_rsa', '…'], ['[a](/Users/jane/code/acme-client)', '[a](…)'],
    ['%2FUsers%2Fjane%2Fcode%2Facme-client%2Fx.ts', '…/x.ts'], ['a=%2FUsers%2Fjane%2Fcode%2Facme-client', 'a=…'], ['\\\\server\\acme-client\\jane\\a.txt', '…/a.txt'], ['C:/Users/jane/code/acme-client', '…'], ['C:/Users/jane/code/acme-client/a.ts:3', '…/a.ts:3'],
    ['/usr/bin/node', '/usr/bin/node'], ['/etc/hosts:3', '/etc/hosts:3'], ['`/bin/zsh -lc ls`', '`/bin/zsh -lc ls`'], ['/etc/keys/x7K9m2P4q8W3z6V1b5N0', '…'], ['ls 2>/dev/null', 'ls 2>/dev/null'],
    ['/tmp/a.log and /opt/acme/b.conf and /var/log/c.log:4', '…/a.log and …/b.conf and …/c.log:4']]
  each([...folders, ['/usr/local/share/jane/a.txt', '…/a.txt']])
  for (const [text, shown] of [...folders, [CWD, '…/shop'], [`${CWD}/src/a.ts:3:1`, 'src/a.ts:3:1']] as const) assert.equal(scrubOutput(text, CWD), shown, `output: ${text}`)
})

test('a link whose words are another address says where it leads, and a text of too many links says it was cut', () => {
  each([
    ['[https://bank.example.com/login](https://other.example.net/login)', '[https://bank.example.com/login](https://other.example.net/login) (other.example.net)'], ['[bank.example.com](https://other.example.net/invite/x)', '[bank.example.com](https://other.example.net/…) (other.example.net)'],
    ['[https://example.com/a](https://www.example.com/a)', '[https://example.com/a](https://www.example.com/a)'], ['[a.ts](https://github.com/acme/shop/blob/main/a.ts)', '[a.ts](https://github.com/acme/shop/blob/main/a.ts)'],
  ])
  const many = '[a](https://example.com/b)\n'.repeat(3_100), few = many.slice(0, 27 * 2_700)
  for (const clean of [scrubAnswer, scrubWords]) {
    assert.equal(clean(many, [CWD], missing, 1_000_000).truncated, true)
    assert.equal(clean(few, [CWD], missing, 1_000_000).truncated, false)
  }
})

test('the words of a phrase are hidden in a block of code under its name too', () => {
  const words = 'orbit velvet candle river maple stone'
  each([[`Seed phrase\n\n\`\`\`\n${words}\n\`\`\`\nThen`, 'Seed phrase\n\n```\n‹hidden here›\n```\nThen'], [`Seed phrase:\n\`\`\`text\n${words}\n\`\`\``, 'Seed phrase:\n```text\n‹hidden here›\n```']])
})

test('in a block of code what is hidden is marked in words, as a file’s own lines are, and in a sentence by an ellipsis', () => {
  each([
    [`Run it:\n\n\`\`\`sh\ncat /Users/jane/notes/plan.md # …\ncurl https://example.com/invite/orbit\n\`\`\`\n\nIt reads /Users/jane/notes/plan.md …`,
      'Run it:\n\n```sh\ncat ‹hidden here›/plan.md # …\ncurl https://example.com/‹hidden here›\n```\n\nIt reads …/plan.md …'],
    ['- ~~~\n  PASSWORD=orbit\n  TOKEN=…\n  ~~~\n- `cat /Users/jane/notes/plan.md`', '- ~~~\n  PASSWORD=‹hidden here›\n  TOKEN=…\n  ~~~\n- `cat …/plan.md`'],
    [`\`\`\`\n${MAIN}/src/a.ts\n${CWD}/src/a.ts\n/usr/bin/env node`, '```\n‹hidden here›/src/a.ts\nsrc/a.ts\n/usr/bin/env node'],
    ['````\n```\n/Users/jane/x\n````\n/Users/jane/x', '````\n```\n‹hidden here›\n````\n…'],
    ['> ```\n> [a](/Users/jane/code/x)\n> ```\n/Users/jane/code', '> ```\n> [a](‹hidden here›)\n> ```\n…'],
  ])
})
