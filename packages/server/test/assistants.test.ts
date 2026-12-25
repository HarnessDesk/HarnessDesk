import assert from 'node:assert/strict'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { ASSISTANT_UNNAMED, type AssistantPermission, type AssistantsState } from '@harnessdesk/protocol'

import { ASSISTANT_ASK_MS, ASSISTANT_ASKS_MAX, ASSISTANTS_MAX, Assistants, readAssistants, type AssistantEvent } from '../src/assistants.js'
import { tempDir } from './scratch.js'

/**
 * Which assistants the person lets use the desk. Nothing until they say so;
 * asked once for each permission; a refusal remembered; and an answer decides
 * only what its page showed.
 */
const WAIT = 5_000
const rig = (t: TestContext, everyone = false, noWindow = false) => {
  const path = join(tempDir('hd-assistants-'), 'assistants.json')
  const events: [AssistantEvent, string][] = []
  const time = { now: 1_000_000 }
  const make = () => {
    const one = new Assistants({ path, now: () => time.now, everyone: () => everyone, noWindow, record: (event, name) => { events.push([event, name]) } })
    t.after(() => one.dispose())
    return one
  }
  return { path, events, time, make, assistants: make() }
}
const asks = (needs: readonly AssistantPermission[] = [], waitMs = WAIT) => ({ needs, waitMs })
/** The first page a predicate accepts, as the window learns of it. */
const page = (assistants: Assistants, accepts: (state: AssistantsState) => boolean = state => state.asking.length > 0) =>
  new Promise<AssistantsState>(resolve => {
    const stop = assistants.onChange(state => { if (accepts(state)) { stop(); resolve(state) } })
  })
const code = (wireCode: string) => (error: unknown) => (error as { wireCode?: string }).wireCode === wireCode
const allow = async (assistants: Assistants, name: string, may: { start?: boolean; settings?: boolean } = {}) => {
  const shown = page(assistants)
  const admitted = assistants.admit(name, asks())
  await assistants.answer((await shown).asking[0]!.id, { allow: true, start: may.start ?? false, settings: may.settings ?? false })
  await admitted
}

test('nothing is allowed until the person says so, and the call that asked goes on with the answer', async t => {
  const { assistants, path, events, make } = rig(t)
  assert.deepEqual(await assistants.state(), { assistants: [], asking: [], page: null, everyone: false })
  assert.deepEqual(assistants.may('example-client'), { look: false, start: false, settings: false })
  await assert.rejects(assistants.admit('example-client'), code('assistantNotAllowed'), 'a hello that does not ask brings up nothing')
  assert.equal((await assistants.state()).asking.length, 0)

  const shown = page(assistants)
  const admitted = assistants.admit('example-client', asks(['start']))
  const { asking } = await shown
  assert.equal(asking.length, 1)
  assert.deepEqual({ name: asking[0]!.name, needs: asking[0]!.needs, may: asking[0]!.may }, { name: 'example-client', needs: ['look', 'start'], may: null })
  assert.deepEqual(assistants.may('example-client'), { look: false, start: false, settings: false }, 'asking grants nothing')
  await assistants.answer(asking[0]!.id, { allow: true, start: true, settings: false })
  assert.deepEqual(await admitted, { look: true, start: true, settings: false })
  assert.deepEqual(events, [['asked', 'example-client'], ['allowed', 'example-client']])

  // The next desk keeps it, in a file only this user can read.
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  const again = make()
  assert.deepEqual(await again.admit('example-client'), { look: true, start: true, settings: false })
  const [kept] = (await again.state()).assistants
  assert.deepEqual({ name: kept!.name, where: kept!.where, account: kept!.account, asked: kept!.asked }, { name: 'example-client', where: 'this-computer', account: null, asked: ['look', 'start'] })
})

test('a refusal is remembered, never asked again', async t => {
  const { assistants, make } = rig(t)
  const shown = page(assistants)
  const admitted = assistants.admit('example-client', asks(['start']))
  const refused = assert.rejects(admitted, code('assistantNotAllowed'))
  await assistants.answer((await shown).asking[0]!.id, { allow: false })
  await refused
  for (const one of [assistants, make()]) {
    await assert.rejects(one.admit('example-client', asks(['settings'])), code('assistantNotAllowed'))
    assert.equal((await one.state()).asking.length, 0)
  }
})

