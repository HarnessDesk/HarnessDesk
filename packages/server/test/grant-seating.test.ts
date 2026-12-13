import assert from 'node:assert/strict'
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { NO_LIMITS, SeatRefusedError, UNREADABLE_GRANT, runtimeId, sessionId, type CapabilityGrant, type CeilingLevel, type FlowSeat, type Session } from '@harnessdesk/protocol'

import { Agents } from '../src/agents.js'
import { MachineSeatingFile } from '../src/agent-seating-file.js'
import { UNSETTLED, unsettledSince, type SeatHold } from '../src/ceilings/hold.js'
import { seatAgent } from '../src/methods/agents.js'
import type { HostContext } from '../src/methods/context.js'
import type { SeatedAs } from '../src/registry.js'
import { tempDir } from './scratch.js'

/*
 * A Seat carried limits beyond its level (`AgentSeatContext.limits`): what it keeps of them, how they are held before it is kept, and
 * what a Seat that is not held to them says. `seatAgent` itself, with the hold, the Seat record and the brief as ports a test drives;
 * the same path on a desk is `grant-seating-host.test.ts`.
 */

const LIMITS: CapabilityGrant = { ...NO_LIMITS, level: 'read', write: ['/w'] }
const heldAtLevel = (level: CeilingLevel): SeatHold => ({ ceiling: { level, hold: 'held' }, how: 'Read-only sandbox', why: null })
const askedAtLevel = (level: CeilingLevel): SeatHold => ({ ceiling: { level, hold: 'asked' }, how: null, why: 'Sandbox reads back as Full access, not Read only' })
const NOT_FOLDERS = 'It may also change /x.'

interface Rig {
  readonly hold: (level: CeilingLevel) => SeatHold
  readonly limits?: CapabilityGrant
  readonly strict?: boolean
  /** What this machine does with a runtime that only asks a ceiling of its agent. */
  readonly policy?: 'seat' | 'refuse'
  readonly holdLimits?: (grant: CapabilityGrant) => string | null | Error
  /** What the Seat's limits read back as when they are asked about again just before it is kept. */
  readonly unsettled?: string | null
  readonly realPath?: (path: string) => Promise<string>
}

const rig = async (options: Rig) => {
  const root = tempDir('hd-grant-seating-')
  const user = join(root, 'user')
  await mkdir(join(user, 'reviewer'), { recursive: true })
  await writeFile(join(user, 'reviewer', 'AGENT.md'), '---\nname: Reviewer\nceiling: read\nprefer: [holds]\n---\nRead the diff.\n', 'utf8')
  const roster = new Agents({ user, builtin: join(root, 'builtin') })
  const steps: string[] = []
  const runtime = (id: string) => ({
    info: { id: runtimeId(id), capabilities: { account: true }, presentation: { name: id }, ceilings: { read: { settings: [], how: 'Read-only sandbox' } } },
    health: () => ({ state: 'ready' }),
    getAccount: async () => ({ accounts: [{ kind: 'apiKey', label: 'key' }], signInMethods: [] }),
    listModels: async () => [],
  })
  const runtimes = new Map([['holds', runtime('holds')]])
  let opened = 0
  const carried: CapabilityGrant[] = []
  const recorded: Record<string, unknown>[] = []
  const exposed: SeatedAs[] = []
  const wheres: Record<string, unknown>[] = []
  const ctx = {
    state: { state: { preferences: options.policy ? { unheldCeilings: { watched: options.policy } } : {} } },
    evidence: {
      seats: {
        opened: async (input: { session: { runtime: string; sessionId: string } }) => {
          steps.push(`record ${input.session.sessionId}`)
          recorded.push(input as unknown as Record<string, unknown>)
          return { id: `seat-${input.session.sessionId}` }
        },
      },
    },
    agents: { list: (project?: string) => roster.list(project), read: (id: string, project?: string) => roster.read(id, project) },
    seating: new MachineSeatingFile(join(root, 'seating.json')),
    runtimes: { get: (id: string) => runtimes.get(id), infoOf: (one: { info: unknown }) => one.info, metered: () => [...runtimes.values()] },
    workspaces: { realPath: options.realPath ?? (async (path: string) => path) },
    options: { seatReadDeadlineMs: 1_000 },
    logger: { warn: () => {} },
    usage: () => ({ reports: async () => [], cached: () => null }),
    seats: {
      open: async (seat: FlowSeat, where: Record<string, unknown>) => {
        opened += 1
        steps.push(`open ${seat.runtime} s${opened}`)
        wheres.push(where)
        return { runtime: seat.runtime, sessionId: `s${opened}`, running: { model: 'm', effort: null, thinking: false, thinkingFixed: null }, label: seat.runtime }
      },
      hold: async (_runtime: string, id: string, level: CeilingLevel) => { steps.push(`hold ${id} ${level}`); return options.hold(level) },
      holdLimits: async (_runtime: string, id: string, grant: CapabilityGrant) => {
        steps.push(`limits ${id}`)
        carried.push(grant)
        const answer = options.holdLimits?.(grant) ?? null
        if (answer instanceof Error) throw answer
        return answer
      },
      limitsUnsettled: (_runtime: string, id: string) => { steps.push(`settled? ${id}`); return options.unsettled ?? null },
      order: async (_runtime: string, id: string) => { steps.push(`brief ${id}`) },
      retire: async (_runtime: string, id: string) => { steps.push(`retire ${id}`) },
      discard: async (_runtime: string, id: string) => { steps.push(`discard ${id}`); return null },
      recordAgent: (runtime: string, id: string, seated: SeatedAs): Session => {
        steps.push(`expose ${id}`)
        exposed.push(seated)
        return { id: sessionId(id), runtime: runtimeId(runtime), cwd: '/tmp/x', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, settings: { cwd: '/tmp/x' }, turns: [], itemsLoaded: true } as unknown as Session
      },
    },
  } as unknown as HostContext
  const seat = () => seatAgent(ctx, { id: 'reviewer', cwd: '/tmp/x' }, {
    board: 'goal-1', role: null, grant: { kind: 'ceiling', level: 'read' }, ...(options.strict ? { requireHeld: true as const } : {}), ...(options.limits ? { limits: options.limits } : {}),
  })
  return { steps, seat, carried, recorded, exposed, wheres }
}

