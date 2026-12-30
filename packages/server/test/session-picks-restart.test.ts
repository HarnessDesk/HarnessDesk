import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { HOST_APPROVALS_OPTION_ID, OptionRefusedError, runtimeId, sessionId, type Session } from '@harnessdesk/protocol'

import { SeatBook } from '../src/evidence/seats.js'
import { EvidenceStore } from '../src/evidence/store.js'
import { Host, Logger, StateStore, serve } from '../src/index.js'
import { SessionPicks } from '../src/session-picks.js'
import { TranscriptDatabase } from '../src/transcript-database.js'
import { FakeRuntime, type FakeSession } from './fixtures/fake-runtime.js'
import { Client } from './fixtures/harness.js'

/**
 * A conversation that was never given a model on purpose still runs on one,
 * and a restart must not move it (#2349). The agent hands back its own
 * current default when it reopens a conversation, so the host keeps what the
 * last turn ran on and puts it back.
 */

const silent = new Logger('test', { level: 'error', console: false })

const until = async (check: () => boolean): Promise<void> => {
  const deadline = Date.now() + 3_000
  while (!check()) {
    assert.ok(Date.now() < deadline, 'the host did not settle')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

/** One launch of the app on a state directory that outlives it. */
const launch = async (stateDir: string) => {
  const runtime = new FakeRuntime()
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), version: '9.9.9' })
  host.register(runtime)
  await host.start()
  const server = await serve({ host, logger: silent, port: 0 })
  const client = await Client.connect(server)
  return { host, runtime, client, quit: async () => { client.close(); await server.close(); await host.dispose() } }
}

const modelOf = (session: Session): string | undefined =>
  session.options?.find(option => option.id === 'model')?.currentValue as string | undefined

/** Runs one turn on `model` in the first launch, then quits. Returns the conversation's id. */
const ranOn = async (stateDir: string, model: string | null): Promise<string> => {
  const first = await launch(stateDir)
  try {
    const opened = await first.client.call('session/create', { runtime: 'fake', options: { cwd: '/tmp' } }) as { id: string }
    const params = { runtime: 'fake', sessionId: opened.id }
    // Nothing is picked on purpose when `model` is null: the agent's own choice runs.
    if (model) await first.client.call('session/options/set', { ...params, optionId: 'model', value: model })
    await first.client.call('turn/send', { ...params, input: [{ type: 'text', text: 'Hello' }] })
    const record = first.host.registry.get(runtimeId('fake'), sessionId(opened.id))!
    await until(() => record.session.turns.length > 0)
    ;(record.live as FakeSession).finish('Done')
    await until(() => record.running.size === 0)
    // Quit at once: the pick written at turn start is still queued, and the
    // host's dispose is what has to wait for it.
    return opened.id
  } finally { await first.quit() }
}