test('allowed to read only: it is let in, what was not ticked is not asked again, and what was never asked is asked once', async t => {
  const { assistants } = rig(t)
  const first = page(assistants)
  const admitted = assistants.admit('example-client', asks(['start']))
  await assistants.answer((await first).asking[0]!.id, { allow: true, start: false, settings: false })
  assert.deepEqual(await admitted, { look: true, start: false, settings: false })
  assert.deepEqual(await assistants.admit('example-client', asks(['start'])), { look: true, start: false, settings: false }, 'let in, without the page')

  const second = page(assistants)
  const more = assistants.admit('example-client', asks(['settings']))
  const ask = (await second).asking[0]!
  assert.deepEqual({ needs: ask.needs, may: ask.may }, { needs: ['look', 'settings'], may: { look: true, start: false, settings: false } })
  // Don't allow on this page refuses what it asked for, and takes nothing it already had.
  await assistants.answer(ask.id, { allow: false })
  assert.deepEqual(await more, { look: true, start: false, settings: false })
  await assistants.admit('example-client', asks(['settings']))
  assert.equal((await assistants.state()).asking.length, 0)
})

test('a call that cannot wait longer leaves the page up, and the next call finds the answer', async t => {
  const { assistants } = rig(t)
  await assert.rejects(assistants.admit('example-client', asks([], 1)), code('assistantWaiting'))
  const [ask] = (await assistants.state()).asking
  assert.ok(ask, 'the page is still there for the person')
  await assert.rejects(assistants.admit('example-client', asks([], 1)), code('assistantWaiting'))
  assert.deepEqual((await assistants.state()).asking.map(one => one.id), [ask.id], 'one page for one name')
  await assistants.answer(ask.id, { allow: true, start: false, settings: false })
  assert.equal((await assistants.admit('example-client', asks([], 1))).look, true)
})

test('a page that comes to ask for more is a new page, so an answer never decides what it did not show', async t => {
  const { assistants } = rig(t)
  const shown = page(assistants)
  const narrow = assistants.admit('example-client', asks())
  const before = (await shown).asking[0]!
  const wider = page(assistants, state => state.asking[0]?.needs.includes('settings') === true)
  const wide = assistants.admit('example-client', asks(['settings']))
  const after = (await wider).asking
  assert.equal(after.length, 1)
  assert.notEqual(after[0]!.id, before.id)
  await assert.rejects(assistants.answer(before.id, { allow: true, start: false, settings: true }), code('assistantAskGone'))
  await assistants.answer(after[0]!.id, { allow: true, start: false, settings: false })
  assert.deepEqual(await Promise.all([narrow, wide]), [{ look: true, start: false, settings: false }, { look: true, start: false, settings: false }], 'both calls were waiting for the same answer')
})

test('names cannot bury the person in pages, or hide what they are', async t => {
  const { assistants } = rig(t)
  for (let n = 0; n < ASSISTANT_ASKS_MAX; n++) await assert.rejects(assistants.admit(`client-${n}`, asks([], 1)), code('assistantWaiting'))
  await assert.rejects(assistants.admit('one-more', asks([], 1)), code('assistantsBusy'))
  assert.equal((await assistants.state()).asking.length, ASSISTANT_ASKS_MAX)
  const { assistants: other } = rig(t)
  await assert.rejects(other.admit('\u200B', asks([], 1)), code('assistantWaiting'))
  assert.equal((await other.state()).asking[0]!.name, ASSISTANT_UNNAMED)
  // The same name spelled with characters nobody can see is the same assistant, not a second one.
  await other.answer((await other.state()).asking[0]!.id, { allow: true, start: false, settings: false })
  assert.equal(other.may('\u200B\u200B').look, true)
})