const refusedFor = (detail: string, required?: true) => (error: unknown): boolean => {
  assert.ok(error instanceof SeatRefusedError)
  assert.deepEqual(error.wireData.candidates.map((one) => one.reason), [{ kind: 'unheld', level: 'read', detail, ...(required ? { required } : {}) }])
  return true
}

// ----------------------------------------------------------------------------------------------- what a Seat keeps of its limits

test('a Seat carried limits keeps them: on the record it is kept under and on the conversation it is exposed as, and its agent is told as it opens', async () => {
  const carried = await rig({ hold: heldAtLevel, limits: LIMITS, strict: true })
  await carried.seat()
  assert.deepEqual(carried.recorded.map((one) => one['grant']), [LIMITS], 'the Seat record says what it was opened under')
  assert.deepEqual(carried.exposed.map((one) => one.grant), [LIMITS], 'and so does the conversation, from the first moment it is exposed')
  assert.equal(carried.wheres[0]!['narrowed'], true, 'its agent is told limits narrow it when it opens, before anything records them')
  assert.deepEqual(carried.carried, [LIMITS], 'what was held is what it keeps')

  const plain = await rig({ hold: heldAtLevel, strict: true })
  await plain.seat()
  assert.equal('grant' in plain.recorded[0]!, false, 'a Seat carried none keeps none')
  assert.equal('grant' in plain.exposed[0]!, false)
  assert.equal('narrowed' in plain.wheres[0]!, false, 'and its open says nothing of narrowing')
})

test('limits that narrow nothing leave the open as it was told, and are kept as they were carried', async () => {
  const wide: CapabilityGrant = { ...NO_LIMITS, delegate: ['other'] }
  const seat = await rig({ hold: heldAtLevel, limits: wide, strict: true })
  await seat.seat()
  assert.deepEqual(seat.recorded.map((one) => one['grant']), [wide], 'its delegate is a limit, and is kept')
  assert.equal(seat.wheres[0]!['narrowed'], true, 'a delegate narrows it like any limit does')
  const none = await rig({ hold: heldAtLevel, limits: NO_LIMITS, strict: true })
  await none.seat()
  assert.equal('narrowed' in none.wheres[0]!, false, 'a grant that limits nothing narrows nothing')
})

test('a Seat is held to the folders its limits lead to on the disk, not to how they were spelled', async () => {
  const real = await realpath(tempDir('hd-grant-seating-real-'))
  const link = join(await realpath(tempDir('hd-grant-seating-link-')), 'way-in')
  await symlink(real, link)
  const seat = await rig({ hold: heldAtLevel, limits: { ...LIMITS, write: [link] }, strict: true, realPath: (path) => realpath(path) })
  await seat.seat()
  const expected: CapabilityGrant = { ...LIMITS, write: [real] }
  assert.deepEqual(seat.carried, [expected], 'the runtime is asked to hold the folder the link leads to')
  assert.deepEqual(seat.recorded.map((one) => one['grant']), [expected], 'the record names the folder, not the link')
  assert.deepEqual(seat.exposed.map((one) => one.grant), [expected])
})

