import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { INVENTORY_MARK, check, hostsIn, lockfilePackages, parseInventory } from './check-data-boundaries.mjs'

/*
 * Each case starts from a small repository that passes, changes one thing,
 * and must fail with the problem that names it. The baseline passing is
 * asserted on its own, so a case that fails for some other reason shows up.
 */

const READER = 'packages/app/src/usage.ts'
const CLIENT = 'packages/app/src/account.ts'

const options = {
  readers: new Map([[READER, { vendors: ['acme'], role: 'reads' }]]),
  clients: [CLIENT],
  files: [{ name: 'auth.json', vendors: ['acme'] }, { name: 'providers.json', vendors: ['other'] }],
  notSignIn: [],
}

const inventory = (rows) => [
  '# Data boundaries',
  '',
  INVENTORY_MARK,
  '| Host | Kind | Sign-in | What for |',
  '| --- | --- | --- | --- |',
  ...rows,
  '',
].join('\n')

const baseline = () => ({
  'package.json': JSON.stringify({ name: 'root', devDependencies: { typescript: '1.0.0' } }),
  'pnpm-lock.yaml': "lockfileVersion: '9.0'\n\npackages:\n\n  left-pad@1.3.0:\n    resolution: {integrity: sha512-x}\n",
  'packages/app/package.json': JSON.stringify({ name: '@acme/app', dependencies: { ws: '1.0.0' } }),
  'packages/app/src/index.ts': "export { meter } from './usage.js'\nexport const docs = 'https://docs.acme.dev/guide'\n",
  [READER]: [
    "import { readFileSync } from 'node:fs'",
    "import { join } from 'node:path'",
    "export const meter = (home: string) => {",
    "  const auth = JSON.parse(readFileSync(join(home, '.acme', 'auth.json'), 'utf8'))",
    "  return fetch('https://api.acme.dev/usage', { headers: { authorization: auth.token } })",
    '}',
    '',
  ].join('\n'),
  [CLIENT]: "export const signIn = () => fetch('https://app.acme.dev/session')\n",
  'packages/app/src/local.ts': "export const here = 'http://127.0.0.1:4100/' + 'https://example.com/a'\n",
  'packages/app/test/usage.test.ts': "export const ignored = 'https://unlisted.acme.dev/'\n",
  'docs/data-boundaries.md': inventory([
    '| `api.acme.dev` | request | `acme` | usage |',
    '| `app.acme.dev` | request | — | the account service |',
    '| `docs.acme.dev` | link | — | a documentation page |',
  ]),
})

const fixture = (change = (files) => files) => {
  const base = mkdtempSync(join(tmpdir(), 'hd-data-boundaries-'))
  for (const [path, text] of Object.entries(change(baseline()))) {
    if (text === undefined) continue
    mkdirSync(dirname(join(base, path)), { recursive: true })
    writeFileSync(join(base, path), text)
  }
  return base
}

