import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { promisify } from 'node:util'

import { runtimeId, sessionId, type FlowExecution, type FlowPreview, type GoalView, type Intent, type WrapPreview } from '@harnessdesk/protocol'

import { Host, StateStore } from '../../src/index.js'
import { tempDir } from '../scratch.js'
import { makeRepo } from './evidence-desk.js'
import { FakeRuntime } from './fake-runtime.js'
import { silent } from './harness.js'

/** Teams of one writer that holds its card, in a lane of its own or in the project's folder: a real `Host`, repository and worktrees, and a fake agent. */

const run = promisify(execFile)
export const git = async (cwd: string, ...args: string[]): Promise<string> => (await run('git', ['-C', cwd, ...args], { timeout: 20_000 })).stdout.trim()
export const LIMIT = { timeout: 120_000 }

const FLOW = (isolate: boolean): string => [
  'version: 2', 'name: One writer', 'roles:',
  `  writer: { kind: agent, uses: implementer, grant: edit${isolate ? ', isolate: true' : ''} }`,
  '  person: { kind: person, outcomes: [good] }',
  'seed: { role: writer, title: Write something }', 'rules:',
  '  - { on: writer, then: { role: person, title: Is it good } }', '',
].join('\n')

/** The command a card or an answer gives, whole. A name in it may hold a backtick too. */
export const commandIn = (text: string): string => text.slice(text.indexOf('`git -C ') + 1, text.lastIndexOf('`'))

/** A desk over one repository, that can be closed and opened again. */
export const openDesk = async (t: TestContext) => {
  const repo = await makeRepo('hd-held-card-')
  await repo.git('config', 'user.name', 'Jane Doe')
  await repo.git('config', 'user.email', 'dev@example.com')
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-held-card-state-'))
  const builtinAgents = tempDir('hd-held-card-builtins-')
  await mkdir(join(stateDir, 'agents', 'implementer'), { recursive: true })
  await writeFile(join(stateDir, 'agents', 'implementer', 'AGENT.md'), [
    '---', 'name: implementer', 'ceiling: edit', 'produces: [diff]', 'prefer: [fake]', '---', 'Do the work.', '',
  ].join('\n'), 'utf8')
  const open = async () => {
    const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), builtinAgents, catalogRefreshMs: 0 })
    const runtime = new FakeRuntime()
    host.register(runtime)
    await host.start()
    await host.call('workspace/open', { path: repo.dir })
    return { host, runtime }
  }
  let now = await open()
  t.after(async () => {
    await now.host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  const host = (): Host => now.host
  const restart = async (): Promise<void> => {
    await now.host.dispose()
    now = await open()
  }
  const rename = async (from: string, to: string, root = repo.dir): Promise<void> => { await host().call('git/renameBranch', { root, from, to }) }

  /** A Team at work: its writer holds card #1. */
  const team = async (sentence = 'Write it', isolate = true) => {
    const lanes = async () => (await repo.git('worktree', 'list', '--porcelain')).split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice(9))
    const before = await lanes()
    const source = FLOW(isolate)
    const preview = await host().call('flow/preview', { root: repo.dir, source }) as FlowPreview
    assert.ok(preview.token, `the flow previews clean: ${JSON.stringify(preview.problems)}`)
    const goal = (await host().call('flow/start-goal', { root: repo.dir, source, token: preview.token!, sentence }) as FlowExecution).goal
    const board = async (): Promise<GoalView> => await host().call('goal/read', { goal }) as GoalView
    let card: Intent | undefined
    await settled(async () => (card = (await board()).board.intents[0])?.state === 'claimed', 'the card is claimed')
    const seat = { runtime: card!.claim!.runtime, sessionId: card!.claim!.sessionId }
    const lane = isolate ? (await lanes()).find((one) => !before.includes(one))! : repo.dir
    const run = () => host().flowsPlane.executionsFor(goal)[0]!
    const sent = (): number => run().operations.filter((one) => one.kind === 'turn' && one.state === 'finished').length
    /** The writer's turn ends, as its agent reports it. */
    const endTurn = (): void => { now.runtime.sessions.get(seat.sessionId)!.finish('Stopped.') }
    return {
      goal, seat, lane, board, run, sent, endTurn,
      branch: await git(lane, 'symbolic-ref', '--short', 'HEAD'),
      commit: (message: string) => host().teamPlane.commitWork(1, message, seat),
      finish: () => host().teamPlane.complete(1, {}, seat),
      /** The turn with its brief ends, and the card is sent to it: the turn it works in. */
      handed: async (): Promise<void> => {
        endTurn()
        await settled(async () => sent() === 1, 'the card is sent')
      },
      /** The person writes to its conversation, which a restart had closed. */
      tell: async (text: string): Promise<void> => {
        const at = { runtime: runtimeId(seat.runtime), sessionId: sessionId(seat.sessionId) }
        await host().call('session/resume', at)
        await host().call('turn/send', { ...at, input: [{ type: 'text', text }] })
      },
      wrap: async (): Promise<void> => {
        const cards = (await board()).board.intents.map((one) => ({ id: one.id, resolution: one.state === 'done' ? 'finished' as const : 'dropped' as const, reason: one.state === 'done' ? null : 'Not needed.' }))
        const choices = { summary: 'Done.', cards }
        const { stamp } = await host().call('goal/preview', { goal, choices }) as WrapPreview
        await host().call('goal/wrap', { goal, stamp, choices })
      },
    }
  }
  return { repo, stateDir, host, runtime: (): FakeRuntime => now.runtime, restart, rename, team }
}

export const settled = async (read: () => Promise<boolean>, what: string): Promise<void> => {
  const deadline = Date.now() + 15_000
  while (!await read()) {
    if (Date.now() > deadline) throw new Error(`never: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