test('limits whose folder the disk answers with something that is not a full path cannot be read afterwards either: the narrowest there are', async () => {
  const seat = await rig({ hold: heldAtLevel, limits: LIMITS, strict: true, realPath: async () => 'not/a/full/path' })
  await seat.seat()
  assert.deepEqual(seat.carried, [UNREADABLE_GRANT])
  assert.deepEqual(seat.recorded.map((one) => one['grant']), [UNREADABLE_GRANT])
  assert.deepEqual(seat.exposed.map((one) => one.grant), [UNREADABLE_GRANT])
})

test('limits that cannot be read as a grant are the narrowest there are, never none', async () => {
  const damaged = { ...LIMITS, write: ['not/a/full/path'] } as CapabilityGrant
  const seat = await rig({ hold: heldAtLevel, limits: damaged, strict: true })
  await seat.seat()
  assert.deepEqual(seat.carried, [UNREADABLE_GRANT])
  assert.deepEqual(seat.recorded.map((one) => one['grant']), [UNREADABLE_GRANT])
  assert.deepEqual(seat.exposed.map((one) => one.grant), [UNREADABLE_GRANT])
})

test('limits that name an approver other than the person cannot be read either: a Seat is not opened with a Lead to answer for it', async () => {
  const lead = { ...LIMITS, approvers: ['lead'] } as unknown as CapabilityGrant
  const seat = await rig({ hold: heldAtLevel, limits: lead, strict: true })
  await seat.seat()
  for (const kept of [seat.carried, seat.recorded.map((one) => one['grant']), seat.exposed.map((one) => one.grant)]) {
    assert.deepEqual(kept, [UNREADABLE_GRANT], 'what is kept, and what the runtime is asked to hold, is the narrowest there is')
    assert.deepEqual((kept[0] as CapabilityGrant).approvers, ['person'], 'and the person is the only one it names')
  }
})

// ------------------------------------------------------------------------------------------ a Seat that is not held to its limits

test('a watched Seat whose limits are only asked, on a machine that refuses what it cannot hold, is closed and passed over with the reason', async () => {
  const { steps, seat, recorded } = await rig({ hold: heldAtLevel, limits: LIMITS, policy: 'refuse', holdLimits: () => NOT_FOLDERS })
  await assert.rejects(seat(), refusedFor(NOT_FOLDERS))
  assert.deepEqual(steps, ['open holds s1', 'hold s1 read', 'limits s1', 'discard s1'], 'closed before anything is recorded, ordered or exposed')
  assert.deepEqual(recorded, [])
})

test('a watched Seat whose limits cannot be held at all is closed too, on a machine that refuses, and what went wrong is said', async () => {
  const { steps, seat } = await rig({ hold: heldAtLevel, limits: LIMITS, policy: 'refuse', holdLimits: () => new Error('the agent went away') })
  await assert.rejects(seat(), refusedFor('Its limits could not be held: the agent went away'))
  assert.deepEqual(steps, ['open holds s1', 'hold s1 read', 'limits s1', 'discard s1'])
})

test('a watched Seat whose limits are only asked, on a machine that seats it anyway, is kept and says its limits are only asked of its agent', async () => {
  const { steps, seat, exposed, recorded } = await rig({ hold: heldAtLevel, limits: LIMITS, policy: 'seat', holdLimits: () => NOT_FOLDERS })
  await seat()
  assert.deepEqual(steps, ['open holds s1', 'hold s1 read', 'limits s1', 'record s1', 'brief s1', 'expose s1'])
  assert.deepEqual(recorded.map((one) => one['grant']), [LIMITS], 'it keeps what it was carried, held or not')
  assert.equal(exposed[0]!.ceilingNote, 'Read-only sandbox. Its limits are only asked of this agent: It may also change /x.',
    'how its level is held is still said, and what is only asked of its agent is said after it')
})

test('a watched Seat whose level is not held is not asked to hold its limits, and its note says they are only asked as well', async () => {
  const { steps, seat, exposed } = await rig({ hold: askedAtLevel, limits: LIMITS, policy: 'seat', holdLimits: () => NOT_FOLDERS })
  await seat()
  assert.deepEqual(steps, ['open holds s1', 'hold s1 read', 'record s1', 'brief s1', 'expose s1'], 'nothing more is set on a conversation whose level is not held')
  assert.equal(exposed[0]!.ceilingNote, 'Sandbox reads back as Full access, not Read only. Its limits are only asked of this agent.',
    'why its level is not held is still said, and so are its limits')
})

