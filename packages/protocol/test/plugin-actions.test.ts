import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  actionPlaceholders,
  consentDetails,
  consentModeAllowed,
  consentModeRefusal,
  consentTooLarge,
  fillActionSentence,
  fillActionSentenceParts,
  PLUGIN_ACTION_LIMITS,
  readPluginActions,
  visibleLine,
  visibleStepLine,
  visibleText,
} from '../src/index.js'

/**
 * What the person reads before a plugin step: the sentence with the call's
 * values marked as values, and every value the call carries among the facts.
 */

test('a filled sentence marks each value as a value, never as the plugin’s own words', () => {
  const parts = fillActionSentenceParts('Upload {build} of {app} to testing', { build: '42 to production', app: 'Notes' })
  assert.deepEqual(parts, [
    { text: 'Upload ' }, { name: 'build', value: '42 to production' }, { text: ' of ' }, { name: 'app', value: 'Notes' }, { text: ' to testing' },
  ])
  assert.equal(fillActionSentence('Upload {build} of {app} to testing', { build: '42 to production', app: 'Notes' }),
    'Upload “42 to production” of “Notes” to testing')
  // A value the call did not give stays visibly unfilled, and is not quoted as if it were one.
  assert.equal(fillActionSentence('Upload {build}.', {}), 'Upload ‹build›.')
  // A value that is not a scalar is shown as what it is, and quotation marks in a value cannot close the quote early.
  assert.equal(fillActionSentence('Tag {tags}', { tags: ['a', 'b'] }), 'Tag “["a","b"]”')
  assert.equal(fillActionSentence('Post {text}', { text: 'hi” to everyone “' }), 'Post “hi" to everyone "”')
  assert.deepEqual(actionPlaceholders('Copy {from} to {to}, then {from} again'), ['from', 'to'])
})

test('invisible characters never reach the sentence or a fact: bidi controls, zero-width marks and the BOM', () => {
  const sneaky = `ab\u202Ecd\u2066e\u200Bf\uFEFFg\u2028h`
  const sentence = fillActionSentence('Release {build}', { build: sneaky })
  assert.doesNotMatch(sentence, /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u2028]/)
  const [fact] = consentDetails({ [`na\u200Fme`]: sneaky })
  assert.doesNotMatch(`${fact!.label}${fact!.value}`, /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u2028]/)
  // A sentence a manifest declares with one in it is refused, like a control character.
  assert.ok(readPluginActions([{ id: 'release', sentence: 'Release \u202Eit', undoable: false }]).problem)
})

test('the facts cover every argument: nested ones as compact JSON, the sentence’s and the tool’s order first, the rest sorted', () => {
  const details = consentDetails(
    { zeta: 1, files: ['a.txt', 'b.txt'], build: '42', options: { notify: true }, alpha: 'x', empty: '' },
    ['build', 'options'],
  )
  assert.deepEqual(details, [
    { key: 'build', label: 'Build', value: '42' },
    { key: 'options', label: 'Options', value: '{"notify":true}' },
    { key: 'alpha', label: 'Alpha', value: 'x' },
    { key: 'empty', label: 'Empty', value: '""' },
    { key: 'files', label: 'Files', value: '["a.txt","b.txt"]' },
    { key: 'zeta', label: 'Zeta', value: '1' },
  ])
  // The agent's key order does not decide what reads first.
  assert.deepEqual(consentDetails({ b: 1, a: 2 }).map(detail => detail.key), ['a', 'b'])
})

test('two names that read alike are two facts, told apart, and a long value says how much was cut', () => {
  const details = consentDetails({ x_y: 'one', 'x-y': 'two' })
  assert.deepEqual(details.map(detail => detail.key).sort(), ['x-y', 'x_y'])
  assert.equal(new Set(details.map(detail => detail.label)).size, 2, 'labels are distinct')
  const [long] = consentDetails({ notes: 'n'.repeat(1_000) })
  assert.ok(long!.value.length <= PLUGIN_ACTION_LIMITS.detailValueChars)
  assert.match(long!.value, /\(\+\d+ more characters\)$/)
})

test('tool parameter labels separate camel case into words', () => {
  assert.deepEqual(consentDetails({ saveAs: 'Review', deviceScaleFactor: 2, fullPage: false }), [
    { key: 'deviceScaleFactor', label: 'Device scale factor', value: '2' },
    { key: 'fullPage', label: 'Full page', value: 'false' },
    { key: 'saveAs', label: 'Save as', value: 'Review' },
  ])
})

test('past the limit, the last fact says how many more there are and shows them rather than leaving any off', () => {
  const values = Object.fromEntries(Array.from({ length: 15 }, (_, index) => [`k${String(index).padStart(2, '0')}`, index]))
  const details = consentDetails(values)
  assert.equal(details.length, PLUGIN_ACTION_LIMITS.details)
  const last = details.at(-1)!
  assert.equal(last.label, '+4 more')
  assert.match(last.value, /"k11":11/)
  assert.match(last.value, /"k14":14/)
})

test('a default of Observe is held to Ask for a step that cannot be undone, and kept for one that can', () => {
  const { actions } = readPluginActions([
    { id: 'release', sentence: 'Release it', undoable: false, default: 'observe' },
    { id: 'upload', sentence: 'Upload it', undoable: true, default: 'observe' },
  ])
  assert.deepEqual(actions.map(action => [action.id, action.defaultMode]), [['release', 'ask'], ['upload', 'observe']])
})

