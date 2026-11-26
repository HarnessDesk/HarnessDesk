import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { check, lockfilePackages } from './check-data-boundaries.mjs'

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

const baseline = () => ({
  'package.json': JSON.stringify({ name: 'root', devDependencies: { typescript: '1.0.0' } }),
  'pnpm-lock.yaml': "lockfileVersion: '9.0'\n\npackages:\n\n  left-pad@1.3.0:\n    resolution: {integrity: sha512-x}\n",
  'packages/app/package.json': JSON.stringify({ name: '@acme/app', dependencies: { ws: '1.0.0' } }),
  'packages/app/src/index.ts': "export { meter } from './usage.js'\n",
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
  'packages/app/test/usage.test.ts': "export const ignored = (home: string) => home + '/.acme/auth.json'\n",
})

const fixture = (change = (files) => files) => {
  const base = mkdtempSync(join(tmpdir(), 'hd-data-boundaries-'))
  for (const [path, text] of Object.entries(change(baseline()))) {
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

test('the baseline fixture passes: a test file naming a sign-in is not shipping source', () => {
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

test('a module that is not a reader naming a sign-in file fails', () => {
  failsWith((files) => ({
    ...files,
    'packages/app/src/index.ts': files['packages/app/src/index.ts'] + "export const where = (home: string) => home + '/.acme/auth.json'\n",
  }), /packages\/app\/src\/index\.ts:2: names auth\.json.*not a reader/)
})

test('a desktop main-process file naming a sign-in file is scanned too', () => {
  failsWith((files) => ({
    ...files,
    'packages/desktop/electron/main.mjs': "export const where = (home) => home + '/.acme/auth.json'\n",
  }), /packages\/desktop\/electron\/main\.mjs:1: names auth\.json/)
})

test('a reader naming another vendor\'s sign-in file fails', () => {
  failsWith((files) => ({
    ...files,
    [READER]: files[READER] + "export const other = (home: string) => readFileSync(join(home, '.other', 'providers.json'), 'utf8')\n",
  }), /usage\.ts:7: names providers\.json, other's sign-in, but reads only acme sign-ins/)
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

test('a reader entry for a module that no longer names a sign-in fails', () => {
  failsWith((files) => ({
    ...files,
    [READER]: "export const meter = () => fetch('https://api.acme.dev/usage')\n",
  }), /READERS: packages\/app\/src\/usage\.ts no longer names a sign-in file/)
})
