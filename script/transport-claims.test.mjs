import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { checkTransportClaims, denialsIn, sentencesOf } from './lib/transport-claims.mjs'

/*
 * Each case starts from a small repository that passes, changes one thing,
 * and must fail with the problem that names it.
 */

const PINNED = 'the relay opens while signed in'

const ledger = (overrides = {}) => ({
  transports: [
    {
      id: 'relay',
      live: true,
      terms: ['relay'],
      source: { path: 'packages/server/src/link.ts', contains: 'new RelayLink(' },
      pinnedBy: [PINNED],
      ...overrides,
    },
  ],
})

const OLD_SENTENCE =
  'Relay and push schemas describe encrypted frames; the current desktop does\nnot open that transport, so those schemas do not establish a live desktop lane.\n'

const repository = (files) => {
  const root = mkdtempSync(join(tmpdir(), 'transport-claims-'))
  const all = {
    'packages/server/src/link.ts': 'export const start = () => new RelayLink({})\n',
    'docs/open-and-hosted.md': '# Open and hosted\n\nThe desk holds one socket to the relay while you are signed in.\n',
    ...files,
  }
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}

const run = (files = {}, options = {}) => {
  const root = repository(files)
  try {
    return checkTransportClaims({ root, ledger: options.ledger ?? ledger(), testNames: new Map([[PINNED, ['x.test.ts']]]) })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('a repository whose docs agree with its transports passes', () => {
  assert.deepEqual(run(), [])
})

test('re-introducing the old relay sentence fails, naming the file and the line it starts on', () => {
  const problems = run({ 'docs/open-and-hosted.md': `# Open and hosted\n\nThe account service gets the key.\n${OLD_SENTENCE}` })
  assert.equal(problems.length, 1)
  assert.match(problems[0], /^docs\/open-and-hosted\.md:4: says the relay transport is not open, but it is live/)
  assert.match(problems[0], /does not open that transport/)
})

test('a denial in README.md is read too', () => {
  const problems = run({ 'README.md': 'The relay is not live yet.\n' })
  assert.equal(problems.length, 1)
  assert.match(problems[0], /^README\.md:1:/)
})

test('a sentence that says when the lane is closed is not a denial', () => {
  assert.deepEqual(
    run({
      'docs/data-boundaries.md':
        'Signing in does not open the relay until Reachable from your phone is turned on.\n\nTurning Mobile off does not use the relay.\n',
    }),
    [],
  )
})

test('decisions.md is a log of what was true then, and is not read for denials', () => {
  assert.deepEqual(run({ 'docs/decisions.md': 'The desktop does not open the relay transport.\n' }), [])
})

test('a denial inside a code fence is an example, not a claim', () => {
  assert.deepEqual(run({ 'docs/cli.md': '```\nThe desktop does not open the relay.\n```\n' }), [])
})

test('a transport the ledger marks not live may be denied', () => {
  const problems = run(
    { 'docs/open-and-hosted.md': OLD_SENTENCE },
    { ledger: ledger({ live: false }) },
  )
  assert.deepEqual(problems, [])
})

test('a live transport whose opening line is gone fails', () => {
  const problems = run({ 'packages/server/src/link.ts': 'export const start = () => null\n' })
  assert.equal(problems.length, 1)
  assert.match(problems[0], /transport relay: the ledger says packages\/server\/src\/link\.ts opens it with “new RelayLink\(”, and that line is gone/)
})

test('a live transport whose source file is gone fails', () => {
  const problems = run({}, { ledger: ledger({ source: { path: 'packages/server/src/gone.ts', contains: 'x' } }) })
  assert.match(problems.join('\n'), /does not exist/)
})

test('a live transport pinned by a test that does not exist fails', () => {
  const problems = run({}, { ledger: ledger({ pinnedBy: ['a test nobody wrote'] }) })
  assert.deepEqual(problems, ['transport relay: no test is called “a test nobody wrote”.'])
})

test('a live transport pinned by no test fails', () => {
  const problems = run({}, { ledger: ledger({ pinnedBy: [] }) })
  assert.deepEqual(problems, ['transport relay: live, and pinned by no test.'])
})

test('sentences carry the line they start on, across wrapped lines and lists', () => {
  const sentences = sentencesOf('First one here. Second\nwraps on. Third.\n\n- A list item.\n')
  assert.deepEqual(
    sentences.map((one) => [one.line, one.text]),
    [
      [1, 'First one here.'],
      [1, 'Second wraps on.'],
      [2, 'Third.'],
      [4, '- A list item.'],
    ],
  )
})

test('only the live transports a sentence names are reported', () => {
  const transports = [
    { id: 'relay', live: true, terms: ['relay'] },
    { id: 'push', live: true, terms: ['push'] },
  ]
  const found = denialsIn('docs/x.md', 'The relay is not open.\n', transports)
  assert.deepEqual(found.map((one) => one.transport), ['relay'])
})