test('a Seat whose handle holds another level than the one asked is not asked to hold its limits either: passed over for its level, or kept saying they are only asked', async () => {
  const heldAtOther = (): SeatHold => ({ ceiling: { level: 'edit', hold: 'held' }, how: 'Workspace sandbox', why: null })
  const strict = await rig({ hold: heldAtOther, limits: LIMITS, strict: true })
  await assert.rejects(strict.seat(), (error: unknown) => {
    assert.ok(error instanceof SeatRefusedError)
    assert.deepEqual(error.wireData.candidates.map((one) => one.reason), [{ kind: 'unheld', level: 'read', detail: 'it reads back holding edit, not read', required: true }])
    return true
  })
  assert.deepEqual(strict.steps, ['open holds s1', 'hold s1 read', 'discard s1'], 'its limits were not set on a handle that is refused for its level')
  const watched = await rig({ hold: heldAtOther, limits: LIMITS, policy: 'seat', holdLimits: () => NOT_FOLDERS })
  await watched.seat()
  assert.deepEqual(watched.steps, ['open holds s1', 'hold s1 read', 'record s1', 'brief s1', 'expose s1'], 'nor on one that is kept as it reads back')
  assert.equal(watched.exposed[0]!.ceilingNote, 'Workspace sandbox. Its limits are only asked of this agent.')
})

test('a watched Seat whose limits are held everywhere says nothing more than how its level is held', async () => {
  const { steps, seat, exposed } = await rig({ hold: heldAtLevel, limits: LIMITS, policy: 'seat' })
  await seat()
  assert.deepEqual(steps, ['open holds s1', 'hold s1 read', 'limits s1', 'record s1', 'brief s1', 'expose s1'], 'a Seat a person is watching is not asked again before it is kept')
  assert.equal(exposed[0]!.ceilingNote, 'Read-only sandbox')
})

// -------------------------------------------------------------------------------------------- K4: what was read back, asked again

test('a Seat whose agent answered late, and whose limits were then set again, is closed and not kept, and the reason is said', async () => {
  const slow = 'This agent was slow to answer an earlier request, so what it reads back cannot be relied on.'
  const strict = await rig({ hold: heldAtLevel, limits: LIMITS, strict: true, unsettled: slow })
  await assert.rejects(strict.seat(), refusedFor(slow, true))
  assert.deepEqual(strict.steps, ['open holds s1', 'hold s1 read', 'limits s1', 'settled? s1', 'discard s1'], 'asked once more just before it is kept, and closed')
  assert.deepEqual(strict.recorded, [], 'nothing was recorded for it')
  const settled = await rig({ hold: heldAtLevel, limits: LIMITS, strict: true })
  await settled.seat()
  assert.deepEqual(settled.steps, ['open holds s1', 'hold s1 read', 'limits s1', 'settled? s1', 'record s1', 'brief s1', 'expose s1'], 'a Seat whose read-back still stands is kept')
})

test('a Seat whose limits are only asked is refused for them before it is asked whether what it read back stands', async () => {
  const strict = await rig({ hold: heldAtLevel, limits: LIMITS, strict: true, holdLimits: () => NOT_FOLDERS, unsettled: 'never read' })
  await assert.rejects(strict.seat(), refusedFor(NOT_FOLDERS, true))
  assert.deepEqual(strict.steps, ['open holds s1', 'hold s1 read', 'limits s1', 'discard s1'])
})

test('a Seat whose limits were never asked to be held is not asked whether what was read back still stands, and one carried none is not either', async () => {
  const none = await rig({ hold: heldAtLevel, strict: true, unsettled: 'never read' })
  await none.seat()
  assert.deepEqual(none.steps, ['open holds s1', 'hold s1 read', 'record s1', 'brief s1', 'expose s1'])
  const unread = await rig({ hold: askedAtLevel, limits: LIMITS, policy: 'seat', unsettled: 'never read' })
  await unread.seat()
  assert.equal(unread.steps.includes('settled? s1'), false)
})

test('what a Seat read back of its handle stands only while nothing moved on it since', () => {
  const read = { calls: 0, epoch: 3 }
  assert.equal(unsettledSince(read, { calls: 0, epoch: 3 }), null)
  assert.equal(unsettledSince(read, { calls: 1, epoch: 3 }), UNSETTLED, 'a call it gave up on is outstanding')
  assert.equal(unsettledSince(read, { calls: 0, epoch: 4 }), UNSETTLED, 'a call ended since, and may have changed what it read')
  assert.equal(unsettledSince(read, { calls: 1, epoch: 4 }), UNSETTLED)
})