test('a page nobody answers goes after ten minutes, and asks again as new', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { assistants } = rig(t)
  const shown = page(assistants)
  const admitted = assert.rejects(assistants.admit('example-client', asks([], 1_000)), code('assistantWaiting'))
  await shown
  t.mock.timers.tick(1_000)
  await admitted
  t.mock.timers.tick(ASSISTANT_ASK_MS)
  assert.deepEqual(await assistants.state(), { assistants: [], asking: [], page: null, everyone: false }, 'nothing was decided')
})

test('Settings changes one permission at a time: anything needs Read, and without Read nothing is left', async t => {
  const { assistants, events } = rig(t)
  await allow(assistants, 'example-client', { start: true })
  const { id } = (await assistants.state()).assistants[0]!
  await assistants.update(id, 'settings', true)
  assert.deepEqual(assistants.may('example-client'), { look: true, start: true, settings: true })
  await assistants.update(id, 'look', false)
  assert.deepEqual(assistants.may('example-client'), { look: false, start: false, settings: false })
  await assert.rejects(assistants.admit('example-client', asks()), code('assistantNotAllowed'), 'kept in the list as refused')
  await assistants.update(id, 'look', true)
  await assistants.update(id, 'start', true)
  assert.deepEqual(assistants.may('example-client'), { look: true, start: true, settings: false })

  await assistants.remove(id)
  assert.deepEqual((await assistants.state()).assistants, [])
  await assert.rejects(assistants.update(id, 'look', true), code('assistantGone'))
  await assert.rejects(assistants.admit('example-client', asks([], 1)), code('assistantWaiting'), 'removed, it asks as new')
  assert.ok(events.some(([event]) => event === 'removed'))
})

test('a change made on a page opened before Read was taken away does not bring Read back', async t => {
  const { assistants } = rig(t)
  await allow(assistants, 'example-client', { start: true })
  const { id } = (await assistants.state()).assistants[0]!
  await assistants.update(id, 'look', false)
  for (const permission of ['start', 'settings'] as const) {
    await assert.rejects(assistants.update(id, permission, true), (error: Error) => code('refused')(error) && /Allow Read first/.test(error.message))
    // Taking away what it no longer has is no error.
    await assistants.update(id, permission, false)
  }
  assert.deepEqual(assistants.may('example-client'), { look: false, start: false, settings: false })
})

test('a question about a folder stays until it is answered, and nothing takes its place', async t => {
  const { assistants } = rig(t)
  const asked = async () => (await assistants.state()).page
  assistants.show({ page: 'signIn', runtime: 'tuned' as never })
  assistants.show({ page: 'addProject', folder: { path: '/projects/example', identity: 'one' } })
  const first = await asked()
  // The same assistant asks again, or another one does: it is the same question.
  assistants.show({ page: 'addProject', folder: { path: '/projects/example', identity: 'one' } })
  assert.equal((await asked())!.id, first!.id)
  for (const page of [
    { page: 'addProject', folder: { path: '/projects/other' } }, { page: 'addProject', folder: { path: '/projects/example', identity: 'another folder there now' } },
    { page: 'signIn', runtime: 'tuned' as never }, { page: 'installPlugin', source: '/plugins/example' },
  ] as const) {
    assert.throws(() => assistants.show(page), (error: Error) => code('assistantsBusy')(error) && !/projects\/example/.test(error.message))
  }
  assert.deepEqual(await asked(), first)
  await assistants.shown('another')
  assert.deepEqual(await asked(), first)
  assert.equal((await assistants.shown(first!.id)).page, null)
  assistants.show({ page: 'signIn', runtime: 'tuned' as never })
  assert.equal((await asked())!.page, 'signIn')
})

test('two answers at the same moment both stand', async t => {
  const { assistants } = rig(t)
  await assert.rejects(assistants.admit('one', asks([], 1)), code('assistantWaiting'))
  await assert.rejects(assistants.admit('two', asks([], 1)), code('assistantWaiting'))
  const [one, two] = (await assistants.state()).asking
  await Promise.all([assistants.answer(one!.id, { allow: true, start: true, settings: false }), assistants.answer(two!.id, { allow: false })])
  assert.deepEqual((await assistants.state()).assistants.map(row => [row.name, row.look, row.start]), [['one', true, true], ['two', false, false]])
})

