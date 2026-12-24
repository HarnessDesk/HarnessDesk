import assert from 'node:assert/strict'
import { test } from 'node:test'

import { NO_PERMISSIONS, type PluginPermissions } from '../src/capability.js'
import { askedByLine, describePluginCalls, isOfferedToolName, parsePluginCallName, shownPluginName, type CalledPluginFacts } from '../src/plugin-calls.js'
import { describePermissions, permissionHint } from '../src/plugin-permissions.js'

const known = (facts: Partial<CalledPluginFacts> = {}) => (id: string): CalledPluginFacts | undefined =>
  id === 'word-count' ? { name: 'Word count', offers: ['count_words'], permissions: NO_PERMISSIONS, ...facts } : undefined
const line = (facts?: Partial<CalledPluginFacts>): string => describePluginCalls(['word-count/count_words'], known(facts))[0]!
const granted = (over: Partial<PluginPermissions>): PluginPermissions => ({ ...NO_PERMISSIONS, ...over })

test('a tool of another plugin is named by that plugin’s id and the tool’s name, and nothing looser', () => {
  assert.deepEqual(parsePluginCallName('word-count/count_words'), { plugin: 'word-count', tool: 'count_words' })
  for (const wrong of ['count_words', '/count_words', 'word-count/', 'Word Count/count', 'word-count/a/b', 'word-count/*', '../x/y', 7, null, undefined, {}]) {
    assert.equal(parsePluginCallName(wrong), null, JSON.stringify(wrong))
  }
  assert.equal(isOfferedToolName('count_words'), true)
  assert.equal(isOfferedToolName('*'), false)
})

test('the install review says what the called plugin itself can reach, since the tool runs with that', () => {
  assert.equal(line({ permissions: granted({ workspace: { read: true, write: false } }) }),
    'Use count_words from Word count, which can read files in the open project')
  assert.equal(line({ permissions: granted({ workspace: { read: true, write: true }, network: { hosts: ['*'] } }) }),
    'Use count_words from Word count, which can read files in the open project; change files in the open project; reach any host on the network')
  assert.equal(line(), 'Use count_words from Word count, which reaches nothing of yours itself')
  // Its panels, its screen and its own calls are no part of what the tool does for another plugin.
  assert.equal(line({ permissions: granted({ ui: { contribute: true }, app: true, appCommands: ['publish'], calls: ['release/publish'] }) }),
    'Use count_words from Word count, which reaches nothing of yours itself')
})

test('a plugin that is not here, does not offer the tool or has no agreed grants is said to be so', () => {
  assert.deepEqual(describePluginCalls(['release/publish'], known()), ['Use publish from release, which is not installed'])
  assert.equal(line({ offers: ['other'] }), 'Use count_words from Word count, which does not offer it to other plugins')
  assert.match(line({ permissions: null }), /what it can reach is not known$/)
})

test('a name that does not read as the plugin’s id is shown with the id, and is one short line whatever the manifest says', () => {
  assert.equal(shownPluginName('word-count', 'Word count'), 'Word count')
  assert.equal(shownPluginName('word-count', ' Word\n\u202ecount\u0000'), 'Word count')
  assert.equal(shownPluginName('word-count', 'Release'), 'Release (word-count)')
  assert.equal(shownPluginName('word-count', ''), 'word-count')
  assert.equal(shownPluginName('word-count', '\u200b\n'), 'word-count')
  const long = shownPluginName('word-count', `Word count. ${'It cannot do harm. '.repeat(20)}`)
  assert.match(long, /… \(word-count\)$/)
  assert.ok([...long].length <= 40 + ' (word-count)'.length, long)
  assert.equal(line({ name: 'Release' }), 'Use count_words from Release (word-count), which reaches nothing of yours itself')
  assert.equal(askedByLine({ id: 'release', name: 'Release' }, { id: 'word-count', name: 'Git' }), 'Asked by Release, through Git (word-count).')
})

test('a page that cannot see the other plugins still names each tool', () => {
  assert.deepEqual(describePermissions(granted({ calls: ['word-count/count_words', 'release/publish'] })),
    ['Use count_words from the word-count plugin', 'Use publish from the release plugin'])
  assert.equal(permissionHint('Use count_words from the word-count plugin'), undefined)
})

test('a proposed API the called plugin uses is part of its reach, except those that reach nothing', () => {
  assert.equal(line({ proposedApi: ['app', 'plugins', 'consent'] }), 'Use count_words from Word count, which reaches nothing of yours itself')
  assert.equal(line({ proposedApi: ['consent', 'jobs'] }), 'Use count_words from Word count, which can use the proposed API jobs')
  assert.equal(line({ permissions: granted({ workspace: { read: true, write: false } }), proposedApi: ['programs', 'secrets'] }),
    'Use count_words from Word count, which can read files in the open project; use the proposed APIs programs, secrets')
})
