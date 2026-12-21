import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  comparePluginVersionText,
  gitSpecifier,
  indexSpecifier,
  isPackageDigest,
  parseClientMessage,
  parseGitSpecifier,
  parseIndexSpecifier,
  PLUGIN_INDEX_PREFERENCE,
  pluginIndexUrlProblem,
  upgradeGuideUrl,
  ValidationError,
} from '../src/index.js'

/**
 * Install and update: the git specifier the install dialog takes, the index
 * specifier an index entry installs as, and the four wire methods. The index
 * address has a method of its own, so it never passes as a window preference.
 */
const request = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })
const COMMIT = '0123456789abcdef0123456789abcdef01234567'

test('a git specifier names a repository, a tag or a full commit, and a folder', () => {
  assert.deepEqual(parseGitSpecifier('git+https://example.com/acme/plugins.git#v1.2.0'), { url: 'https://example.com/acme/plugins.git', ref: 'v1.2.0' })
  assert.deepEqual(parseGitSpecifier(`git+https://example.com/acme/plugins.git#${COMMIT}:tools/word-count`), {
    url: 'https://example.com/acme/plugins.git', ref: COMMIT, directory: 'tools/word-count',
  })
  assert.deepEqual(parseGitSpecifier('git+file:///work/plugins#release-2'), { url: 'file:///work/plugins', ref: 'release-2' })
  const source = { url: 'https://example.com/acme/plugins.git', ref: 'v1.2.0', directory: 'word-count' }
  assert.deepEqual(parseGitSpecifier(gitSpecifier(source)), source)
})

test('a git specifier is refused without a ref, with credentials, a short commit, another transport or a folder outside it', () => {
  const refused: readonly [string, RegExp][] = [
    ['git+https://example.com/acme/plugins.git', /Name a tag or a commit/],
    ['git+https://jane:secret@example.com/acme/plugins.git#v1.0.0', /Leave the user name and password out/],
    ['git+https://token@example.com/acme/plugins.git', /Leave the user name and password out/],
    ['git+https://example.com/acme/plugins.git#abc1234', /full commit/],
    ['git+ssh://example.com/acme/plugins.git#v1.0.0', /https:\/\/ or from a file:\/\//],
    ['git+http://example.com/acme/plugins.git#v1.0.0', /https:\/\/ or from a file:\/\//],
    ['git+https://example.com/acme/plugins.git?x=1#v1.0.0', /no query/],
    ['git+https://example.com/acme/plugins.git#v1.0.0:../outside', /not a folder inside the repository/],
    ['git+https://example.com/acme/plugins.git#v1.0.0:.git/hooks', /not a folder inside the repository/],
    ['git+https://example.com/acme/plugins.git#-v1', /not a tag/],
  ]
  for (const [specifier, reason] of refused) {
    assert.throws(() => parseGitSpecifier(specifier), reason, specifier)
  }
  // The refusal never repeats what it refused.
  assert.throws(() => parseGitSpecifier('git+https://jane:secret@example.com/acme/plugins.git#v1.0.0'), (error: Error) => !error.message.includes('secret'))
})

test('an index specifier names one version of one plugin, and a digest is sha256', () => {
  assert.equal(indexSpecifier('word-count', '1.2.0'), 'index:word-count@1.2.0')
  assert.deepEqual(parseIndexSpecifier('index:word-count@1.2.0'), { id: 'word-count', version: '1.2.0' })
  for (const specifier of ['index:Word@1.0.0', 'index:word-count', 'index:../x@1.0.0', 'word-count@1.2.0']) {
    assert.equal(parseIndexSpecifier(specifier), null, specifier)
  }
  assert.equal(isPackageDigest(`sha256:${'a'.repeat(64)}`), true)
  assert.equal(isPackageDigest(`sha256:${'A'.repeat(64)}`), false)
  assert.equal(isPackageDigest('sha512:abc'), false)
})

test('versions order the way semver does: a pre-release before its release, and text that is no version first', () => {
  const sorted = ['2.0.1', 'next', '2.0.1-beta.10', '1.10.0', '2.0.1-beta.2', '1.9.0', 'v2.0.0'].sort(comparePluginVersionText)
  assert.deepEqual(sorted, ['next', '1.9.0', '1.10.0', 'v2.0.0', '2.0.1-beta.2', '2.0.1-beta.10', '2.0.1'])
})

test('a major step’s upgrade guide is the one the plugin API report requires', () => {
  assert.match(upgradeGuideUrl(2), /\/docs\/plugin-api\/upgrades\/2\.0\.0\.md$/)
})

test('the index address is https or a file, with no credentials, and is set only through its own method', () => {
  assert.equal(pluginIndexUrlProblem('https://example.com/plugins.json'), null)
  assert.equal(pluginIndexUrlProblem('file:///work/plugins.json'), null)
  assert.match(pluginIndexUrlProblem('http://example.com/plugins.json') ?? '', /https:\/\//)
  assert.match(pluginIndexUrlProblem('https://jane:secret@example.com/plugins.json') ?? '', /user name and password/)
  assert.match(pluginIndexUrlProblem('plugins.json') ?? '', /not an address/)

  assert.doesNotThrow(() => request('plugin/index/set', { url: 'https://example.com/plugins.json' }))
  assert.doesNotThrow(() => request('plugin/index/set', { url: null }))
  assert.throws(() => request('plugin/index/set', { url: 3 }), ValidationError)
  assert.throws(() => request('plugin/index/set', {}), ValidationError)
  assert.throws(() => request('app/state/set', { patch: { [PLUGIN_INDEX_PREFERENCE]: 'https://example.com/plugins.json' } }), ValidationError)
})

test('an update check, a rollback and an index read take what they need and nothing else', () => {
  assert.doesNotThrow(() => request('plugin/updates/check', {}))
  assert.doesNotThrow(() => request('plugin/updates/check', { pluginId: 'word-count' }))
  assert.throws(() => request('plugin/updates/check', { pluginId: 7 }), ValidationError)
  assert.doesNotThrow(() => request('plugin/rollback', { pluginId: 'word-count' }))
  assert.throws(() => request('plugin/rollback', {}), ValidationError)
  assert.doesNotThrow(() => request('plugin/index/read', {}))
  assert.doesNotThrow(() => request('plugin/index/read', { refresh: true }))
  assert.throws(() => request('plugin/index/read', { refresh: 'yes' }), ValidationError)
  const install = { specifier: '@acme/word-count@0.4.0', manifestDigest: 'e'.repeat(64) }
  assert.doesNotThrow(() => request('plugin/install', install))
  assert.doesNotThrow(() => request('plugin/install', { ...install, packageDigest: `sha256:${'a'.repeat(64)}` }))
  assert.throws(() => request('plugin/install', { ...install, packageDigest: 'a'.repeat(64) }), ValidationError)
  const git = { specifier: 'git+https://example.com/acme/plugins.git#v1.2.0', projectPlugin: 'word-count', gitCommit: COMMIT }
  assert.doesNotThrow(() => request('plugin/inspect', git))
  assert.doesNotThrow(() => request('plugin/install', { ...install, ...git }))
  assert.throws(() => request('plugin/inspect', { ...git, gitCommit: '1234' }), ValidationError)
  assert.throws(() => request('plugin/install', { ...install, ...git, gitCommit: '1234' }), ValidationError)
})
