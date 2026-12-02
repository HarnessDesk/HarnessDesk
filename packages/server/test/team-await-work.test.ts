import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runtimeId } from '@harnessdesk/protocol'
import { Team } from '../src/team.js'
import { tempDir } from './scratch.js'

const tick = () => new Promise<void>(resolve => setImmediate(resolve))

for (const ending of ['saved', 'refused', 'cancelled'] as const) {
  test(`a shared-checkout work wait observes a ${ending} card save in another room`, async t => {
    const dir = tempDir('hd-await-checkout-'), elsewhere = tempDir('hd-await-independent-')
    const runtime = runtimeId('test')
    const owner = { runtime, sessionId: 'owner' }, worker = { runtime, sessionId: 'worker' }, unrelated = { runtime, sessionId: 'unrelated' }
    const scopes = [owner, worker, unrelated]
    let next: (() => Promise<void>) | undefined
    const team = new Team(dir, {
      peers: () => scopes.map(scope => ({ ...scope, cwd: scope === unrelated ? elsewhere : dir, title: scope.sessionId,
        agent: 'Fixture', busy: false, canSteer: false, queuedByUser: 0, here: true })),
      rootOf: async cwd => cwd, send: async () => {}, steer: async () => {}, changed() {}, removed() {}, membershipChanged() {}, audit() {},
      async mutate(snapshot, refused) {
        if (!snapshot()) return
        const wait = next
        next = undefined
        try { await wait?.() } catch (error) { refused?.(error as Error); throw error }
      },
    })
    t.after(async () => { team.stopWaiting('test finished'); await team.flush() })
    const a = (await team.createRoom(dir, 'Former owner')).id, b = (await team.createRoom(dir, 'Worker')).id
    const c = (await team.createRoom(elsewhere, 'Unrelated')).id
    await team.joinRoom(a, runtime, owner.sessionId)
    await team.joinRoom(b, runtime, worker.sessionId)
    await team.joinRoom(c, runtime, unrelated.sessionId)
    team.addIntentAsUser(a, { title: 'Released work' })
    team.addIntentAsUser(b, { title: 'Available' })
    await team.claim(1, owner)
    await team.release(1, {}, owner)
    await team.flush()
    let enter!: () => void, resume!: () => void
    const entered = new Promise<void>(resolve => { enter = resolve }), storage = new Promise<void>(resolve => { resume = resolve })
    next = async () => { enter(); await storage; if (ending === 'refused') throw new Error('Storage refused') }
    const edit = team.intentAction(a, 1, 'done', undefined, undefined, undefined, { surface: 'window' })
    await entered
    let answer: string | undefined, otherAnswer: string | undefined
    const abort = new AbortController()
    const waiting = team.awaitWork({ ...worker, signal: abort.signal }, { blockMs: 30_000, cycle: 2 }).then(value => { answer = value })
    const unaffected = team.awaitWork(unrelated, { blockMs: 30_000 }).then(value => { otherAnswer = value })
    await tick()
    assert.equal(answer, undefined)
    if (ending === 'cancelled') abort.abort()
    await tick()
    const beforeSave = answer
    resume()
    if (ending === 'refused') await assert.rejects(edit, /Storage refused/)
    else await edit
    await tick()
    const afterSave = answer
    assert.equal(otherAnswer, undefined)
    team.stopWaiting('test finished')
    await Promise.all([waiting, unaffected])
    assert.equal(otherAnswer, 'stand down — test finished')
    if (ending === 'cancelled') assert.equal(beforeSave, 'stand down — the calling turn ended')
    else assert.equal(beforeSave, undefined)
    assert.equal(afterSave, ending === 'cancelled' ? 'stand down — the calling turn ended'
      : 'work: #1 Available. Claim it with claim_next. Call await_work again with cycle: 3.')
  })
}
