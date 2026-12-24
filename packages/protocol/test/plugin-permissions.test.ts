import assert from 'node:assert/strict'
import { test } from 'node:test'

import { NO_PERMISSIONS, type PluginPermissions } from '../src/capability.js'
import { APP_SCREEN_LINE, describePermissions, permissionHint } from '../src/plugin-permissions.js'

/**
 * The one describer the consent dialog and the Plugins page both read.
 *
 * They used to be two functions, and the one a person reads *before* granting
 * was the weaker of the two (#288): no wildcard case, and no knowledge of five
 * of the grants the manifest type allows.
 */

const FALLBACK = 'Nothing beyond running in the plugin host'

const grant = (over: Partial<PluginPermissions>): PluginPermissions => ({
  ...NO_PERMISSIONS,
  ...over,
})

test('a plugin asking to reach every host is not described as a hostname', () => {
  const lines = describePermissions(grant({ network: { hosts: ['*'] } }))

  // What the page said instead. `Reach *` reads as a typo or as a glob
  // somebody will assume is scoped; the grant is the whole network.
  assert.ok(!lines.includes('Reach *'), `a bare glyph was shown: ${lines.join(' | ')}`)
  assert.ok(lines.includes('Reach any host on the network'), lines.join(' | '))

  // The control: a scoped grant still names its host, so a describer that
  // simply stopped saying "Reach" anything could not pass the assertion above.
  assert.ok(
    describePermissions(grant({ network: { hosts: ['api.example.com'] } })).includes(
      'Reach api.example.com',
    ),
  )

  // A wildcard among named hosts is still a wildcard: the widest grant in the
  // list is the one the sentence has to carry.
  assert.ok(
    describePermissions(grant({ network: { hosts: ['api.example.com', '*'] } })).includes(
      'Reach any host on the network',
    ),
  )
})

test('a plugin that may run some programs says which, and what it sets for them', () => {
  const line = (shell: PluginPermissions['shell']) => describePermissions(grant({ shell })).filter((one) => /run|Run/.test(one) && one !== FALLBACK)
  assert.deepEqual(line({ programs: ['ffmpeg'] }), ['Run ffmpeg on this machine, and what it starts'])
  assert.deepEqual(line({ programs: ['ffmpeg', 'xcrun'] }), ['Run ffmpeg and xcrun on this machine, and what they start'])
  assert.deepEqual(line({ programs: ['ffmpeg', 'git', 'xcrun'], env: ['FORMAT', 'QUALITY'] }), ['Run ffmpeg, git and xcrun on this machine, and what they start, setting FORMAT and QUALITY'])
  // The whole grant is worded as it always was, and never as a list.
  assert.equal(line(true).length, 1)
  assert.doesNotMatch(line(true)[0]!, /what (it|they) start/)
  assert.deepEqual(line(false), [])
})

test('several hosts are one line, because the surface renders one row per line', () => {
  /* The shape question. Each line becomes a `Row` on the Plugins page, and a
     row is ~58px of card whether it holds a sentence or a hostname — so one
     row per host makes a plugin's whole Access list a column of near-identical
     "Reach …" rows that pushes the grants that cost something off the card.
     `Kit.module.css .rowTitle` sets no `white-space` and no `text-overflow`,
     so the joined line wraps inside its own row and arrives whole. */
  const lines = describePermissions(
    grant({ network: { hosts: ['api.example.com', 'logs.example.com', 'cdn.example.com'] } }),
  )
  const reach = lines.filter((line) => line.startsWith('Reach '))
  assert.equal(reach.length, 1, `hosts became ${reach.length} rows: ${reach.join(' | ')}`)
  assert.equal(reach[0], 'Reach api.example.com, logs.example.com, cdn.example.com')
})

test('forge consent includes every signed kind of publication', () => {
  assert.deepEqual(describePermissions(grant({ forge: true })), [
    'Sign pull requests, reviews and comments for the conversation, with its Team name, and put what it published in the transcript',
  ])
})

/**
 * Every grant the type allows, one at a time.
 *
 * Keyed by `keyof PluginPermissions`, so adding a permission to the type
 * without adding it here does not compile — which is the only version of this
 * test that keeps working. The renderer's copy handled eight of these twelve,
 * and the four it missed were not obscure: `browser`, `ios` and `android` are
 * each the *only* grant a shipped built-in declares, so those three plugins
 * described themselves to the person as asking for nothing at all.
 */
