import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GIT_REASON_NAMES, gitReason } from '../src/git-reason.js'

/**
 * What a banner says after "Could not merge x:". git's refusal of a merge
 * over untracked files is a line ending in a colon, the names indented
 * under it, and advice in words about commands; the reason used to stop at
 * the colon.
 */

const failed = (stderr: string): Error => new Error(`Command failed: git -C /work/shop merge --no-edit 1a2b3c4\n${stderr}`)

test('names the untracked files a merge would overwrite, and says what to do', () => {
  const said = gitReason(failed([
    'error: The following untracked working tree files would be overwritten by merge:',
    '\tsrc/app.ts',
    '\tsrc/index.html',
    'Please move or remove them before you merge.',
    'Aborting',
  ].join('\n')))
  assert.equal(said,
    'The following untracked working tree files would be overwritten by merge: src/app.ts, src/index.html. ' +
    'Move, commit or delete those files in the checkout being merged into, then merge again.')
})

test('names local changes a merge would overwrite, and says what to do', () => {
  const said = gitReason(failed([
    'error: Your local changes to the following files would be overwritten by merge:',
    '\tREADME.md',
    'Please commit your changes or stash them before you merge.',
    'Aborting',
  ].join('\n')))
  assert.equal(said,
    'Your local changes to the following files would be overwritten by merge: README.md. ' +
    'Commit or stash those changes in the checkout being merged into, then merge again.')
})

test(`lists ${GIT_REASON_NAMES} names, then how many more`, () => {
  const names = Array.from({ length: 8 }, (_, at) => `file-${at + 1}.txt`)
  const said = gitReason(failed([
    'error: The following untracked working tree files would be overwritten by merge:',
    ...names.map((name) => `\t${name}`),
    'Please move or remove them before you merge.',
  ].join('\n')))
  assert.match(said, /merge: file-1\.txt, file-2\.txt, file-3\.txt, file-4\.txt, file-5\.txt and 3 more\. Move/)
  assert.doesNotMatch(said, /file-6/)
})

test('a checkout refusal points at switching again, not merging', () => {
  const said = gitReason(failed([
    'error: Your local changes to the following files would be overwritten by checkout:',
    '\tshared.txt',
    'Please commit your changes or stash them before you switch branches.',
    'Aborting',
  ].join('\r\n')))
  assert.equal(said,
    'Your local changes to the following files would be overwritten by checkout: shared.txt. ' +
    'Commit or stash those changes in this checkout, then switch again.')
})

test('keeps every other reason as it was: error and fatal lines, without the exec noise', () => {
  assert.equal(gitReason(failed('fatal: refusing to merge unrelated histories')), 'refusing to merge unrelated histories')
  assert.equal(gitReason(new Error('Rebasing (1/1)\rerror: could not apply 1a2b3c4... edit')), 'could not apply 1a2b3c4... edit')
  assert.equal(gitReason(failed('error: one\nfatal: two')), 'one two')
  // A line ending in a colon with nothing under it stays as git wrote it.
  assert.equal(gitReason(failed('fatal: unable to access the remote:')), 'unable to access the remote:')
  // Nothing git-shaped: the first line, as before.
  assert.equal(gitReason(new Error('spawn git ENOENT')), 'spawn git ENOENT')
  assert.equal(gitReason('plain words'), 'plain words')
})
