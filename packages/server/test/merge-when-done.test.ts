import assert from 'node:assert/strict'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test, type TestContext } from 'node:test'

import { createLeadJournal, type LeadPermissionContext } from '@harnessdesk/lead'
import { approvalId, BROWSER_CANCELLED, type WireNotification, type WorktreeMergeAsked } from '@harnessdesk/protocol'

import { Host } from '../src/host.js'
import { Logger } from '../src/log.js'
import { StateStore } from '../src/state.js'
import { fixture, git } from './fixtures/session-worktree.js'

/**
 * A merge asked for ahead of a turn's end is the host's: made once the
 * conversation's work is over, with no window to do it, and once.
 *
 * No window is connected in any of these. What a window would be told is read
 * from the host's broadcasts and from what it sends one that connects.
 */

const settled = (merge: WorktreeMergeAsked | null | undefined): boolean => merge != null && merge.phase !== 'waiting' && merge.phase !== 'merging'
/** Whether the work a merge was asked for still goes on: `on`, being stopped, or over. */
const workOf = (merge: WorktreeMergeAsked | null | undefined) => (merge as { readonly work?: string } | null | undefined)?.work
const until = async (holds: () => boolean, what: string) => {
  for (let at = 0; at < 600 && !holds(); at += 1) await new Promise(done => setTimeout(done, 10))
  assert.ok(holds(), what)
}
const aBit = () => new Promise(resolve => setTimeout(resolve, 50))
/** Longer than the host takes to look again after an event: enough to see that nothing happened. */
const aWhile = () => new Promise(resolve => setTimeout(resolve, 700))

/** A chat whose merge into main stopped on a conflict, which the person handed to its agent. */
const handed = async (t: TestContext, more: (tree: string) => Promise<void> = async () => {}, leadEnabled = false) => {
  const desk = await fixture(t, false, false, undefined, leadEnabled)
  const { host, repo, tree, pointer, runtime } = desk
  for (const [key, value] of [['user.name', 'Jane Doe'], ['user.email', 'dev@example.com']] as const) git(repo, 'config', key, value)
  await host.call('workspace/open', { path: repo })
  await writeFile(join(tree.path, 'tracked.txt'), 'from the chat\n')
  git(tree.path, 'commit', '-qam', 'Work of the chat')
  await more(tree.path)
  await writeFile(join(repo, 'tracked.txt'), 'from main\n')
  git(repo, 'commit', '-qam', 'Work on main')
  const read = await host.call('worktree/mergeState', { path: tree.path })
  const seen = { branch: read.branch!, tip: read.tip!, mergeHead: read.mergeHead }
  assert.equal((await host.call('worktree/mergeBack', { path: tree.path, base: 'main', seen })).kind, 'conflicts')

  const said: (WorktreeMergeAsked | null)[] = []
  const told: WireNotification[] = []
  host.addBroadcaster(notification => {
    told.push(notification)
    if (notification.method === 'worktree/mergeAsked') said.push(notification.params.merge)
  })
  const session = runtime.sessions.get(String(pointer.sessionId))!
  const merge = { path: tree.path, base: 'main', branch: tree.branch! }
  const say = (text: string) => host.call('turn/queue', { ...pointer, input: [{ type: 'text', text }] })
  /** The press: the conflict goes to the agent as a message, and the merge is asked for with it. */
  const ask = () => host.call('turn/queue', { ...pointer, input: [{ type: 'text', text: 'Resolve it' }], merge })
  const press = async () => {
    await ask()
    for (let at = 0; at < 200 && !session.busy; at += 1) await new Promise(resolve => setTimeout(resolve, 5))
    assert.equal(session.busy, true)
  }
  const resolve = async (text = 'from both\n') => {
    await writeFile(join(tree.path, 'tracked.txt'), text)
    git(tree.path, 'commit', '-qam', 'Merge main')
  }
  const outcome = async (): Promise<WorktreeMergeAsked> => {
    for (let at = 0; at < 1500; at += 1) {
      const last = said.at(-1)
      if (last && settled(last)) return last
      await new Promise(done => setTimeout(done, 10))
    }
    throw new Error(`The merge never settled: ${JSON.stringify(said)}`)
  }
  const kept = (of: Host = host) => of.syncPayload().params.merges?.find(one => one.sessionId === pointer.sessionId)?.merge
  const main = () => readFile(join(repo, 'tracked.txt'), 'utf8')
  return { ...desk, session, said, told, say, ask, press, resolve, outcome, kept, main }
}

/** The agent asks, and the person's answer is the one that cancels the turn. */
const cancelled = async ({ host, session, pointer }: Awaited<ReturnType<typeof handed>>, reason?: string) => {
  void session.askApproval(approvalId('one'), { label: 'Cancel the turn', intent: 'cancel' })
  const [approval] = host.registry.get(pointer.runtime, pointer.sessionId)!.approvals.values()
  await host.call('approval/respond', { ...pointer, approvalId: approval!.id, decision: { type: 'cancel' }, ...(reason ? { reason } : {}) })
}

/** The Lead's own way to stop the chat, on a desk where it manages chats. */
const leadStops = async ({ host, tree, pointer }: Awaited<ReturnType<typeof handed>>) => {
  // The project of this Lead is the folder the chat works in.
  const project = { id: 'project-demo', path: tree.path }
  const journal = await createLeadJournal({ read: async () => [], append: async () => {} })
  await journal.setPolicy({ version: 1, revision: 1, mode: 'manage', rules: [] })
  await journal.updateBudget({ version: 1, type: 'initialize', logicalGoalId: 'ordinary-delegation', now: Date.now(), caps: { usdMicros: 100000, rounds: 3 }, freshnessMs: 60000 })
  const context = (): LeadPermissionContext => ({ desk: journal.state.policy!, projectPolicy: null, project, approved: null, budget: null, now: Date.now(), policyInterpretation: 'idle' })
  const service = host.createLeadService({ journal, project, prices: {},
    resolveTool: async () => ({ project, runId: null, start: null, stepId: null, context: context() }),
    freezePlan: async proposal => proposal, readEvidence: async () => { throw new Error('unused') },
    createSupervisor: () => ({ live: false, ensure: async () => {}, send: async () => ({ status: 'completed', text: '' }), stop: async () => {}, ownershipWithdrawn() {} }) })
  await service.setEnabled(true)
  let said: unknown
  return async () => {
    const done = await journal.execute({ id: 'stop-1', request: { method: 'lead/chat/stop', params: { id: `${pointer.runtime}:${pointer.sessionId}` }, project, runId: null, start: null }, context: context() },
      async parsed => ({ value: await host.call(parsed.method, parsed.params as never).catch(error => { said = error; throw error }), identity: null }))
    return done.outcome === 'succeeded' ? done.outcome : said ?? done.decision.reason
  }
}