test('when it was last used is kept, at most once a minute', async t => {
  const { assistants, time } = rig(t)
  await allow(assistants, 'example-client')
  const used = async () => { await assistants.update((await assistants.state()).assistants[0]!.id, 'look', true); return (await assistants.state()).assistants[0]!.lastUsedAt }
  assert.equal(await used(), 1_000_000)
  time.now += 30_000
  await assistants.admit('example-client')
  assert.equal(await used(), 1_000_000)
  time.now += 40_000
  await assistants.admit('example-client')
  assert.equal(await used(), 1_070_000)
})

test('a record this desk cannot read allows nothing, and the rest of the file stands', async t => {
  const { path, make } = rig(t)
  const good = { id: 'a', name: 'example-client', where: 'this-computer', account: null, look: true, start: false, settings: false, asked: ['look'], decidedAt: 1, lastUsedAt: null }
  const bad = [
    { ...good, id: 'b', name: 'elsewhere', where: 'another-computer' }, { ...good, id: 'c', name: 'by-account', account: 'someone' },
    { ...good, id: 'd', name: 'no-read', look: false, start: true }, { ...good, id: 'e', name: 'words', look: 'yes' },
    { ...good, id: 'f', name: 'unclean\u200B' }, { ...good, id: 'g' }, { ...good, name: 'same-id' }, { ...good, id: 'h', name: 'asked', asked: ['answer'] }, null, 7,
  ]
  await writeFile(path, JSON.stringify({ version: 1, assistants: [good, ...bad] }))
  assert.deepEqual((await make().state()).assistants, [good])
  for (const text of ['', 'nonsense', '[]', 'null', JSON.stringify({ version: 0, assistants: [good] }), JSON.stringify({ version: 1 })]) {
    assert.deepEqual(readAssistants(text), { assistants: [], unread: 'damaged' })
  }
  assert.deepEqual(readAssistants(JSON.stringify({ version: 2, assistants: [good] })), { assistants: [], unread: 'newer' })
  assert.deepEqual(readAssistants(JSON.stringify({ version: 1, assistants: [good] })), { assistants: [good], unread: null })
})

test('what a file held that could not be read is kept beside it before anything is written', async t => {
  const { path, make } = rig(t)
  await writeFile(path, 'nonsense')
  const assistants = make()
  await allow(assistants, 'example-client')
  const kept = (await readdir(dirname(path))).filter(name => name.includes('.corrupt-'))
  assert.equal(kept.length, 1)
  assert.equal(await readFile(join(dirname(path), kept[0]!), 'utf8'), 'nonsense')
  assert.equal(JSON.parse(await readFile(path, 'utf8')).assistants[0].name, 'example-client')
})

test('a list a newer desk wrote lets nobody in, asks nobody, and is never written over', async t => {
  const { path, make } = rig(t)
  const text = JSON.stringify({ version: 2, assistants: [{ name: 'example-client', look: true }] })
  await writeFile(path, text)
  const assistants = make()
  await assert.rejects(assistants.admit('example-client', asks([], 1)), code('assistantNotAllowed'))
  assert.deepEqual((await assistants.state()).asking, [])
  assert.equal(await readFile(path, 'utf8'), text)
})

test('a page that is still up cannot put back what the person has since taken away', async t => {
  const { assistants } = rig(t)
  await allow(assistants, 'example-client', { start: true })
  const { id } = (await assistants.state()).assistants[0]!
  // Its next call asks for settings, and while that page is up the person takes Read away in Settings.
  const first = page(assistants)
  const more = assert.rejects(assistants.admit('example-client', asks(['settings'])), code('assistantNotAllowed'))
  const before = (await first).asking[0]!
  await assistants.update(id, 'look', false)
  await more
  assert.deepEqual((await assistants.state()).asking, [])
  await assert.rejects(assistants.answer(before.id, { allow: true, start: true, settings: false }), code('assistantAskGone'))
  assert.deepEqual(assistants.may('example-client'), { look: false, start: false, settings: false })

  // The same for one the person removes.
  await assistants.update(id, 'look', true)
  await assistants.remove(id)
  const second = page(assistants)
  const again = assistants.admit('example-client', asks())
  await assistants.answer((await second).asking[0]!.id, { allow: true, start: false, settings: false })
  await again
  const kept = (await assistants.state()).assistants[0]!
  const third = page(assistants)
  const waiting = assert.rejects(assistants.admit('example-client', asks(['start'])), code('assistantWaiting'))
  const stale = (await third).asking[0]!
  await assistants.remove(kept.id)
  await waiting
  await assert.rejects(assistants.answer(stale.id, { allow: true, start: true, settings: true }), code('assistantAskGone'))
  assert.deepEqual((await assistants.state()).assistants, [])
})