test('Observe is offered only for a step that can be undone, and a default of Observe for one that cannot is held to Ask', () => {
  const undoable = { fromNowOn: true, undoable: true }, final = { fromNowOn: false, undoable: false }
  assert.deepEqual((['off', 'observe', 'ask', 'act'] as const).map(mode => consentModeAllowed(undoable, mode)), [true, true, true, true])
  assert.deepEqual((['off', 'observe', 'ask', 'act'] as const).map(mode => consentModeAllowed(final, mode)), [true, false, true, false])
  assert.match(consentModeRefusal(final, 'observe') ?? '', /cannot be undone/)
  assert.match(consentModeRefusal(final, 'act') ?? '', /no lasting yes/)
  assert.equal(consentModeRefusal(undoable, 'observe'), null)
  const read = readPluginActions([
    { id: 'release', sentence: 'Release {build}', undoable: false, default: 'observe' },
    { id: 'upload', sentence: 'Upload {build}', undoable: true, default: 'observe' },
  ])
  assert.deepEqual('actions' in read ? read.actions.map(action => action.defaultMode) : read, ['ask', 'observe'])
})

test('a fact cut short or made to fit one line carries its whole value, with every invisible character written out', () => {
  const long = `${'a'.repeat(PLUGIN_ACTION_LIMITS.detailValueChars)}; rm -rf ./out`
  const [fact] = consentDetails({ build: long }, ['build'])
  assert.ok(fact!.value.length <= PLUGIN_ACTION_LIMITS.detailValueChars)
  assert.ok(!fact!.value.includes('rm -rf'), 'the short form shows only the head')
  assert.equal(fact!.full, long, 'the whole value, tail and all')
  const hidden = consentDetails({ note: 'ok\u202etxt.exe\nnext' }, ['note'])[0]!
  assert.equal(hidden.value, 'ok txt.exe next')
  assert.equal(hidden.full, 'ok\\u202etxt.exe\nnext')
  assert.equal(consentDetails({ build: '42' }, ['build'])[0]!.full, undefined, 'a value shown whole has nothing more')
  assert.equal(visibleText('a\u200bb\tc'), 'a\\u200bb\tc')
  // Everything a display may leave out, not only the marks above: soft hyphens, fillers, tags, variation selectors.
  assert.equal(visibleText('a\u00ad\u061c\u2060\u3164\ufe01\u{e0041}b'), 'a\\u00ad\\u061c\\u2060\\u3164\\ufe01\\u{e0041}b')
  assert.equal(visibleText('Ship it ❤\ufe0f, a\ufe0f'), 'Ship it ❤\ufe0f, a\\ufe0f', 'an emoji keeps its colours; the same mark after a letter does not hide')
  assert.equal(consentDetails({ note: `ok${'\u{e0041}'}` }, ['note'])[0]!.full, 'ok\\u{e0041}')
})

test('a value on one line has no gap to hide behind', () => {
  assert.equal(visibleLine('launch cut'), 'launch cut')
  assert.equal(visibleStepLine('Upload {build_id}\u202e for testing'), 'Upload build id\\u202e for testing')
  assert.equal(visibleLine('one\ntwo\tthree  four'), 'one\\ntwo\\tthree  four')
  assert.equal(visibleLine(`draft${'\n'.repeat(900)}--everyone`), 'draft ⟨900 blank characters⟩ --everyone')
  assert.equal(visibleLine(`draft${' \u3000\u2800'.repeat(30)}--everyone`), 'draft ⟨90 blank characters⟩ --everyone')
  assert.equal(visibleLine('a\u3000b\u00a0c\u{e0041}'), 'a\\u3000b\\u00a0c\\u{e0041}')
  assert.equal(visibleLine('发布 ❤\ufe0f 版本'), '发布 ❤\ufe0f 版本')
  // The mark that colours an emoji draws nothing after a plain digit, and the program would still get it.
  assert.equal(visibleLine('1\ufe0f000 #\ufe0fa 1\ufe0f\u20e3 ❤\ufe0f'), '1\\ufe0f000 #\\ufe0fa 1\ufe0f\u20e3 ❤\ufe0f')
  assert.equal(visibleLine(`draft${' \u{16fe4}'.repeat(100)}--everyone`), 'draft ⟨200 blank characters⟩ --everyone')
  assert.equal(visibleLine('a\ufff9b\ufffcc\u{13430}d\u{1d159}e'), 'a\\ufff9b\\ufffcc\\u{13430}d\\u{1d159}e')
})

test('a step whose values are too large to show in full is refused before anyone is asked', () => {
  assert.equal(consentTooLarge({ build: 'x'.repeat(1_000) }), null)
  assert.match(consentTooLarge({ build: 'x'.repeat(PLUGIN_ACTION_LIMITS.shownBytes) }) ?? '', /too large to show the person in full \(65 KB; at most 64 KB\)/)
  const loop: Record<string, unknown> = {}
  loop['self'] = loop
  assert.match(consentTooLarge(loop) ?? '', /not readable/)
})