const EVERY_GRANT: Record<keyof PluginPermissions, PluginPermissions> = {
  workspace: grant({ workspace: { read: true, write: true } }),
  shell: grant({ shell: true }),
  network: grant({ network: { hosts: ['api.example.com'] } }),
  agents: grant({ agents: { invoke: true } }),
  ui: grant({ ui: { contribute: true } }),
  browser: grant({ browser: true }),
  computer: grant({ computer: true }),
  ios: grant({ ios: true }),
  android: grant({ android: true }),
  editor: grant({ editor: true }),
  team: grant({ team: true }),
  forge: grant({ forge: true }),
  secrets: grant({ secrets: [{ name: 'deploy-token', label: 'Deploy token', kind: 'bearer' }] }),
  app: grant({ app: true }),
  appCommands: grant({ appCommands: ['publish'] }),
  storage: grant({ storage: true }),
  calls: grant({ calls: ['word-count/count_words'] }),
}

test('a screen of its own is one sentence, with the hint the install dialog draws under it', () => {
  assert.deepEqual(describePermissions(grant({ app: true })), [APP_SCREEN_LINE])
  assert.match(permissionHint(APP_SCREEN_LINE) ?? '', /no network and no view of the desk/)
  assert.equal(permissionHint('Run programs on this machine'), undefined)
  // Absent is not granted: a permission set from before the grant existed describes no screen.
  assert.ok(!describePermissions({ ...NO_PERMISSIONS, app: undefined }).includes(APP_SCREEN_LINE))
})

test('commands its screen may ask to run are named, and described only when there are some', () => {
  assert.deepEqual(describePermissions(grant({ app: true, appCommands: ['publish'] })), [APP_SCREEN_LINE, 'Ask you, from its own screen, to run /publish'])
  assert.deepEqual(describePermissions(grant({ app: true, appCommands: ['publish', 'render'] })), [APP_SCREEN_LINE, 'Ask you, from its own screen, to run /publish and /render'])
  assert.deepEqual(describePermissions(grant({ app: true, appCommands: [] })), [APP_SCREEN_LINE])
})

test('no grant the manifest type allows goes undescribed', () => {
  for (const [name, permissions] of Object.entries(EVERY_GRANT)) {
    const lines = describePermissions(permissions)
    assert.notDeepEqual(
      lines,
      [FALLBACK],
      `"${name}" is grantable and describes itself as nothing`,
    )
    assert.ok(lines.length > 0)
  }

  // Both halves of the workspace grant are their own sentence: "read" and
  // "read and write" are different things to agree to.
  assert.deepEqual(describePermissions(grant({ workspace: { read: true, write: false } })), [
    'Read files in the open project',
  ])
  assert.ok(
    describePermissions(grant({ workspace: { read: true, write: true } })).includes(
      'Change files in the open project',
    ),
  )

  // The control: the fallback is reachable, so the assertion above is a
  // statement about these grants and not one the describer can never fail.
  assert.deepEqual(describePermissions(NO_PERMISSIONS), [FALLBACK])
})

test('a secret is a signing line, and reading it is a line of its own', () => {
  assert.deepEqual(describePermissions(grant({ secrets: [
    { name: 'asc', label: 'App Store Connect key', kind: 'asc-jwt', hosts: ['api.appstoreconnect.apple.com'] },
    { name: 'token', label: 'Deploy token', kind: 'bearer', read: true },
    { name: 'maps', label: 'Maps key', kind: 'bearer', header: 'X-Api-Key', hosts: ['maps.acme.dev'] },
    { name: 'images', label: 'Images key', kind: 'bearer', query: 'key' },
  ] })), [
    'Sign requests to api.appstoreconnect.apple.com with the "App Store Connect key" secret you enter for it',
    'Sign requests with the "Deploy token" secret you enter for it',
    'Sign requests to maps.acme.dev with the "Maps key" secret you enter for it, in the X-Api-Key header',
    'Sign requests with the "Images key" secret you enter for it, in the web address as "key"',
    'Read the value of the "Deploy token" secret itself',
  ])
})