test('a call that asks while an answer is being saved sees the answer', async t => {
  const { assistants } = rig(t)
  await assert.rejects(assistants.admit('example-client', asks([], 1)), code('assistantWaiting'))
  const [ask] = (await assistants.state()).asking
  const answered = assistants.answer(ask!.id, { allow: false })
  await assert.rejects(assistants.admit('example-client', asks(['start'])), code('assistantNotAllowed'))
  await answered
  assert.deepEqual((await assistants.state()).asking, [])
})

test('every refusal says not to go round it on the command line', async t => {
  const { assistants } = rig(t)
  const said = async (call: Promise<unknown>) => (await call.then(() => null, (error: Error) => error))?.message ?? ''
  assert.match(await said(assistants.admit('example-client')), /Do not use the command line instead\./)
  assert.match(await said(assistants.admit('example-client', asks([], 1))), /Do not use the command line instead\./)
  await assistants.answer((await assistants.state()).asking[0]!.id, { allow: false })
  assert.match(await said(assistants.admit('example-client', asks([], 1))), /Do not use the command line instead\./)
})

test('the list is bounded: a refusal is forgotten before an assistant that is allowed', async t => {
  const { path, make } = rig(t)
  const record = (n: number, look: boolean) => ({ id: `id-${n}`, name: `client-${n}`, where: 'this-computer', account: null, look, start: false, settings: false, asked: ['look'], decidedAt: n + 1, lastUsedAt: null })
  await writeFile(path, JSON.stringify({ version: 1, assistants: Array.from({ length: ASSISTANTS_MAX }, (_, n) => record(n, n !== 9)) }))
  const assistants = make()
  await allow(assistants, 'newest')
  const names = (await assistants.state()).assistants.map(one => one.name)
  assert.equal(names.length, ASSISTANTS_MAX)
  assert.ok(names.includes('newest') && names.includes('client-0') && !names.includes('client-9'))
  assert.equal(JSON.parse(await readFile(path, 'utf8')).assistants.length, ASSISTANTS_MAX)
})

test('a scripted desk lets every assistant in without a page, and says so', async t => {
  const { assistants } = rig(t, true)
  assert.deepEqual(await assistants.admit('anything', asks(['settings'], 1)), { look: true, start: true, settings: true })
  assert.deepEqual(await assistants.state(), { assistants: [], asking: [], page: null, everyone: true })
})

test('the scripted switch does nothing where there is no window to say that it is on', async t => {
  const { assistants } = rig(t, true, true)
  assert.deepEqual(assistants.may('anything'), { look: false, start: false, settings: false })
  await assert.rejects(assistants.admit('anything', asks(['settings'])), code('assistantNoWindow'))
  assert.equal((await assistants.state()).everyone, false)
})

test('a desk that closes lets go of the calls still waiting', async t => {
  const { assistants } = rig(t)
  const shown = page(assistants)
  const waiting = assert.rejects(assistants.admit('example-client', asks([], 30_000)), code('assistantWaiting'))
  await shown
  await assistants.dispose()
  await waiting
})