test('a conversation reopens after a restart on the model its last turn ran on', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-'))
  try {
    const id = await ranOn(stateDir, 'fake-2')
    const second = await launch(stateDir)
    try {
      const resumed = await second.client.call('session/resume', { runtime: 'fake', sessionId: id }) as Session
      assert.equal(modelOf(resumed), 'fake-2', 'not the agent\'s default, fake-1')
      const notices = resumed.turns.flatMap(turn => turn.items).filter(item => item.type === 'notice')
      assert.equal(notices.length, 0, 'nothing changed, so nothing is said')
    } finally { await second.quit() }
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

test('a conversation says what it was last on until its agent has said what it is set to', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-'))
  try {
    const id = await ranOn(stateDir, 'fake-2')
    const second = await launch(stateDir)
    try {
      // An agent that reads a conversation back without its controls.
      const read = second.runtime.readSession.bind(second.runtime)
      second.runtime.readSession = async (...args) => { const { options: _unsaid, ...session } = await read(...args); return session }
      const params = { runtime: 'fake', sessionId: id }, shown = await second.client.call('session/read', params) as Session
      assert.equal(shown.options, undefined)
      assert.deepEqual(shown.lastOn, { model: 'Fake Two' })
      const resumed = await second.client.call('session/resume', params) as Session
      assert.equal(modelOf(resumed), 'fake-2')
      assert.equal(resumed.lastOn, undefined, 'what the agent says it is set to is the word from then on')
    } finally { await second.quit() }
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

test('a model the agent no longer offers is said, not swapped silently', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-'))
  try {
    const id = await ranOn(stateDir, 'fake-2')
    const second = await launch(stateDir)
    try {
      const resume = second.runtime.resumeSession.bind(second.runtime)
      second.runtime.resumeSession = async (...args) => {
        const live = await resume(...args) as FakeSession
        const options = live.options.bind(live)
        live.options = () => options().map(option => option.id === 'model' && option.type === 'select'
          ? { ...option, choices: option.choices.filter(choice => choice.value !== 'fake-2') } : option)
        return live
      }
      const resumed = await second.client.call('session/resume', { runtime: 'fake', sessionId: id }) as Session
      assert.equal(modelOf(resumed), 'fake-1')
      await until(() => {
        const record = second.host.registry.get(runtimeId('fake'), sessionId(id))
        return Boolean(record?.session.turns.some(turn => turn.items.some(item => item.type === 'notice' && /Fake Two.*no longer offers/.test(item.text))))
      })
    } finally { await second.quit() }
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

test('a conversation that ran on the agent\'s own choice comes back on it', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-'))
  try {
    const id = await ranOn(stateDir, null)
    const second = await launch(stateDir)
    try {
      const resumed = await second.client.call('session/resume', { runtime: 'fake', sessionId: id }) as Session
      assert.equal(modelOf(resumed), 'fake-1')
    } finally { await second.quit() }
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

const noticesAbout = (host: Host, id: string): number =>
  host.registry.get(runtimeId('fake'), sessionId(id))?.session.turns
    .flatMap(turn => turn.items).filter(item => item.type === 'notice' && /no longer offers/.test(item.text)).length ?? 0

/** The fake's reopened handle, with `fake-2` taken off the shelf. */
const withoutFakeTwo = (runtime: FakeRuntime): void => {
  const resume = runtime.resumeSession.bind(runtime)
  runtime.resumeSession = async (...args) => {
    const live = await resume(...args) as FakeSession
    const options = live.options.bind(live)
    live.options = () => options().map(option => option.id === 'model' && option.type === 'select'
      ? { ...option, choices: option.choices.filter(choice => choice.value !== 'fake-2') } : option)
    return live
  }
}

test('a model that is gone is said once, not on every reopen', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-'))
  try {
    const id = await ranOn(stateDir, 'fake-2')
    for (let reopen = 0; reopen < 2; reopen++) {
      const launched = await launch(stateDir)
      try {
        withoutFakeTwo(launched.runtime)
        await launched.client.call('session/resume', { runtime: 'fake', sessionId: id })
        await new Promise(resolve => setTimeout(resolve, 150))
        assert.ok(noticesAbout(launched.host, id) <= 1, `reopen ${reopen + 1} left ${noticesAbout(launched.host, id)} notices`)
      } finally { await launched.quit() }
    }
    const saved = JSON.parse(await readFile(join(stateDir, 'session-picks.json'), 'utf8')) as { entries: { picks: Record<string, string> }[] }
    assert.equal(saved.entries[0]?.picks['model'], 'fake-1', 'the entry now names the model it is on')
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

test('a model the reopen names itself wins over the one the last turn ran on', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-'))
  try {
    const id = await ranOn(stateDir, 'fake-2')
    const second = await launch(stateDir)
    try {
      const resumed = await second.client.call('session/resume', { runtime: 'fake', sessionId: id, options: { cwd: '/tmp', options: { model: 'fake-1' } } }) as Session
      assert.equal(modelOf(resumed), 'fake-1', 'what a seat or role configures is not undone by a remembered pick')
    } finally { await second.quit() }
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

test('picks of a gone conversation are pruned, and a failed write leaves no scratch file', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-'))
  try {
    const picks = new SessionPicks(join(stateDir, 'session-picks.json'))
    const one = { picks: { model: 'm' }, labels: {} }
    await picks.set(runtimeId('fake'), sessionId('a'), one)
    await picks.set(runtimeId('fake'), sessionId('b'), one)
    await picks.prune((_runtime, id) => String(id) === 'a')
    assert.equal(picks.of(runtimeId('fake'), sessionId('a')), null)
    assert.ok(picks.of(runtimeId('fake'), sessionId('b')))
    // A destination that cannot be renamed over fails the write; its scratch file goes.
    await mkdir(join(stateDir, 'blocked', 'session-picks.json'), { recursive: true })
    const stuck = new SessionPicks(join(stateDir, 'blocked', 'session-picks.json'))
    await assert.rejects(stuck.set(runtimeId('fake'), sessionId('c'), one))
    assert.deepEqual((await readdir(join(stateDir, 'blocked'))).filter(name => name.endsWith('.tmp')), [])
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

/** An agent whose model control carries its own id, `engine`, and is told apart by its category. */
const calledEngine = (runtime: FakeRuntime): void => {
  const rename = (live: FakeSession): FakeSession => {
    const options = live.options.bind(live)
    const setOption = live.setOption.bind(live)
    live.options = () => options().map(option => option.id === 'model' ? { ...option, id: 'engine' } : option)
    live.setOption = async (id, value) => {
      // The fake looks the id up in its own list, so it sees its own list for the call.
      const renamed = live.options
      live.options = options
      try { await setOption(id === 'engine' ? 'model' : id, value) } finally { live.options = renamed }
    }
    return live
  }
  const create = runtime.createSession.bind(runtime)
  runtime.createSession = async (...args) => rename(await create(...args) as FakeSession)
  const resume = runtime.resumeSession.bind(runtime)
  runtime.resumeSession = async (...args) => rename(await resume(...args) as FakeSession)
}

test('a model control with its own id is still reported when its model is gone', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-'))
  try {
    const first = await launch(stateDir)
    let id = ''
    try {
      calledEngine(first.runtime)
      const opened = await first.client.call('session/create', { runtime: 'fake', options: { cwd: '/tmp' } }) as { id: string }
      id = opened.id
      const params = { runtime: 'fake', sessionId: id }
      await first.client.call('session/options/set', { ...params, optionId: 'engine', value: 'fake-2' })
      await first.client.call('turn/send', { ...params, input: [{ type: 'text', text: 'Hello' }] })
      const record = first.host.registry.get(runtimeId('fake'), sessionId(id))!
      await until(() => record.session.turns.length > 0)
      ;(record.live as FakeSession).finish('Done')
      await until(() => record.running.size === 0)
    } finally { await first.quit() }
    const second = await launch(stateDir)
    try {
      withoutFakeTwo(second.runtime)
      calledEngine(second.runtime)
      await second.client.call('session/resume', { runtime: 'fake', sessionId: id })
      await until(() => noticesAbout(second.host, id) === 1)
    } finally { await second.quit() }
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

test('a model the reopen names itself wins over a remembered pick on a control with its own id', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-'))
  try {
    const first = await launch(stateDir)
    let id = ''
    try {
      calledEngine(first.runtime)
      const opened = await first.client.call('session/create', { runtime: 'fake', options: { cwd: '/tmp' } }) as { id: string }
      id = opened.id
      const params = { runtime: 'fake', sessionId: id }
      await first.client.call('session/options/set', { ...params, optionId: 'engine', value: 'fake-2' })
      await first.client.call('turn/send', { ...params, input: [{ type: 'text', text: 'Hello' }] })
      const record = first.host.registry.get(runtimeId('fake'), sessionId(id))!
      await until(() => record.session.turns.length > 0)
      ;(record.live as FakeSession).finish('Done')
      await until(() => record.running.size === 0)
    } finally { await first.quit() }
    const saved = JSON.parse(await readFile(join(stateDir, 'session-picks.json'), 'utf8')) as { entries: { picks: Record<string, string> }[] }
    assert.equal(saved.entries[0]?.picks['engine'], 'fake-2', 'the turn ran on fake-2 under the engine control')
    const second = await launch(stateDir)
    try {
      calledEngine(second.runtime)
      // The seat's or role's configured model, named the way a reopen names one.
      const resumed = await second.client.call('session/resume', { runtime: 'fake', sessionId: id, options: { cwd: '/tmp', model: 'fake-1' } }) as Session
      assert.equal(resumed.options?.find(option => option.id === 'engine')?.currentValue, 'fake-1', 'the remembered engine pick does not undo the model named for this reopen')
    } finally { await second.quit() }
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

test('a write that failed is tried again by the same answer, and a shutdown waits for a queued one', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-'))
  try {
    const path = join(stateDir, 'session-picks.json')
    const picks = new SessionPicks(path)
    const one = { picks: { model: 'm' }, labels: {} }
    await mkdir(path, { recursive: true })
    await assert.rejects(picks.set(runtimeId('fake'), sessionId('a'), one))
    await rm(path, { recursive: true })
    await picks.set(runtimeId('fake'), sessionId('a'), one)
    assert.equal(JSON.parse(await readFile(path, 'utf8')).entries.length, 1, 'the unchanged answer wrote the file this time')
    void picks.set(runtimeId('fake'), sessionId('b'), one)
    await picks.settled()
    assert.equal(JSON.parse(await readFile(path, 'utf8')).entries.length, 2, 'settled waited for the queued write')
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

test('locally removed conversations keep their last picks through startup pruning and Undo', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-removed-'))
  try {
    const id = await ranOn(stateDir, 'fake-2')
    const remove = await launch(stateDir)
    try { await remove.client.call('session/remove', { runtime: 'fake', sessionId: id, removed: true }) } finally { await remove.quit() }
    // Complete an entire launch while hidden, including background pruning.
    const hidden = await launch(stateDir)
    await hidden.quit()
    const again = await launch(stateDir)
    try {
      await again.client.call('session/remove', { runtime: 'fake', sessionId: id, removed: false })
      const resumed = await again.client.call('session/resume', { runtime: 'fake', sessionId: id }) as Session
      assert.equal(modelOf(resumed), 'fake-2')
    } finally { await again.quit() }
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

for (const control of ['renamed', 'removed'] as const) test(`a remembered model whose control is ${control} is reported once and rewritten`, async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-control-'))
  try {
    const first = await launch(stateDir)
    let id = ''
    try {
      calledEngine(first.runtime)
      const opened = await first.client.call('session/create', { runtime: 'fake', options: { cwd: '/tmp' } }) as Session
      id = opened.id
      const params = { runtime: 'fake', sessionId: id }
      await first.client.call('session/options/set', { ...params, optionId: 'engine', value: 'fake-2' })
      await first.client.call('turn/send', { ...params, input: [{ type: 'text', text: 'Hello' }] })
      const record = first.host.registry.get(runtimeId('fake'), sessionId(id))!
      await until(() => record.session.turns.length > 0)
      ;(record.live as FakeSession).finish('Done')
      await until(() => record.running.size === 0)
    } finally { await first.quit() }
    for (let reopen = 0; reopen < 2; reopen++) {
      const launched = await launch(stateDir)
      try {
        if (control === 'removed') {
          const resume = launched.runtime.resumeSession.bind(launched.runtime)
          launched.runtime.resumeSession = async (...args) => {
            const live = await resume(...args) as FakeSession
            const options = live.options.bind(live)
            live.options = () => options().filter(option => option.id !== 'model')
            return live
          }
        }
        await launched.client.call('session/resume', { runtime: 'fake', sessionId: id })
        await until(() => noticesAbout(launched.host, id) === 1)
      } finally { await launched.quit() }
      const saved = JSON.parse(await readFile(join(stateDir, 'session-picks.json'), 'utf8')) as { entries: { picks: Record<string, string> }[] }
      assert.equal(saved.entries[0]?.picks['engine'], undefined, 'the stale control is forgotten')
      if (control === 'renamed') assert.equal(saved.entries[0]?.picks['model'], 'fake-1', 'the replacement records the current model')
    }
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

/** Rewrites the saved picks as an older release wrote them: no categories. */
const asLegacy = async (stateDir: string, picks?: { picks: Record<string, string>, labels: Record<string, string> }): Promise<void> => {
  const path = join(stateDir, 'session-picks.json')
  const saved = JSON.parse(await readFile(path, 'utf8')) as { entries: Record<string, unknown>[] }
  for (const entry of saved.entries) { delete entry['categories']; if (picks) Object.assign(entry, picks) }
  await writeFile(path, JSON.stringify(saved), 'utf8')
}

test('a legacy pick without categories on a removed custom model control is reported once and rewritten', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-legacy-'))
  try {
    const first = await launch(stateDir)
    let id = ''
    try {
      calledEngine(first.runtime)
      const opened = await first.client.call('session/create', { runtime: 'fake', options: { cwd: '/tmp' } }) as Session
      id = opened.id
      const params = { runtime: 'fake', sessionId: id }
      await first.client.call('session/options/set', { ...params, optionId: 'engine', value: 'fake-2' })
      await first.client.call('turn/send', { ...params, input: [{ type: 'text', text: 'Hello' }] })
      const record = first.host.registry.get(runtimeId('fake'), sessionId(id))!
      await until(() => record.session.turns.length > 0)
      ;(record.live as FakeSession).finish('Done')
      await until(() => record.running.size === 0)
    } finally { await first.quit() }
    await asLegacy(stateDir)
    for (let reopen = 0; reopen < 2; reopen++) {
      const launched = await launch(stateDir)
      try {
        const resume = launched.runtime.resumeSession.bind(launched.runtime)
        launched.runtime.resumeSession = async (...args) => {
          const live = await resume(...args) as FakeSession
          const options = live.options.bind(live)
          live.options = () => options().filter(option => option.id !== 'model')
          return live
        }
        await launched.client.call('session/resume', { runtime: 'fake', sessionId: id })
        await until(() => noticesAbout(launched.host, id) === 1)
      } finally { await launched.quit() }
      const saved = JSON.parse(await readFile(join(stateDir, 'session-picks.json'), 'utf8')) as { entries: { picks: Record<string, string> }[] }
      assert.equal(saved.entries[0]?.picks['engine'], undefined, 'the stale control is forgotten')
    }
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

test('two stale legacy model controls raise one notice and one rewrite that forgets both', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-legacy-two-'))
  try {
    const id = await ranOn(stateDir, 'fake-2')
    await asLegacy(stateDir, { picks: { engine: 'fake-gone', brain: 'fake-also-gone' }, labels: { engine: 'Gone', brain: 'Also gone' } })
    const launched = await launch(stateDir)
    try {
      await launched.client.call('session/resume', { runtime: 'fake', sessionId: id })
      await until(() => noticesAbout(launched.host, id) >= 1)
      await new Promise(resolve => setTimeout(resolve, 150))
      assert.equal(noticesAbout(launched.host, id), 1)
    } finally { await launched.quit() }
    const saved = JSON.parse(await readFile(join(stateDir, 'session-picks.json'), 'utf8')) as { entries: { picks: Record<string, string> }[] }
    assert.deepEqual(Object.keys(saved.entries[0]?.picks ?? {}), ['model'], 'neither stale control is left')
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

test('a legacy effort pick on a removed control does not raise the model notice', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-legacy-effort-'))
  try {
    const id = await ranOn(stateDir, 'fake-2')
    await asLegacy(stateDir, { picks: { effort: 'high' }, labels: { effort: 'High' } })
    const launched = await launch(stateDir)
    try {
      await launched.client.call('session/resume', { runtime: 'fake', sessionId: id })
      await new Promise(resolve => setTimeout(resolve, 100))
      assert.equal(noticesAbout(launched.host, id), 0)
    } finally { await launched.quit() }
    const saved = JSON.parse(await readFile(join(stateDir, 'session-picks.json'), 'utf8')) as { entries: { picks: Record<string, string> }[] }
    assert.equal(saved.entries[0]?.picks['effort'], 'high', 'the effort pick is left as it was')
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

test('startup still prunes picks for a confirmed agent deletion', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-deleted-'))
  try {
    const id = await ranOn(stateDir, 'fake-2')
    const db = new TranscriptDatabase(join(stateDir, 'sessions.sqlite'))
    try { db.forget(runtimeId('fake'), sessionId(id), { deleteIndex: true }) } finally { db.close() }
    const launched = await launch(stateDir)
    await launched.quit()
    const saved = JSON.parse(await readFile(join(stateDir, 'session-picks.json'), 'utf8')) as { entries: unknown[] }
    assert.deepEqual(saved.entries, [])
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

const approvalsOf = (session: Session): string | undefined =>
  session.options?.find(option => option.id === HOST_APPROVALS_OPTION_ID)?.currentValue as string | undefined

/**
 * One launch on a runtime that offers the host's Approvals control: picks
 * Allow without asking before a turn, runs the turn, and quits.
 */
const allowedThenRan = async (stateDir: string): Promise<string> => {
  const first = await launch(stateDir)
  first.runtime.hostApprovalsOffered = true
  try {
    const opened = await first.client.call('session/create', { runtime: 'fake', options: { cwd: '/tmp' } }) as Session
    assert.equal(approvalsOf(opened), 'ask')
    const params = { runtime: 'fake', sessionId: opened.id }
    await first.client.call('session/options/set', { ...params, optionId: HOST_APPROVALS_OPTION_ID, value: 'allow' })
    await first.client.call('turn/send', { ...params, input: [{ type: 'text', text: 'Hello' }] })
    const record = first.host.registry.get(runtimeId('fake'), sessionId(opened.id))!
    await until(() => record.session.turns.length > 0)
    ;(record.live as FakeSession).finish('Done')
    await until(() => record.running.size === 0)
    return opened.id
  } finally { await first.quit() }
}

test('a conversation keeps its Approvals choice through a restart, and turning it back to Ask me is kept too', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-'))
  try {
    // The turn's own record of what it ran on keeps the choice beside the model.
    const id = await allowedThenRan(stateDir)
    const second = await launch(stateDir)
    second.runtime.hostApprovalsOffered = true
    try {
      const resumed = await second.client.call('session/resume', { runtime: 'fake', sessionId: id }) as Session
      assert.equal(approvalsOf(resumed), 'allow')
      assert.equal(modelOf(resumed), 'fake-1')
      // Changed after the last turn, with no turn to record it: still kept.
      await second.client.call('session/options/set', { runtime: 'fake', sessionId: id, optionId: HOST_APPROVALS_OPTION_ID, value: 'ask' })
    } finally { await second.quit() }
    const third = await launch(stateDir)
    third.runtime.hostApprovalsOffered = true
    try {
      const resumed = await third.client.call('session/resume', { runtime: 'fake', sessionId: id }) as Session
      assert.equal(approvalsOf(resumed), 'ask')
      const saved = JSON.parse(await readFile(join(stateDir, 'session-picks.json'), 'utf8')) as unknown
      assert.match(JSON.stringify(saved), /"harnessdesk\.approvals":"ask"/)
      const notices = resumed.turns.flatMap(turn => turn.items).filter(item => item.type === 'notice')
      assert.equal(notices.length, 0, 'the choice is not mistaken for a model that is gone')
    } finally { await third.quit() }
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

test('a seat\'s conversation never comes back on a remembered Allow without asking', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-'))
  try {
    const id = await allowedThenRan(stateDir)
    // The conversation is a seat now, under the narrowest ceiling there is.
    await new SeatBook(new EvidenceStore(join(stateDir, 'evidence'))).opened({
      agent: null, briefDigest: null, seat: { runtime: 'fake' }, seatLabel: 'Reader', passedOver: [],
      standing: { kind: 'ceiling', level: 'read' }, ceiling: { level: 'read', hold: 'asked' },
      cwd: '/tmp', session: { runtime: 'fake', sessionId: id }, board: null, role: null, runtimeServers: [],
    })
    const second = await launch(stateDir)
    second.runtime.hostApprovalsOffered = true
    try {
      const resumed = await second.client.call('session/resume', { runtime: 'fake', sessionId: id }) as Session
      assert.equal(approvalsOf(resumed), 'ask', 'the remembered Allow is dropped, not put back')
      assert.equal(modelOf(resumed), 'fake-1')
    } finally { await second.quit() }
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

test('a remembered Allow an agent now refuses under a control of its own is dropped, and the conversation still reopens', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-'))
  try {
    const id = await allowedThenRan(stateDir)
    const second = await launch(stateDir)
    try {
      // The agent declares a control of its own under the host's id; the
      // adapter refuses to write the host's choice to it.
      const resume = second.runtime.resumeSession.bind(second.runtime)
      second.runtime.resumeSession = async (...args) => {
        const live = await resume(...args) as FakeSession
        const options = live.options.bind(live)
        live.options = () => [...options(), { id: HOST_APPROVALS_OPTION_ID, type: 'select', category: 'other', label: 'Approvals',
          currentValue: 'ask', choices: [{ value: 'ask', label: 'Ask' }, { value: 'allow', label: 'Allow' }] }]
        const set = live.setOption.bind(live)
        live.setOption = async (optionId, value) => {
          if (optionId === HOST_APPROVALS_OPTION_ID) throw new OptionRefusedError('The agent holds its own permission control.', optionId, value, false)
          return set(optionId, value)
        }
        return live
      }
      const resumed = await second.client.call('session/resume', { runtime: 'fake', sessionId: id }) as Session
      assert.equal(approvalsOf(resumed), 'ask')
    } finally { await second.quit() }
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

test('an Approvals change on an entry older than categories leaves it legacy: its removed model is still reported, and Approvals is never read as one', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-legacy-approvals-'))
  try {
    const first = await launch(stateDir)
    first.runtime.hostApprovalsOffered = true
    let id = ''
    try {
      calledEngine(first.runtime)
      const opened = await first.client.call('session/create', { runtime: 'fake', options: { cwd: '/tmp' } }) as Session
      id = opened.id
      const params = { runtime: 'fake', sessionId: id }
      await first.client.call('session/options/set', { ...params, optionId: 'engine', value: 'fake-2' })
      await first.client.call('turn/send', { ...params, input: [{ type: 'text', text: 'Hello' }] })
      const record = first.host.registry.get(runtimeId('fake'), sessionId(id))!
      await until(() => record.session.turns.length > 0)
      ;(record.live as FakeSession).finish('Done')
      await until(() => record.running.size === 0)
    } finally { await first.quit() }
    await asLegacy(stateDir)

    // A later release: the person turns Approvals to Allow, with no turn after.
    const second = await launch(stateDir)
    second.runtime.hostApprovalsOffered = true
    try {
      calledEngine(second.runtime)
      await second.client.call('session/resume', { runtime: 'fake', sessionId: id })
      await second.client.call('session/options/set', { runtime: 'fake', sessionId: id, optionId: HOST_APPROVALS_OPTION_ID, value: 'allow' })
    } finally { await second.quit() }
    const kept = JSON.parse(await readFile(join(stateDir, 'session-picks.json'), 'utf8')) as { entries: Record<string, unknown>[] }
    assert.equal('categories' in (kept.entries[0] ?? {}), false, 'the entry is still read as a legacy one')
    assert.equal((kept.entries[0]?.['picks'] as Record<string, string>)[HOST_APPROVALS_OPTION_ID], 'allow')

    // The agent then drops its custom model control and no longer offers Approvals.
    const third = await launch(stateDir)
    try {
      const resume = third.runtime.resumeSession.bind(third.runtime)
      third.runtime.resumeSession = async (...args) => {
        const live = await resume(...args) as FakeSession
        const options = live.options.bind(live)
        live.options = () => options().filter(option => option.id !== 'model')
        return live
      }
      await third.client.call('session/resume', { runtime: 'fake', sessionId: id })
      await until(() => noticesAbout(third.host, id) >= 1)
      await new Promise(resolve => setTimeout(resolve, 100))
      assert.equal(noticesAbout(third.host, id), 1)
    } finally { await third.quit() }
    const saved = JSON.parse(await readFile(join(stateDir, 'session-picks.json'), 'utf8')) as { entries: { picks: Record<string, string>, categories?: Record<string, string> }[] }
    assert.equal(saved.entries[0]?.picks['engine'], undefined, 'the removed model control is forgotten')
    assert.equal(saved.entries[0]?.picks[HOST_APPROVALS_OPTION_ID], 'allow', 'Approvals is not forgotten as a model')
    assert.equal(saved.entries[0]?.categories?.[HOST_APPROVALS_OPTION_ID], undefined, 'Approvals is given no category')
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

test('an Ask me that could not be saved is not lost: the next write or the shutdown writes it, and Allow does not come back', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-retry-'))
  const path = join(stateDir, 'session-picks.json')
  /** A directory where the file goes, so a write cannot land until it is gone. */
  const blocked = async (): Promise<void> => { await rm(path, { force: true }); await mkdir(path); await writeFile(join(path, 'keep'), '') }
  const unblocked = async (): Promise<void> => { await rm(path, { recursive: true, force: true }) }
  const saved = async (): Promise<string | undefined> =>
    (JSON.parse(await readFile(path, 'utf8')) as { entries: { picks: Record<string, string> }[] }).entries[0]?.picks[HOST_APPROVALS_OPTION_ID]
  try {
    // The store on its own: the failed write leaves memory ahead, and flush catches the file up.
    const picks = new SessionPicks(path)
    await picks.set(runtimeId('fake'), sessionId('one'), { picks: { [HOST_APPROVALS_OPTION_ID]: 'allow' }, labels: {}, categories: {} })
    await blocked()
    await assert.rejects(picks.set(runtimeId('fake'), sessionId('one'), { picks: { [HOST_APPROVALS_OPTION_ID]: 'ask' }, labels: {}, categories: {} }))
    await unblocked()
    await picks.flush()
    assert.equal(await saved(), 'ask')
    await rm(path, { force: true })

    // Through the host: the change fails to save, and quitting writes it.
    const id = await allowedThenRan(stateDir)
    assert.equal(await saved(), 'allow')
    const second = await launch(stateDir)
    second.runtime.hostApprovalsOffered = true
    try {
      await second.client.call('session/resume', { runtime: 'fake', sessionId: id })
      await blocked()
      await second.client.call('session/options/set', { runtime: 'fake', sessionId: id, optionId: HOST_APPROVALS_OPTION_ID, value: 'ask' })
      await new Promise(resolve => setTimeout(resolve, 250))
      await unblocked()
    } finally { await second.quit() }
    assert.equal(await saved(), 'ask')
    const third = await launch(stateDir)
    third.runtime.hostApprovalsOffered = true
    try {
      const resumed = await third.client.call('session/resume', { runtime: 'fake', sessionId: id }) as Session
      assert.equal(approvalsOf(resumed), 'ask')
    } finally { await third.quit() }
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})
