import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { CodexRuntime } from '@harnessdesk/adapter-codex'
import type { AgentItem, HostParams, PhoneWorkThread, RuntimeId, Session, Turn } from '@harnessdesk/protocol'

import { Host } from '../../src/host.js'
import { Logger } from '../../src/log.js'
import { StateStore } from '../../src/state.js'
import { TranscriptDatabase } from '../../src/transcript-database.js'
import { tempDir } from '../scratch.js'
import { until } from './harness.js'

/* A desk with one agent that keeps a record of its own, and a chat in it, driven the way a window and a phone do. */

const CODEX = fileURLToPath(new URL('../../../../adapter-codex/dist/test/fixtures/fake-codex.mjs', import.meta.url))
const ACP = fileURLToPath(new URL('./recording-acp.mjs', import.meta.url))

export const codex = (root: string, cwd: string) => new CodexRuntime({ binaryPath: CODEX, codexHome: join(root, 'codex'), clientName: 'harnessdesk-test',
  env: { FAKE_CODEX_RECORD: join(root, 'codex'), FAKE_CODEX_WORKSPACE: cwd, FAKE_CODEX_QUIET_TOOLS: '1', FAKE_CODEX_VERSION: '0.155.0' } })
/** `plain`: it does not vouch for its record. `poorer`: it records less than it says, as the real ones do. */
export const acp = (plain: boolean, poorer = false) => (root: string) => new AcpRuntime({ id: 'recording', name: 'Recording', command: process.execPath, args: [ACP],
  env: { RECORDING_ACP_STORE: join(root, 'acp'), ...(plain ? { RECORDING_ACP_PLAIN: '1' } : {}), ...(poorer ? { RECORDING_ACP_POORER: '1' } : {}) } })
/** Keeps what the desk logs as a warning. */
class Heard extends Logger {
  readonly warnings: string[] = []
  constructor() { super('test', { level: 'error', console: false }) }
  override warn(message: string): void { this.warnings.push(message) }
  override child(): Logger { return this }
}
export type Agent = (root: string, cwd: string) => CodexRuntime | AcpRuntime

/** What both sides said, in order, as the desk holds it. */
export const said = (turns: readonly Turn[]): string[] => turns.flatMap(turn => turn.items).flatMap((item: AgentItem) =>
  item.type === 'assistantMessage' ? [item.text] : item.type !== 'userMessage' ? [] :
    [`you: ${item.content.flatMap(part => part.type === 'text' ? [part.text.replace(/<context [\s\S]*?<\/context>\s*/g, '')] : []).filter(Boolean).join(' ')}`])
/** What the agent says on its way, which a phone folds into the turn's work. */
const ON_THE_WAY = ['I need to look outside the project.', 'I began.']
export const answers = (words: readonly string[]) => words.filter(line => !ON_THE_WAY.includes(line))
/** What a phone or a page is given of it. */
export const shown = (thread: PhoneWorkThread): string[] => thread.turns.flatMap(row => row.type === 'you' ? [`you: ${row.text}`] : row.type === 'agent' ? [row.markdown] : [])

export async function desk(t: TestContext, agent: Agent, root = tempDir('hd-history-back-')) {
  const cwd = join(root, 'project')
  await mkdir(cwd, { recursive: true })
  const logger = new Heard()
  const host = new Host({ logger, state: new StateStore(join(root, 'state.json')), builtinAgents: join(root, 'agents'),
    libraryHome: join(root, 'library'), catalogRefreshMs: 0, idleStopMs: 0 })
  const runtime = agent(root, cwd)
  host.register(runtime)
  await host.start()
  await runtime.start()
  let ending: Promise<void> | undefined
  const end = () => ending ??= host.dispose().finally(() => runtime.dispose())
  t.after(() => end().catch(() => {}))
  return { root, cwd, host, runtime, end, pending: () => logger.warnings.filter(line => line === 'Conversation history pending').length }
}
export type Desk = Awaited<ReturnType<typeof desk>>

export const chatOn = (at: Desk, sessionId: Session['id']) => {
  const { host } = at, address = { runtime: at.runtime.info.id as RuntimeId, sessionId }, id = `${address.runtime}:${sessionId}`
  const record = () => host.registry.get(address.runtime, sessionId)
  const thread = () => host.call('workspace/thread/read', { id }) as Promise<PhoneWorkThread>
  /** The turns begun so far are over. */
  const over = () => until(() => { const held = record(); return !!held && held.running.size === 0 && held.queue.messages.length === 0 }, 15_000, 'the turn to end')
  const saved = () => { const db = new TranscriptDatabase(join(at.root, 'sessions.sqlite')); try { return db.read(address.runtime, sessionId) } finally { db.close() } }
  const heard = async (words: string) => {
    const deadline = Date.now() + 15_000
    while (!shown(await thread()).includes(`Heard: ${words}`)) {
      if (Date.now() > deadline) throw new Error(`${words} was not shown: ${JSON.stringify(shown(await thread()))}`)
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    await over()
  }
  return { address, id, record, thread, saved, heard, over,
    write: (text: string, more: Partial<HostParams<'turn/queue'>> = {}) => host.call('turn/queue', { ...address, input: [{ type: 'text', text }], ...more }),
    steer: (text: string) => host.call('turn/steer', { ...address, input: [{ type: 'text', text }] }),
    sendNow: (queued: string) => host.call('turn/queue/now', { ...address, id: queued }),
    answer: async (intent: 'approve' | 'deny') => {
      await until(() => (record()?.approvals.size ?? 0) > 0, 15_000, 'a question')
      const asked = [...record()!.approvals.values()][0]!
      const option = 'options' in asked ? asked.options.find(one => one.intent === intent) : undefined
      await host.call('approval/respond', { ...address, approvalId: asked.id, decision: { type: 'option', optionId: option!.id } })
    },
    letGo: async () => { await host.call('session/close', address); assert.equal(record()!.session.itemsLoaded, false, 'the desk let go of it') },
    read: () => host.call('session/read', address) as Promise<Session>,
    found: async (query: string) => (await host.call('phone/sessions/search', { v: 1, query })).hits.map(hit => hit.id),
  }
}
export type Chat = ReturnType<typeof chatOn>
export const begin = async (at: Desk): Promise<Chat> => chatOn(at, (await at.host.call('session/create', { runtime: at.runtime.info.id, options: { cwd: at.cwd } }) as Session).id)

/** The database takes nothing, or its answer cannot be read, until it is given back. */
export const locked = (t: TestContext, ...what: ('write' | 'observe' | 'read')[]) => {
  const mocks = what.map(name => t.mock.method(TranscriptDatabase.prototype, name, () => { throw new Error('The database is locked') }))
  return () => { for (const mock of mocks) mock.mock.restore() }
}