test('a folder asked about while the app was opened on it is one question with the same folder asked for before', async t => {
  const { assistants } = rig(t)
  const folder = { path: '/projects/example', identity: 'one' }, there = { path: '/projects/example', identity: 'another folder there now' }
  assert.equal(assistants.folderStands(folder), null)
  assistants.show({ page: 'addProject', folder })
  const first = (await assistants.state()).page!
  assistants.show({ page: 'addProject', folder, show: true })
  assert.deepEqual((await assistants.state()).page, { ...first, show: true }, 'the same question, which now also goes there')
  assistants.show({ page: 'addProject', folder })
  assert.deepEqual((await assistants.state()).page, { ...first, show: true })
  assert.deepEqual([folder, there, null].map(one => assistants.folderStands(one)), ['asking', 'busy', 'busy'])
  await assistants.shown(first.id)
  assert.deepEqual([folder, there, null].map(one => assistants.folderStands(one)), ['answered', null, null])
  // Asked again by the person's own word, it is a question like any other.
  assistants.show({ page: 'addProject', folder })
  assert.equal(assistants.folderStands(folder), 'asking')
})

test('a page stands for each assistant that asked for it, and only for what those still allowed asked', async t => {
  const { assistants } = rig(t)
  for (const name of ['first', 'second']) await allow(assistants, name)
  const remove = async (name: string) => assistants.remove((await assistants.state()).assistants.find(one => one.name === name)!.id)
  const folder = { path: '/projects/example', identity: 'one' }
  assistants.show({ page: 'addProject', folder }, 'first')
  assistants.show({ page: 'addProject', folder, show: true }, 'second')
  assert.equal((await assistants.state()).page?.page === 'addProject' && 'show' in (await assistants.state()).page!, true)
  // Only the second wanted the window to go there.
  const { id, ...left } = (await remove('second')).page!
  assert.deepEqual(left, { page: 'addProject', folder })
  await assistants.shown(id)
  // Any other page asked for by both stays for the one that is left.
  await allow(assistants, 'second')
  for (const name of ['first', 'second']) assistants.show({ page: 'project', path: '/projects/example' }, name)
  assert.equal((await remove('second')).page?.page, 'project')
  await allow(assistants, 'second')
  assistants.show({ page: 'project', path: '/projects/other' }, 'second')
  assert.equal((await remove('first')).page?.page, 'project')
  assert.equal((await remove('second')).page, null)
})

test('a folder question nobody answered is not an answer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { assistants } = rig(t)
  const folder = { path: '/projects/example', identity: 'one' }
  assistants.show({ page: 'addProject', folder, show: true })
  t.mock.timers.tick(ASSISTANT_ASK_MS)
  assert.equal((await assistants.state()).page, null)
  assert.equal(assistants.folderStands(folder), null)
})

test('only a desk with a window says it goes to the folder once it is added', t => {
  assert.match(rig(t).assistants.askingToAdd, /answer in HarnessDesk\. It goes to the project once they add it\.$/)
  assert.match(rig(t, false, true).assistants.askingToAdd, /harnessdesk-host assistants$/)
})

test('with no window the call is told at once where the person answers, and the next one finds the answer', async t => {
  const { assistants } = rig(t, false, true)
  // A wait far longer than this test: held open, it would never come back.
  await assert.rejects(assistants.admit('example-client', asks(['start'], 60_000)), (error: Error & { wireCode?: string }) =>
    error.wireCode === 'assistantNoWindow' && /themselves, in a terminal on that computer, with: harnessdesk-host assistants\. Do not run it for them/.test(error.message))
  const { asking } = await assistants.state()
  assert.deepEqual(asking.map(one => one.needs), [['look', 'start']], 'the question stays for the person')
  await assistants.answer(asking[0]!.id, { allow: true, start: false, settings: false })
  assert.deepEqual(await assistants.admit('example-client', asks(['start'], 60_000)), { look: true, start: false, settings: false })
  // It can still ask about a folder there. It has nowhere to sign in or to install.
  assert.throws(() => assistants.show({ page: 'signIn', runtime: 'tuned' as never }), code('assistantNoWindow'))
  assert.throws(() => assistants.show({ page: 'installPlugin', source: '/plugins/example' }), code('assistantNoWindow'))
  assert.throws(() => assistants.show({ page: 'project', path: '/projects/example' }), code('assistantNoWindow'))
  assistants.show({ page: 'addProject', folder: { path: '/projects/example' } })
  assert.equal((await assistants.state()).page?.page, 'addProject')
})