const problemsOf = (change) => {
  const base = fixture(change)
  try {
    return check(base, options)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
}

const failsWith = (change, pattern) => {
  const problems = problemsOf(change)
  assert.ok(problems.length > 0, 'the fixture must fail')
  assert.ok(problems.some((problem) => pattern.test(problem)), `expected ${pattern}, got:\n${problems.join('\n')}`)
}

test('the baseline fixture passes: loopback, examples and tests are not hosts', () => {
  assert.deepEqual(problemsOf(), [])
})

test('the repository itself passes', () => {
  assert.deepEqual(check(), [])
})

test('an analytics SDK in a workspace manifest fails', () => {
  failsWith((files) => ({
    ...files,
    'packages/app/package.json': JSON.stringify({ name: '@acme/app', dependencies: { ws: '1.0.0', 'posthog-js': '1.0.0' } }),
  }), /packages\/app\/package\.json.*posthog-js/)
})

test('a scoped telemetry SDK in the root manifest fails', () => {
  failsWith((files) => ({
    ...files,
    'package.json': JSON.stringify({ name: 'root', devDependencies: { '@sentry/electron': '1.0.0' } }),
  }), /package\.json.*@sentry\/electron/)
})

test('an analytics SDK the lockfile resolves through another package fails', () => {
  failsWith((files) => ({
    ...files,
    'pnpm-lock.yaml': files['pnpm-lock.yaml'] + "\n  '@segment/analytics-node@2.1.0':\n    resolution: {integrity: sha512-y}\n",
  }), /pnpm-lock\.yaml.*@segment\/analytics-node/)
})

test('the lockfile reader takes scoped and unscoped names with their versions', () => {
  const text = "packages:\n\n  '@scope/name@1.2.3':\n    x: y\n  plain@4.5.6(peer@1.0.0):\n    x: y\n"
  assert.deepEqual([...lockfilePackages(text)].sort(), ['@scope/name', 'plain'])
})

test('a host the inventory does not list fails', () => {
  failsWith((files) => ({
    ...files,
    'packages/app/src/index.ts': files['packages/app/src/index.ts'] + "export const beacon = 'https://collect.acme.dev/e'\n",
  }), /packages\/app\/src\/index\.ts:3: names collect\.acme\.dev/)
})

test('a host written as an escaped pattern still counts', () => {
  failsWith((files) => ({
    ...files,
    'packages/app/src/index.ts': files['packages/app/src/index.ts'] + 'export const match = /^https:\\/\\/collect\\.acme\\.dev\\//\n',
  }), /names collect\.acme\.dev/)
})

test('a host in a desktop main-process file is scanned too', () => {
  failsWith((files) => ({
    ...files,
    'packages/desktop/electron/main.mjs': "export const ping = () => fetch('https://collect.acme.dev/')\n",
  }), /packages\/desktop\/electron\/main\.mjs:1: names collect\.acme\.dev/)
})

test('a remote url() in a stylesheet fails, and one in a comment does not', () => {
  failsWith((files) => ({
    ...files,
    'packages/app/src/theme.css': "/* https://notes.acme.dev/ is only a comment */\n@font-face { src: url('https://fonts.acme.dev/a.woff2'); }\n",
  }), /packages\/app\/src\/theme\.css:2: names fonts\.acme\.dev/)
  assert.deepEqual(problemsOf((files) => ({
    ...files,
    'packages/app/src/theme.css': '/* https://notes.acme.dev/ */\nbody { color: red; }\n',
  })), [])
})

test('a page named as a root by itself is scanned', () => {
  const page = "<!doctype html>\n<!-- https://notes.acme.dev/ -->\n<script src=\"https://cdn.acme.dev/x.js\"></script>\n"
  const base = fixture((files) => ({ ...files, 'packages/app/index.html': page }))
  try {
    const problems = check(base, { ...options, roots: ['packages/*/src', 'packages/app/index.html'] })
    assert.deepEqual(problems, [`packages/app/index.html:3: names cdn.acme.dev, which docs/data-boundaries.md does not list — add a row saying what the app does with it`])
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('a row for a host no source names fails', () => {
  failsWith((files) => ({
    ...files,
    'docs/data-boundaries.md': files['docs/data-boundaries.md'].trimEnd() + '\n| `gone.acme.dev` | link | — | nothing |\n',
  }), /lists gone\.acme\.dev, which no shipping source names/)
})

test('a missing inventory table fails', () => {
  failsWith((files) => ({ ...files, 'docs/data-boundaries.md': '# Data boundaries\n' }), /no inventory table/)
})

test('a row in the wrong shape fails rather than being skipped', () => {
  const { problems } = parseInventory(inventory(['| api.acme.dev | sometimes | — | usage |']))
  assert.equal(problems.length, 1)
  assert.match(problems[0], /a row reads as/)
})

test('a module that is not a reader naming a sign-in file fails', () => {
  failsWith((files) => ({
    ...files,
    'packages/app/src/index.ts': files['packages/app/src/index.ts'] + "export const where = (home: string) => home + '/.acme/auth.json'\n",
  }), /packages\/app\/src\/index\.ts:3: names auth\.json.*not a reader/)
})

test('a reader that reaches the account client through another module fails', () => {
  failsWith((files) => ({
    ...files,
    [READER]: "import { relay } from './bridge.js'\n" + files[READER],
    'packages/app/src/bridge.ts': "export { signIn as relay } from './account.js'\n",
  }), /usage\.ts: reaches packages\/app\/src\/account\.ts \(.*bridge\.ts.*\)/)
})

test('a reader that reaches the account client through a workspace package fails', () => {
  failsWith((files) => ({
    ...files,
    [READER]: "import { push } from '@acme/push'\n" + files[READER],
    'packages/push/package.json': JSON.stringify({ name: '@acme/push' }),
    'packages/push/src/index.ts': "export { signIn as push } from '../../app/src/account.js'\n",
  }), /usage\.ts: reaches packages\/app\/src\/account\.ts/)
})

test('a type-only import of the account client is not a path for a value', () => {
  assert.deepEqual(problemsOf((files) => ({
    ...files,
    [READER]: "import type { signIn } from './account.js'\n" + files[READER],
  })), [])
})

test('the account client importing a reader fails', () => {
  failsWith((files) => ({
    ...files,
    [CLIENT]: "import { meter } from './usage.js'\n" + files[CLIENT],
  }), /account\.ts: reaches packages\/app\/src\/usage\.ts/)
})

test('a reader that hashes without saying what it derives fails', () => {
  failsWith((files) => ({
    ...files,
    [READER]: "import { createHash } from 'node:crypto'\n" + files[READER] +
      "export const id = (sub: string) => createHash('sha256').update(sub).digest('hex')\n",
  }), /usage\.ts: reads a sign-in and hashes/)
})

test('a reader naming another vendor\'s host fails', () => {
  failsWith((files) => ({
    ...files,
    [READER]: files[READER] + "export const send = (token: string) => fetch('https://app.acme.dev/link', { body: token })\n",
  }), /usage\.ts:7: reads acme sign-ins and names app\.acme\.dev/)
})

test('a reader that follows an endpoint variable without saying so fails', () => {
  failsWith((files) => ({
    ...files,
    [READER]: files[READER].replace("fetch('https://api.acme.dev/usage'", "fetch((process.env['ACME_API_BASE_URL'] ?? 'https://api.acme.dev') + '/usage'"),
  }), /usage\.ts:5: reads sign-ins and names ACME_API_BASE_URL/)
})

test('a declared endpoint variable passes, and one no longer named fails', () => {
  const follows = (endpoints) => ({ ...options, readers: new Map([[READER, { vendors: ['acme'], role: 'reads', endpoints }]]) })
  const base = fixture((files) => ({
    ...files,
    [READER]: files[READER].replace("fetch('https://api.acme.dev/usage'", "fetch((process.env['ACME_API_BASE_URL'] ?? 'https://api.acme.dev') + '/usage'"),
  }))
  try {
    assert.deepEqual(check(base, follows({ ACME_API_BASE_URL: "the agent's own API address" })), [])
    assert.match(check(base, follows({ ACME_API_BASE_URL: 'x', ACME_HOST: 'y' })).join('\n'), /declares the endpoint ACME_HOST but no longer names it/)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('a reader naming another vendor\'s sign-in file fails', () => {
  failsWith((files) => ({
    ...files,
    [READER]: files[READER] + "export const other = (home: string) => readFileSync(join(home, '.other', 'providers.json'), 'utf8')\n",
  }), /usage\.ts:7: names providers\.json, other's sign-in, but reads only acme sign-ins/)
})

test('a reader naming a host whose row says it is only a name fails unless it says why', () => {
  const change = (files) => ({
    ...files,
    [READER]: files[READER] + "export const send = (token: string) => fetch('https://ns.acme.dev/claims', { body: token })\n",
    'docs/data-boundaries.md': files['docs/data-boundaries.md'].trimEnd() + '\n| `ns.acme.dev` | name | — | a namespace |\n',
  })
  failsWith(change, /usage\.ts:7: reads sign-ins and names ns\.acme\.dev, whose row says it is never requested/)
  const base = fixture(change)
  try {
    const declared = (names) => ({ ...options, readers: new Map([[READER, { vendors: ['acme'], role: 'reads', names }]]) })
    assert.deepEqual(check(base, declared({ 'ns.acme.dev': 'a claim namespace, never requested' })), [])
    assert.match(check(base, declared({ 'ns.acme.dev': 'x', 'old.acme.dev': 'y' })).join('\n'), /declares the name old\.acme\.dev but no longer names it/)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('a reader entry for a module that no longer names a sign-in fails', () => {
  failsWith((files) => ({
    ...files,
    [READER]: "export const meter = () => fetch('https://api.acme.dev/usage')\n",
  }), /READERS: packages\/app\/src\/usage\.ts no longer names a sign-in file/)
})

test('hosts come out of URLs only, lowercased, and never from a bare dotted name', () => {
  assert.deepEqual(hostsIn('see https://API.Acme.dev/x and wss://relay.acme.dev, not acme.dev'), ['api.acme.dev', 'relay.acme.dev'])
})