// Each case has a repository and a desk of its own.
describe('a merge asked for ahead of a turn’s end', { concurrency: 3 }, () => {
  test('a merge asked for is made when the turn ends, with no window open, once, and the chat is news', async t => {
    const { host, repo, session, said, press, resolve, outcome, kept, main, pointer } = await handed(t)
    await press()
    assert.equal(kept()?.phase, 'waiting')
    await resolve()
    assert.equal(await main(), 'from main\n', 'nothing is merged while the turn runs')
    session.finish('Resolved')

    const done = await outcome()
    assert.equal(done.phase, 'merged')
    assert.equal(done.merged?.base, 'main')
    assert.equal(await main(), 'from both\n')
    assert.deepEqual(said.map(one => one?.phase), ['waiting', 'merging', 'merged'])
    // A window that connects now is told as well.
    assert.deepEqual(kept(), done)

    // Told as any finished work is: the row is new again although it was opened after the turn.
    const row = (await host.call('session/index', {})).data.find(one => one.id === pointer.sessionId)!
    assert.ok(row.lastCompletedAt! >= done.at && row.lastCompletedAt! > (row.lastOpenedAt ?? 0))

    // Once: what the next turn commits waits for a press of its own.
    const at = git(repo, 'rev-parse', 'main')
    await host.call('turn/send', { ...pointer, input: [{ type: 'text', text: 'More' }] })
    assert.equal(kept(), undefined, 'the person went on')
    await resolve('more\n')
    session.finish('Done')
    await aWhile()
    assert.equal(git(repo, 'rev-parse', 'main'), at)
  })

  test('it waits for the messages that waited before it was asked for, and for what the turns left running', async t => {
    const { runtime, session, said, say, ask, resolve, outcome, pointer } = await handed(t)
    await say('First this')
    await say('Then this')
    await ask()
    const task = { id: 'bg-1', label: 'Test run', kind: 'command', startedAt: 1 } as const
    runtime.tasks.put(String(pointer.sessionId), [{ ...task, state: 'running' }] as never)
    for (const turn of ['the first', 'the second']) {
      session.finish(turn)
      await aWhile()
      assert.equal(session.busy, true, `after ${turn}, the next message has its turn`)
      assert.deepEqual(said.map(one => one?.phase), ['waiting'])
    }
    await resolve()
    session.finish('Resolved')
    await aWhile()
    assert.deepEqual(said.map(one => one?.phase), ['waiting'], 'its test run still goes on')
    runtime.tasks.put(String(pointer.sessionId), [{ ...task, state: 'completed' }] as never)
    assert.equal((await outcome()).phase, 'merged')
  })

  test('whatever the person does in the chat after they asked calls it off, says so, and leaves main alone', { concurrency: 3 }, async t => {
    type Desk = Awaited<ReturnType<typeof handed>>
    const task = { id: 'bg-1', label: 'Dev server', kind: 'command', startedAt: 1, state: 'running' } as const
    const chat = ({ pointer }: Desk) => `${pointer.runtime}:${pointer.sessionId}`
    /** An agent that reports a turn the person stopped as a clean one. */
    const cleanStop = ({ session }: Desk) => { session.interrupt = async () => session.finish('Stopped, all well') }
    /** The agent is done, and its turn is over, with the work in place. */
    const done = async (desk: Desk) => { await desk.resolve(); desk.session.finish('Resolved') }
    const stopped = 'Not merged into main: you pressed Stop.', wrote = 'Not merged into main: you wrote since.', queue = 'Not merged into main: you changed the messages waiting.'
    const cases: Record<string, { readonly reason: string; readonly act: (desk: Desk) => Promise<unknown> }> = {
      'Stop, with an agent that calls the turn clean': { reason: stopped, act: async desk => {
        cleanStop(desk)
        await desk.resolve()
        await desk.host.call('turn/interrupt', desk.pointer)
      } },
      'Stop, once only sub-agents still work': { reason: stopped, act: async desk => {
        const { runtime, session, pointer, host } = desk
        const turn = [...host.registry.get(pointer.runtime, pointer.sessionId)!.running][0]!
        await done(desk)
        runtime.emit({ type: 'session/status', sessionId: pointer.sessionId, status: { type: 'idle', subagentsRunning: true } })
        await aWhile()
        session.interrupt = async () => runtime.emit({ type: 'session/status', sessionId: pointer.sessionId, status: { type: 'idle' } })
        await host.call('turn/interrupt', { ...pointer, turn: String(turn) })
      } },
      'Stop, once only a background command still works': { reason: stopped, act: async desk => {
        desk.runtime.tasks.put(String(desk.pointer.sessionId), [task] as never)
        await done(desk)
        await aWhile()
        assert.deepEqual(await desk.host.call('tasks/stop', { ...desk.pointer, taskId: task.id }), { stopped: true })
      } },
      'Stop, a moment after the turn was over': { reason: stopped, act: async desk => {
        const turn = [...desk.host.registry.get(desk.pointer.runtime, desk.pointer.sessionId)!.running][0]!
        await done(desk)
        assert.deepEqual(await desk.host.call('turn/interrupt', { ...desk.pointer, turn: String(turn) }), { ended: true })
      } },
      'Stop from the phone': { reason: stopped, act: async desk => {
        cleanStop(desk)
        await desk.resolve()
        await desk.host.call('workspace/stop', { id: chat(desk) })
      } },
      'a message behind the turn': { reason: wrote, act: async desk => {
        await desk.say('Leave the tests out')
        await done(desk)
        await aWhile()
        desk.session.finish('Left out')
      } },
      'words put into the running turn': { reason: wrote, act: async desk => {
        await desk.host.call('turn/steer', { ...desk.pointer, input: [{ type: 'text', text: 'Mind the tests' }] })
        await done(desk)
      } },
      'a reply from the phone': { reason: wrote, act: async desk => {
        await desk.host.call('workspace/session/send', { id: chat(desk), text: 'Mind the tests' })
        await done(desk)
        await aWhile()
        desk.session.finish('Minded')
      } },
      'a waiting message taken back': { reason: queue, act: async desk => {
        const waiting = desk.host.registry.get(desk.pointer.runtime, desk.pointer.sessionId)!.queue.messages[0]!
        await desk.host.call('turn/queue/cancel', { ...desk.pointer, id: waiting.id })
        await done(desk)
      } },
      // An agent or a change that cannot do one of these refuses it: that it was asked for is what counts.
      'asking for a walkthrough of the change': { reason: wrote, act: async desk => {
        await desk.host.call('walkthrough/write', { runtime: String(desk.pointer.runtime), sessionId: String(desk.pointer.sessionId), staged: false, change: 'one' }).catch(() => {})
        await done(desk)
      } },
      'compacting it': { reason: 'Not merged into main: you compacted this chat.', act: async desk => {
        await desk.host.call('session/compact', desk.pointer).catch(() => {})
        await done(desk)
      } },
      'changing its goal': { reason: 'Not merged into main: you changed its goal.', act: async desk => {
        await desk.host.call('session/goal', { ...desk.pointer, objective: null }).catch(() => {})
        await done(desk)
      } },
      'aborting the merge in Changes': { reason: 'Not merged into main: you aborted the merge.', act: async ({ host, tree, session }) => {
        const { mergeHead } = await host.call('worktree/mergeState', { path: tree.path })
        await host.call('git/mergeAbort', { root: tree.path, mergeHead: mergeHead! })
        session.finish('Nothing left to resolve')
      } },
      'archiving it': { reason: 'Not merged into main: you archived this chat.', act: async desk => {
        await desk.host.call('session/archive', { ...desk.pointer, archived: true })
        await done(desk)
      } },
      'removing it': { reason: 'Not merged into main: you removed this chat.', act: async desk => {
        await desk.resolve()
        await desk.host.call('session/remove', { ...desk.pointer, removed: true })
      } },
      'Don’t merge, while a server keeps it waiting': { reason: 'Not merged into main: you called it off.', act: async desk => {
        desk.runtime.tasks.put(String(desk.pointer.sessionId), [task] as never)
        await done(desk)
        await aWhile()
        await desk.host.call('worktree/mergeCallOff', { path: desk.tree.path, ...desk.pointer })
        desk.runtime.tasks.put(String(desk.pointer.sessionId), [] as never)
      } },
    }
    await Promise.all(Object.entries(cases).map(([name, { reason, act }]) => t.test(name, async t => {
      const desk = await handed(t)
      // The one that takes a message back needs one that waited before.
      if (name === 'a waiting message taken back') { await desk.say('First this'); await desk.say('Then this'); await desk.ask(); desk.session.finish('The first') ; await aWhile() } else await desk.press()
      const at = git(desk.repo, 'rev-parse', 'main')
      await act(desk)
      await aWhile()
      assert.deepEqual([desk.kept()?.phase, desk.kept()?.reason], ['off', reason])
      assert.equal(git(desk.repo, 'rev-parse', 'main'), at)
      assert.ok(!desk.said.some(one => one?.phase === 'merging'))
      // They did it themselves: nothing waits for them, and the bell has nothing to say.
      assert.deepEqual((await desk.host.call('lead/inbox/read', {})).items.filter(item => item.needsYou), [])
    })))
  })

  /** A file the chat committed whose content the repository has lost: nobody can open the change that holds it. */
  const unreadable = async ({ repo, tree }: Pick<Awaited<ReturnType<typeof handed>>, 'repo' | 'tree'>) => {
    const blob = git(tree.path, 'rev-parse', 'HEAD:lost.txt')
    await rm(join(repo, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true })
  }

  test('one that was called off can be asked for again while the agent works, and is then made once', async t => {
    const { host, tree, session, said, say, press, resolve, outcome, kept, main, pointer } = await handed(t)
    const again = () => host.call('worktree/mergeAskAgain', { path: tree.path, ...pointer })
    await press()
    await host.call('turn/steer', { ...pointer, input: [{ type: 'text', text: 'Mind the tests' }] })
    // More words in the same work leave it there to be asked for again.
    await host.call('turn/steer', { ...pointer, input: [{ type: 'text', text: 'All of them' }] })
    assert.deepEqual([kept()?.phase, kept()?.reason], ['off', 'Not merged into main: you wrote since.'])
    // Two windows ask at once: it is one merge.
    await Promise.all([again(), again()])
    assert.deepEqual([kept()?.phase, kept()?.reason], ['waiting', undefined])
    // It is called off as before, too, and asked for once more.
    await say('And the notes')
    assert.equal(kept()?.phase, 'off')
    await again()
    session.finish('Tests minded')
    await aWhile()
    assert.equal(session.busy, true, 'the message that waited has its turn')
    assert.equal(kept()?.phase, 'waiting')
    await resolve()
    session.finish('Resolved')
    assert.equal((await outcome()).phase, 'merged')
    assert.equal(await main(), 'from both\n')
    assert.deepEqual(said.map(one => one?.phase), ['waiting', 'off', 'waiting', 'off', 'waiting', 'merging', 'merged'])
    // What is made is not asked for again.
    await assert.rejects(again(), /no longer there to ask for/)
  })

  test('one that was called off is behind the person once they write on after that work', async t => {
    const { host, session, press, resolve, kept, pointer } = await handed(t)
    await press()
    await host.call('turn/steer', { ...pointer, input: [{ type: 'text', text: 'Mind the tests' }] })
    await resolve()
    session.finish('Resolved')
    await aWhile()
    assert.equal(kept()?.phase, 'off')
    await host.call('turn/send', { ...pointer, input: [{ type: 'text', text: 'More' }] })
    assert.equal(kept(), undefined)
  })

  test('a turn the person stopped is never merged by a later press, however its agent reports it', { concurrency: 3 }, async t => {
    type Desk = Awaited<ReturnType<typeof handed>>
    const write = (desk: Desk) => desk.host.call('turn/steer', { ...desk.pointer, input: [{ type: 'text', text: 'Mind the tests' }] })
    const stop = (desk: Desk) => desk.host.call('turn/interrupt', desk.pointer)
    const cases: Record<string, (desk: Desk) => Promise<unknown>> = {
      'Stop': stop,
      'Stop, after a message had called it off': async desk => { await write(desk); await stop(desk) },
      'Stop, and a message after it': async desk => { await stop(desk); await write(desk) },
      'Stop from the phone': desk => desk.host.call('workspace/stop', { id: `${desk.pointer.runtime}:${desk.pointer.sessionId}` }),
      'an answer that ends the turn': desk => cancelled(desk),
      'an answer that ends the turn, with a reason': desk => cancelled(desk, 'Use the other folder'),
    }
    await Promise.all(Object.entries(cases).map(([name, act]) => t.test(name, async t => {
      const desk = await handed(t)
      const { host, repo, tree, session, press, resolve, kept, pointer } = desk
      const again = () => host.call('worktree/mergeAskAgain', { path: tree.path, ...pointer })
      await press()
      // It takes its time to stop, and calls the turn clean when it has.
      session.interrupt = async () => {}
      await resolve('half done\n')
      const at = git(repo, 'rev-parse', 'main')
      await act(desk)
      await assert.rejects(again(), /no longer there to ask for/)
      assert.deepEqual([kept()?.phase, kept()?.reason, workOf(kept())], ['off', 'Not merged into main: you pressed Stop.', 'stopped'])
      session.finish('Stopped, all well')
      await aWhile()
      await assert.rejects(again(), /no longer there to ask for/)
      assert.equal(workOf(kept()), undefined, 'that turn is over')
      assert.equal(git(repo, 'rev-parse', 'main'), at)
    })))
  })

  test('no merge is asked for ahead, the first time either, in a turn that was stopped, however its agent reports it', { concurrency: 3 }, async t => {
    type Desk = Awaited<ReturnType<typeof handed>>
    const running = ({ host, pointer }: Desk) => [...host.registry.get(pointer.runtime, pointer.sessionId)!.running][0]!
    // Nothing was asked for when it was stopped, so there is no merge on record that it could have called off.
    const cases: Record<string, (desk: Desk) => Promise<unknown>> = {
      'Stop': desk => desk.host.call('turn/interrupt', desk.pointer),
      'Stop, for the turn on the screen': desk => desk.host.call('turn/interrupt', { ...desk.pointer, turn: String(running(desk)) }),
      'Stop from the phone': desk => desk.host.call('workspace/stop', { id: `${desk.pointer.runtime}:${desk.pointer.sessionId}` }),
      'an answer that ends the turn': desk => cancelled(desk),
    }
    await Promise.all(Object.entries(cases).map(([name, act]) => t.test(name, async t => {
      const desk = await handed(t)
      const { repo, session, said, say, ask, press, resolve, outcome, kept, main } = desk
      await say('Some work')
      const stops = session.interrupt.bind(session)
      session.interrupt = async () => {}
      await resolve('half done\n')
      const at = git(repo, 'rev-parse', 'main')
      await act(desk)
      await assert.rejects(ask(), /was stopped and has not ended yet, so a merge cannot be asked for ahead/)
      session.finish('Stopped, all well')
      await aWhile()
      assert.equal(session.busy, false, 'the message did not go')
      assert.equal(kept(), undefined)
      assert.equal(git(repo, 'rev-parse', 'main'), at)
      // The next turn is another matter.
      session.interrupt = stops
      await press()
      await resolve('all done\n')
      session.finish('Resolved')
      assert.equal((await outcome()).phase, 'merged')
      assert.equal(await main(), 'all done\n')
      assert.deepEqual(said.map(one => one?.phase), ['waiting', 'merging', 'merged'])
    })))
  })

  test('a Stop that is refused stops nothing: the merge is still asked for in that turn, the first time and again', { concurrency: 2 }, async t => {
    /** The message that waited is on its way to the agent, and Stop is pressed before its turn has begun. */
    const refused = async ({ host, session, pointer }: Awaited<ReturnType<typeof handed>>) => {
      session.sendDelayMs = 600
      session.finish('Done with the first')
      // With the agent, not only taken from the queue: a Stop before that keeps the message here.
      await until(() => session.taking, 'the message is going out')
      await assert.rejects(host.call('turn/interrupt', pointer), /still starting. Try Stop again/)
      assert.equal(session.busy, false)
      await until(() => session.busy, 'its turn has begun')
      session.sendDelayMs = 0
    }
    await Promise.all([
      t.test('the first time', async t => {
        const desk = await handed(t)
        await desk.say('Some work')
        await desk.say('Then this')
        await refused(desk)
        await desk.ask()
        assert.equal(desk.kept()?.phase, 'waiting')
      }),
      t.test('again', async t => {
        const desk = await handed(t)
        const { host, tree, session, say, press, resolve, outcome, kept, main, pointer } = desk
        await press()
        await say('And the notes')
        await refused(desk)
        // They did press it, so it is called off; the turn goes on.
        assert.deepEqual([kept()?.phase, kept()?.reason, workOf(kept())], ['off', 'Not merged into main: you pressed Stop.', 'on'])
        await host.call('worktree/mergeAskAgain', { path: tree.path, ...pointer })
        await resolve()
        session.finish('Noted')
        assert.equal((await outcome()).phase, 'merged')
        assert.equal(await main(), 'from both\n')
      }),
      t.test('by the Lead, which leaves a waiting merge as it was', async t => {
        const desk = await handed(t, undefined, true)
        const { host, session, say, ask, resolve, outcome, kept, pointer } = desk
        const stop = await leadStops(desk)
        await say('Some work')
        await ask()
        // Long enough that a busy machine presses Stop before the turn begins.
        session.sendDelayMs = 3_000
        session.finish('Done with the first')
        await until(() => host.registry.get(pointer.runtime, pointer.sessionId)!.queue.messages.some(one => one.state === 'sending'), 'the message is going out')
        await aBit()
        assert.match(String(await stop()), /still starting. Try Stop again/)
        assert.equal(kept()?.phase, 'waiting')
        await until(() => session.busy, 'its turn has begun')
        await resolve()
        session.finish('Resolved')
        assert.equal((await outcome()).phase, 'merged')
      }),
    ])
  })

  test('a Stop the agent was told of counts from the press on, also when no answer came of it', async t => {
    const { host, session, say, ask, pointer } = await handed(t)
    await say('Some work')
    session.interrupt = async () => { await assert.rejects(ask(), /was stopped/); throw new Error('The agent did not answer.') }
    await assert.rejects(host.call('turn/interrupt', pointer), /did not answer/)
    // It was told, and may stop yet.
    await assert.rejects(ask(), /was stopped/)
  })

  test('a Stop pressed before the turn has an id counts for that turn, with no merge asked for yet', async t => {
    const { host, repo, session, say, ask, resolve, kept, pointer } = await handed(t)
    session.sendDelayMs = 600
    session.interrupt = async () => {}
    const sent = say('Some work')
    await new Promise(done => setTimeout(done, 200))
    assert.equal(host.registry.get(pointer.runtime, pointer.sessionId)!.running.size, 0)
    await host.call('turn/interrupt', pointer)
    await assert.rejects(ask(), /was stopped and has not ended yet/)
    await sent
    assert.equal(session.busy, true)
    await resolve('half done\n')
    const at = git(repo, 'rev-parse', 'main')
    await assert.rejects(ask(), /was stopped and has not ended yet/)
    session.finish('Stopped, all well')
    await aWhile()
    assert.equal(kept(), undefined)
    assert.equal(git(repo, 'rev-parse', 'main'), at)
  })

  test('no merge is asked for ahead in a turn the Lead stopped', async t => {
    const desk = await handed(t, undefined, true)
    const { repo, session, say, ask, resolve, kept } = desk
    const stop = await leadStops(desk)
    await say('Some work')
    session.interrupt = async () => {}
    await resolve('half done\n')
    const at = git(repo, 'rev-parse', 'main')
    assert.equal(await stop(), 'succeeded')
    await assert.rejects(ask(), /was stopped and has not ended yet/)
    session.finish('Stopped, all well')
    await aWhile()
    assert.equal(kept(), undefined)
    assert.equal(git(repo, 'rev-parse', 'main'), at)
  })

  test('Cancel on a browser hand-off refuses that one call: the turn goes on, and so does the merge', { concurrency: 2 }, async t => {
    await Promise.all(Object.entries({ 'in the browser pane': { type: 'option', optionId: BROWSER_CANCELLED }, 'in the list of what waits': { type: 'cancel' } } as const).map(([name, decision]) => t.test(name, async t => {
      const { host, session, said, press, resolve, outcome, kept, pointer } = await handed(t)
      await press()
      const handoff = host.browserAccess.handoff('Sign in to example.com', { invocation: 'call-1', profile: 'default', caller: pointer } as never).then(() => 'returned', (error: Error) => error.message)
      const waiting = () => [...host.registry.get(pointer.runtime, pointer.sessionId)!.approvals.values()]
      await until(() => waiting().length > 0, 'the hand-off waits')
      await host.call('approval/respond', { ...pointer, approvalId: waiting()[0]!.id, decision })
      assert.match(await handoff, /cancelled/)
      assert.deepEqual([kept()?.phase, session.busy], ['waiting', true])
      await resolve()
      session.finish('Resolved')
      assert.equal((await outcome()).phase, 'merged')
      assert.deepEqual(said.map(one => one?.phase), ['waiting', 'merging', 'merged'])
    })))
  })

  test('no merge is asked for ahead behind messages that a Stop holds, since no turn would come of it', async t => {
    const { host, repo, session, say, ask, resolve, kept, pointer } = await handed(t)
    await say('Some work')
    await say('Then this')
    session.interrupt = async () => session.finish('Stopped, all well')
    await resolve('half done\n')
    const at = git(repo, 'rev-parse', 'main')
    await host.call('turn/interrupt', pointer)
    await assert.rejects(ask(), /Messages are waiting here.*so a merge cannot be asked for ahead/)
    await aWhile()
    assert.equal(kept(), undefined)
    assert.equal(git(repo, 'rev-parse', 'main'), at)
    const queue = () => host.registry.get(pointer.runtime, pointer.sessionId)!.queue.messages
    assert.equal(queue().length, 1, 'only the one that waited before')
    await host.call('turn/queue/cancel', { ...pointer, id: queue()[0]!.id })
    await ask()
    assert.deepEqual([kept()?.phase, session.busy], ['waiting', true])
  })

  test('a merge is not made of an earlier turn when the message it was asked with did not go', async t => {
    const { repo, session, say, ask, resolve, outcome } = await handed(t)
    await say('Some work')
    await ask()
    await resolve('half done\n')
    const at = git(repo, 'rev-parse', 'main')
    session.sendFailure = new Error('The agent went away.')
    session.finish('Some work done')
    const stopped = await outcome()
    assert.deepEqual([stopped.phase, stopped.reason], ['stopped', 'Not merged into main: a message here was not sent.'])
    assert.equal(git(repo, 'rev-parse', 'main'), at)
  })

  test('nor is one asked for ahead in a turn that is stopped for a message sent now', async t => {
    const { host, runtime, session, say, ask, kept, pointer } = await handed(t)
    Object.assign(runtime.info.capabilities, { steer: false })
    await say('Some work')
    await say('Then this')
    session.interrupt = async () => {}
    const waiting = host.registry.get(pointer.runtime, pointer.sessionId)!.queue.messages[0]!
    await host.call('turn/queue/now', { ...pointer, id: waiting.id })
    await assert.rejects(ask(), /was stopped and has not ended yet/)
    session.finish('Stopped, all well')
    await until(() => session.busy, 'the message has its turn')
    await ask()
    assert.equal(kept()?.phase, 'waiting')
  })

  test('one that was called off cannot be asked for again from the moment its turn is over', async t => {
    const { host, repo, tree, session, press, resolve, kept, pointer } = await handed(t)
    await press()
    await host.call('turn/steer', { ...pointer, input: [{ type: 'text', text: 'Mind the tests' }] })
    await resolve()
    const at = git(repo, 'rev-parse', 'main')
    session.finish('Resolved')
    await assert.rejects(host.call('worktree/mergeAskAgain', { path: tree.path, ...pointer }), /no longer there to ask for/)
    await aWhile()
    assert.deepEqual([kept()?.phase, workOf(kept())], ['off', undefined])
    assert.equal(git(repo, 'rev-parse', 'main'), at)
  })

  test('Send now stops the turn it makes room in: the merge is asked for again in the next one, not in that', async t => {
    for (const report of ['a clean one', 'an interrupted one']) await t.test(`its agent calls it ${report}`, async t => {
      const { host, repo, tree, runtime, session, say, press, resolve, outcome, kept, main, pointer } = await handed(t)
      const again = () => host.call('worktree/mergeAskAgain', { path: tree.path, ...pointer })
      // An agent that takes no words during a turn, so the turn ends for them.
      Object.assign(runtime.info.capabilities, { steer: false })
      await press()
      await say('And the notes')
      assert.equal(workOf(kept()), 'on')
      const interrupted = session.interrupt.bind(session)
      session.interrupt = async () => {}
      await resolve('half done\n')
      const at = git(repo, 'rev-parse', 'main')
      const waiting = host.registry.get(pointer.runtime, pointer.sessionId)!.queue.messages[0]!
      const sent = host.call('turn/queue/now', { ...pointer, id: waiting.id })
      await until(() => workOf(kept()) === 'stopped', 'that turn was stopped')
      await assert.rejects(again(), /no longer there to ask for/)
      // The agent says so a moment after it took the stop.
      await aWhile()
      if (report === 'a clean one') session.finish('Stopped, all well')
      else await interrupted()
      await sent
      await until(() => session.busy && workOf(kept()) === 'on', 'the next message has its turn')
      await aWhile()
      assert.equal(git(repo, 'rev-parse', 'main'), at)
      await again()
      await resolve('all done\n')
      session.finish('Noted')
      assert.equal((await outcome()).phase, 'merged')
      assert.equal(await main(), 'all done\n')
    })
  })

  test('a background command stopped while the turn goes on leaves the merge to be asked for again', async t => {
    const { host, tree, runtime, press, kept, pointer } = await handed(t)
    await press()
    runtime.tasks.put(String(pointer.sessionId), [{ id: 'bg-1', label: 'Dev server', kind: 'command', startedAt: 1, state: 'running' }] as never)
    await host.call('tasks/stop', { ...pointer, taskId: 'bg-1' })
    assert.deepEqual([kept()?.phase, workOf(kept())], ['off', 'on'])
    await host.call('worktree/mergeAskAgain', { path: tree.path, ...pointer })
    assert.equal(kept()?.phase, 'waiting')
  })

  test('one that was called off is over with its turn and the messages waiting for it, though a server runs on', async t => {
    const { host, tree, runtime, session, say, press, resolve, kept, pointer } = await handed(t)
    const again = () => host.call('worktree/mergeAskAgain', { path: tree.path, ...pointer })
    runtime.tasks.put(String(pointer.sessionId), [{ id: 'bg-1', label: 'Dev server', kind: 'command', startedAt: 1, state: 'running' }] as never)
    await press()
    await say('And the notes')
    session.finish('Resolved')
    await aWhile()
    assert.equal(session.busy, true, 'the message that waited has its turn')
    assert.deepEqual([kept()?.phase, workOf(kept())], ['off', 'on'])
    await resolve()
    session.finish('Noted')
    await until(() => workOf(kept()) === undefined, 'the work is over')
    await assert.rejects(again(), /no longer there to ask for/)
    // A turn nobody wrote for: the agent heard from its server.
    await session.send([{ type: 'text', text: 'The server says something' }])
    await aWhile()
    assert.equal(session.busy, true)
    assert.equal(workOf(kept()), undefined)
    await assert.rejects(again(), /no longer there to ask for/)
    session.finish('Heard')
    await aWhile()
    await host.call('turn/send', { ...pointer, input: [{ type: 'text', text: 'More' }] })
    await aWhile()
    assert.equal(kept(), undefined)
  })

  test('it is not asked for again of a change that cannot be opened, and stays called off', async t => {
    const desk = await handed(t, async tree => {
      await writeFile(join(tree, 'lost.txt'), 'only in this chat\n')
      git(tree, 'add', '.'); git(tree, 'commit', '-qm', 'More of the chat')
    })
    await desk.press()
    await desk.host.call('worktree/mergeCallOff', { path: desk.tree.path, ...desk.pointer })
    const off = desk.kept()
    await unreadable(desk)
    await assert.rejects(desk.host.call('worktree/mergeAskAgain', { path: desk.tree.path, ...desk.pointer }), /its merge into main cannot be asked for ahead/)
    assert.deepEqual(desk.kept(), off)
  })

  test('a Stop pressed while the message is still on its way counts', async t => {
    const { host, repo, pointer, session, ask, resolve, kept } = await handed(t)
    session.sendDelayMs = 600
    const asked = ask()
    await new Promise(done => setTimeout(done, 200))
    await host.call('turn/interrupt', pointer).catch(() => {})
    await asked
    const at = git(repo, 'rev-parse', 'main')
    await resolve()
    session.finish('Resolved')
    await aWhile()
    assert.deepEqual([kept()?.phase, kept()?.reason], ['off', 'Not merged into main: you pressed Stop.'])
    assert.equal(git(repo, 'rev-parse', 'main'), at)
  })

  test('nothing is asked for with a message the agent did not take', async t => {
    const { session, ask, kept } = await handed(t)
    session.sendFailure = new Error('The agent went away.')
    await assert.rejects(ask())
    assert.equal(kept(), undefined)
  })

  test('no merge is asked for of a change that cannot be opened, and its message does not go', async t => {
    const desk = await handed(t, async tree => {
      await writeFile(join(tree, 'lost.txt'), 'only in this chat\n')
      git(tree, 'add', '.'); git(tree, 'commit', '-qm', 'More of the chat')
    })
    await unreadable(desk)
    const at = git(desk.repo, 'rev-parse', 'main')
    await assert.rejects(desk.ask(), /What this branch changes could not be read, so its merge into main cannot be asked for ahead/)
    assert.equal(desk.kept(), undefined)
    assert.equal(desk.session.busy, false)
    await aWhile()
    assert.equal(git(desk.repo, 'rev-parse', 'main'), at)
  })

  test('what the turn left is not merged when it cannot be opened by then', async t => {
    const desk = await handed(t)
    await desk.press()
    await desk.resolve()
    await writeFile(join(desk.tree.path, 'lost.txt'), 'only in this chat\n')
    git(desk.tree.path, 'add', '.'); git(desk.tree.path, 'commit', '-qm', 'And more')
    await unreadable(desk)
    const at = git(desk.repo, 'rev-parse', 'main')
    desk.session.finish('Resolved')
    const stopped = await desk.outcome()
    assert.deepEqual([stopped.phase, stopped.reason], ['stopped', 'Not merged into main: what its commits change could not be read.'])
    assert.equal(git(desk.repo, 'rev-parse', 'main'), at)
    assert.ok(!desk.said.some(one => one?.phase === 'merging'))
  })

  test('an answer the agent waits for is part of the work, and a no with words or one that ends the turn is not', async t => {
    for (const [answer, phase] of [['allow', 'waiting'], ['deny', 'waiting'], ['deny with a reason', 'off'], ['cancel', 'off']] as const) await t.test(answer, async t => {
      const { host, session, press, kept, pointer } = await handed(t)
      await press()
      void session.askApproval(approvalId('one'), answer === 'cancel' ? { label: 'Cancel the turn', intent: 'cancel' } : undefined)
      const approval = [...host.registry.get(pointer.runtime, pointer.sessionId)!.approvals.values()][0]!
      const option = 'options' in approval ? approval.options!.find(one => answer === 'allow' ? one.intent === 'approve' : one.intent !== 'approve' && one.intent !== 'approveAlways')! : null
      await host.call('approval/respond', { ...pointer, approvalId: approval.id, decision: { type: 'option', optionId: option!.id },
        ...(answer === 'deny with a reason' ? { reason: 'Use the other folder' } : {}) } as never)
      assert.equal(kept()?.phase, phase)
    })
  })

  test('a quit between the turn’s end and the merge counts as work, and the next start says what is true', async t => {
    const { host, home, repo, runtime, press, resolve, kept, session } = await handed(t)
    await press()
    await resolve()
    session.finish('Resolved')
    assert.equal(kept()?.phase, 'waiting')
    assert.deepEqual([host.workInProgress(), host.workingConversations()], [1, 1])
    const at = git(repo, 'rev-parse', 'main')
    await host.dispose()
    assert.equal(git(repo, 'rev-parse', 'main'), at)

    const next = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'), libraryHome: join(home, 'library'),
      logger: new Logger('test', { level: 'error', console: false }) })
    next.register(runtime)
    t.after(async () => next.dispose())
    await next.start()
    assert.deepEqual([kept(next)?.phase, kept(next)?.reason], ['stopped', 'Not merged into main: HarnessDesk closed before it was made.'])
    assert.deepEqual([next.workInProgress(), next.workingConversations()], [0, 0])
  })

  test('work under way ends with the merge, so a desk that closes when its agents are done makes it first', async t => {
    const { host, press, resolve, session, said, outcome } = await handed(t)
    await press()
    await resolve()
    session.finish('Resolved')
    for (let at = 0; at < 1000 && host.workInProgress() > 0; at += 1) await new Promise(done => setTimeout(done, 10))
    assert.equal(said.at(-1)?.phase, 'merged')
    assert.equal((await outcome()).phase, 'merged')
    assert.equal(host.workingConversations(), 0)
  })

  test('main moved meanwhile: it is taken in when it fits', async t => {
    const { repo, session, press, resolve, outcome, main } = await handed(t)
    await press()
    await writeFile(join(repo, 'other.txt'), 'landed meanwhile\n')
    git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'Another chat landed')
    await resolve()
    session.finish('Resolved')
    assert.equal((await outcome()).phase, 'merged')
    assert.equal(await main(), 'from both\n')
    assert.equal(await readFile(join(repo, 'other.txt'), 'utf8'), 'landed meanwhile\n')
  })

  test('a merge that cannot be made says why, leaves main alone, needs the person, and is not tried again', { concurrency: 3 }, async t => {
    type Desk = Awaited<ReturnType<typeof handed>>
    const cases: Record<string, { readonly end: (desk: Desk) => Promise<void> | void; readonly reason: RegExp }> = {
      'a new conflict': { reason: /^Not merged into main: it has moved on, and 1 file conflicted with it\.$/, end: async ({ repo, resolve, session }) => {
        await resolve()
        await writeFile(join(repo, 'tracked.txt'), 'main again\n')
        git(repo, 'commit', '-qam', 'Another chat landed')
        session.finish('Resolved')
      } },
      'the conflict not resolved': { reason: /^Not merged into main: 1 file still had conflicts\.$/, end: ({ session }) => session.finish('I could not') },
      'work not committed': { reason: /^Not merged into main: 1 file was not committed\.$/, end: async ({ tree, resolve, session }) => {
        await resolve()
        await writeFile(join(tree.path, 'notes.md'), 'left over')
        session.finish('Resolved')
      } },
      'a check that refuses it': { reason: /^Not merged into main\. A Git hook in repo refused the merge, so repo is as it was\. It said: the check said no$/, end: async ({ repo, resolve, session }) => {
        await resolve()
        await writeFile(join(repo, '.git', 'hooks', 'pre-merge-commit'), '#!/bin/sh\necho "the check said no" >&2\nexit 1\n', { mode: 0o755 })
        await writeFile(join(repo, 'other.txt'), 'landed meanwhile\n')
        git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'Another chat landed')
        session.finish('Resolved')
      } },
      'another branch in the worktree': { reason: /^Not merged into main: this worktree is on elsewhere now, not harnessdesk\//, end: async ({ tree, resolve, session }) => {
        await resolve()
        git(tree.path, 'checkout', '-qb', 'elsewhere')
        session.finish('Resolved')
      } },
      'a turn that was stopped, and not by the person': { reason: /^Not merged into main: the turn was stopped\.$/, end: async ({ resolve, session }) => { await resolve(); await session.interrupt() } },
      'a turn that failed': { reason: /^Not merged into main: the turn ended with an error\.$/, end: async ({ resolve, session }) => { await resolve(); session.fail('The agent went away.') } },
    }
    await Promise.all(Object.entries(cases).map(([name, { end, reason }]) => t.test(name, async t => {
      const desk = await handed(t)
      const { host, repo, pointer, press, outcome, said, kept } = desk
      await press()
      await end(desk)
      const at = git(repo, 'rev-parse', 'main')
      const stopped = await outcome()
      assert.equal(stopped.phase, 'stopped')
      assert.match(stopped.reason!, reason)
      assert.equal(git(repo, 'rev-parse', 'main'), at)
      assert.equal(git(repo, 'status', '--porcelain'), '', 'the main checkout is as it was')
      assert.deepEqual(kept(), stopped)
      // The bell counts it, and says what it is.
      const waiting = (await host.call('lead/inbox/read', {})).items.filter(item => item.needsYou)
      assert.equal(waiting.length, 1)
      if (!/error/.test(stopped.reason!)) assert.equal(waiting[0]!.detail, 'The merge you asked for stopped')
      await aWhile()
      assert.equal(said.at(-1), stopped)
      // Read and answered, it asks nothing more.
      await host.call('worktree/mergeAnswered', { path: desk.tree.path, ...pointer })
      assert.equal(kept(), undefined)
      assert.equal(said.at(-1), null)
    })))
  })

  test('a merge the person makes themselves answers one that stopped', async t => {
    const { host, tree, session, press, resolve, outcome, kept } = await handed(t)
    await press()
    session.finish('I could not')
    assert.equal((await outcome()).phase, 'stopped')
    await resolve()
    const { branch, tip, mergeHead } = await host.call('worktree/mergeState', { path: tree.path })
    assert.equal((await host.call('worktree/mergeBack', { path: tree.path, base: 'main', seen: { branch: branch!, tip: tip!, mergeHead } })).kind, 'merged')
    assert.equal(kept(), undefined)
  })

  test('after a restart it is not made: it says so and waits for the person', async t => {
    const { host, home, repo, runtime, press, resolve, kept, pointer, session } = await handed(t)
    await press()
    await resolve()
    const at = git(repo, 'rev-parse', 'main')
    await host.dispose()
    session.finish('Resolved, too late')

    const next = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'), libraryHome: join(home, 'library'),
      logger: new Logger('test', { level: 'error', console: false }) })
    next.register(runtime)
    t.after(async () => next.dispose())
    await next.start()
    const stopped = kept(next)
    assert.equal(stopped?.phase, 'stopped')
    assert.equal(stopped?.reason, 'Not merged into main: HarnessDesk closed before it was made.')
    assert.deepEqual((await next.call('lead/inbox/read', {})).items.filter(item => item.needsYou).map(item => [item.target, item.detail]),
      [[`${pointer.runtime}:${pointer.sessionId}`, 'The merge you asked for stopped']])
    await aWhile()
    assert.equal(git(repo, 'rev-parse', 'main'), at)
  })

  test('after a restart and Continue it can be asked for again, and is made when that turn ends', async t => {
    const { host, home, tree, runtime, press, resolve, kept, pointer, main } = await handed(t)
    await press()
    await host.dispose()
    const next = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'), libraryHome: join(home, 'library'),
      logger: new Logger('test', { level: 'error', console: false }) })
    next.register(runtime)
    t.after(async () => next.dispose())
    await next.start()
    assert.deepEqual([kept(next)?.phase, kept(next)?.restarted], ['stopped', true])
    await next.call('session/resume', pointer)
    const session = runtime.sessions.get(String(pointer.sessionId))!
    // The agent went with the desk, and its turn with it.
    session.finish('Cut off')
    const go = () => next.call('turn/send', { ...pointer, input: [{ type: 'text', text: 'Continue' }] })
    const closed = 'Not merged into main: HarnessDesk closed before it was made.'
    // An agent that does not take it leaves the merge as the restart did, to be gone on from again.
    session.sendFailure = new Error('The agent went away.')
    await assert.rejects(go())
    await until(() => kept(next)?.phase === 'stopped', 'it waits for the person again')
    assert.deepEqual([kept(next)?.reason, kept(next)?.restarted], [closed, true])
    // And one that takes its time: it is said from the press on, before there is a turn.
    session.sendDelayMs = 1_200
    const gone = go()
    await until(() => kept(next)?.phase === 'off', 'gone on from')
    await aWhile()
    assert.equal(session.busy, false, 'the turn has not begun')
    assert.deepEqual([kept(next)?.phase, kept(next)?.reason, workOf(kept(next))], ['off', closed, 'on'])
    // Asked for in that moment, it waits for the turn, and is not made of what the restart cut off.
    await next.call('worktree/mergeAskAgain', { path: tree.path, ...pointer })
    await gone
    assert.equal(kept(next)?.phase, 'waiting')
    await resolve()
    session.finish('Resolved')
    for (let at = 0; at < 1500 && !settled(kept(next)); at += 1) await new Promise(done => setTimeout(done, 10))
    assert.equal(kept(next)?.phase, 'merged')
    assert.equal(await main(), 'from both\n')
  })

  test('a restart is still said, once, when a turn begins by itself before the person has seen it', async t => {
    const { host, home, runtime, press, kept, pointer } = await handed(t)
    await press()
    await host.dispose()
    const next = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'), libraryHome: join(home, 'library'),
      logger: new Logger('test', { level: 'error', console: false }) })
    next.register(runtime)
    t.after(async () => next.dispose())
    await next.start()
    await next.call('session/resume', pointer)
    const session = runtime.sessions.get(String(pointer.sessionId))!
    session.finish('Cut off')
    await session.send([{ type: 'text', text: 'The server says something' }])
    await until(() => workOf(kept(next)) === 'on', 'it can be asked for while that goes on')
    session.finish('Heard')
    await until(() => kept(next)?.phase === 'stopped', 'it needs the person again')
    await session.send([{ type: 'text', text: 'And again' }])
    await aWhile()
    assert.deepEqual([kept(next)?.phase, workOf(kept(next))], ['stopped', undefined])
    session.finish('Heard')
    await next.dispose()
  })

  test('a merge made while no window was open is still told after a restart', async t => {
    const { host, home, runtime, press, resolve, outcome, kept, session } = await handed(t)
    await press()
    await resolve()
    session.finish('Resolved')
    const done = await outcome()
    await host.dispose()
    const next = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'), libraryHome: join(home, 'library'),
      logger: new Logger('test', { level: 'error', console: false }) })
    next.register(runtime)
    t.after(async () => next.dispose())
    await next.start()
    assert.deepEqual(kept(next), done)
  })

  test('it is only asked for by the conversation that works in that worktree', async t => {
    const { host, repo, tree, pointer } = await handed(t)
    const other = await host.call('session/create', { runtime: pointer.runtime, options: { cwd: repo } })
    await assert.rejects(host.call('turn/queue', { runtime: pointer.runtime, sessionId: other.id, input: [{ type: 'text', text: 'Resolve it' }], merge: { path: tree.path, base: 'main', branch: tree.branch! } }),
      /does not work in that worktree/)
  })
})
