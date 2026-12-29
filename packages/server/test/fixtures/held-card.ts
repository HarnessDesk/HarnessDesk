import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { promisify } from 'node:util'

import type { FlowExecution, FlowPreview, GoalView, Intent } from '@harnessdesk/protocol'

import { Host, StateStore } from '../../src/index.js'
import { tempDir } from '../scratch.js'
import { makeRepo } from './evidence-desk.js'
import { FakeRuntime } from './fake-runtime.js'
import { silent } from './harness.js'

/** A Team of one writer that holds its card, in a lane of its own or in the project's folder: a real `Host`, repository and worktree, and a fake agent. */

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

export const heldCard = async (t: TestContext, isolate = true) => {
  const repo = await makeRepo('hd-branch-rename-')
  await repo.git('config', 'user.name', 'Jane Doe')
  await repo.git('config', 'user.email', 'dev@example.com')
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-branch-rename-state-'))
  const builtinAgents = tempDir('hd-branch-rename-builtins-')
  await mkdir(join(stateDir, 'agents', 'implementer'), { recursive: true })
  await writeFile(join(stateDir, 'agents', 'implementer', 'AGENT.md'), [
    '---', 'name: implementer', 'ceiling: edit', 'produces: [diff]', 'prefer: [fake]', '---', 'Do the work.', '',
  ].join('\n'), 'utf8')
  const hosts: Host[] = []
  const agents = new Map<Host, FakeRuntime>()
  const open = async (): Promise<Host> => {
    const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), builtinAgents, catalogRefreshMs: 0 })
    hosts.push(host)
    const runtime = new FakeRuntime()
    agents.set(host, runtime)
    host.register(runtime)
    await host.start()
    await host.call('workspace/open', { path: repo.dir })
    return host
  }
  t.after(async () => {
    for (const host of hosts) await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  const host = await open()
  const source = FLOW(isolate)
  const preview = await host.call('flow/preview', { root: repo.dir, source }) as FlowPreview
  assert.ok(preview.token, `the flow previews clean: ${JSON.stringify(preview.problems)}`)
  const started = await host.call('flow/start-goal', { root: repo.dir, source, token: preview.token!, sentence: 'Write it' }) as FlowExecution
  const goal = started.goal
  const board = async (at = host): Promise<GoalView> => await at.call('goal/read', { goal }) as GoalView
  const deadline = Date.now() + 15_000
  let card: Intent | undefined
  while (card?.state !== 'claimed') {
    if (Date.now() > deadline) throw new Error('the card was never claimed')
    await new Promise((resolve) => setTimeout(resolve, 20))
    card = (await board()).board.intents[0]
  }
  const seat = { runtime: card.claim!.runtime, sessionId: card.claim!.sessionId }
  const lane = isolate
    ? (await git(repo.dir, 'worktree', 'list', '--porcelain')).split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice(9))[1]!
    : repo.dir
  const branch = await git(lane, 'symbolic-ref', '--short', 'HEAD')
  const close = async (one: Host): Promise<void> => { hosts.splice(hosts.indexOf(one), 1); await one.dispose() }
  /** The writer's turn ends, as its agent reports it. */
  const endTurn = (): void => { agents.get(host)!.sessions.get(seat.sessionId)!.finish('Stopped.') }
  /** The turn with its brief ends, and the card is sent to it: the turn it works in. */
  const handed = async (): Promise<void> => {
    endTurn()
    await settled(async () => host.flowsPlane.executionsFor(goal)[0]!.operations.some((one) => one.kind === 'turn' && one.state === 'finished'), 'the card is sent')
  }
  return { repo, stateDir, host, open, close, goal, card, seat, lane, branch, board, handed, endTurn }
}

export const settled = async (read: () => Promise<boolean>, what: string): Promise<void> => {
  const deadline = Date.now() + 15_000
  while (!await read()) {
    if (Date.now() > deadline) throw new Error(`never: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
