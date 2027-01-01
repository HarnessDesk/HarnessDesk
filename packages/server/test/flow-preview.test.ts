import { independentProviderReason } from '../src/flow-provider.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { agentPairKey, parseClientMessage, ValidationError, contributionId, GLOBAL_SCOPE, NO_PERMISSIONS, pluginInstanceId, type JobContribution, type PluginInstance } from '@harnessdesk/protocol'
import type { AgentEntry, AttachmentDeclaration, CeilingLevel, FlowSeat, SeatPlan, SeatReason } from '@harnessdesk/protocol'

import { checkFlowJobSchema } from '../src/flow-step-inputs.js'
import { FlowCatalog } from '../src/flow-catalog.js'
import { PluginFlows } from '../src/plugin-flows.js'
import { CHANGED_CHECKOUT, CHANGED_PREVIEW, FlowPreviews, FlowStepValidation, LEGACY_START, agentOnSteps, independenceQuestion, stepNamesOf, stepsPhrase, type FlowPreviewPort } from '../src/flow-preview.js'
import { rig as consentRig } from './fixtures/intake-consent.js'
import { AttachmentsPlane } from '../src/attachments/plane.js'
import { bundleDigest } from '../src/attachments/catalog.js'
import { tempDir } from './scratch.js'
import { revisionOf } from '../src/evidence/revision.js'
import { makeRepo } from './fixtures/evidence-desk.js'
import { builtinFlowRoot } from '../src/host.js'

/*
 * A dry run spends nothing and opens nothing; its token authorizes exactly
 * the run it described, and nothing that has moved since.
 */

const AGENT = (id: string, digest = `${id}-digest`): AgentEntry => ({
  id, origin: 'project', path: `.harnessdesk/agents/${id}/AGENT.md`, digest, shadows: [], problems: [],
  definition: { id, name: id, ceiling: 'edit', ceilingFrom: 'ceiling', answers: ['done'], produces: [], skills: [], mcp: [], prefer: [{ runtime: 'alpha' }], brief: `${id} brief` },
})

const FLOW = `
version: 2
name: One writer, one check
roles:
  author: { kind: agent, uses: writer }
  gate: { kind: check, run: "pnpm verify", exits: { "0": pass }, otherwise: fail }
seed: { role: author, title: Write it }
rules:
  - { id: check, on: author, when: { every: [done] }, then: { role: gate, title: Verify } }
`

interface Rig {
  readonly port: FlowPreviewPort
  readonly counts: { confine: number; agents: number; previewAgent: number }
  agentsRoster: readonly AgentEntry[]
  winner: FlowSeat
}

const rig = (): Rig => {
  const counts = { confine: 0, agents: 0, previewAgent: 0 }
  const state: Rig = {
    counts,
    agentsRoster: [AGENT('writer')],
    winner: { runtime: 'alpha' },
    port: {
      confine: async () => { counts.confine += 1 },
      agents: async () => { counts.agents += 1; return state.agentsRoster },
      previewAgent: async ({ id: agent }, _seats, _grant) => {
        counts.previewAgent += 1
        const plan: SeatPlan = {
          id: agent, from: 'prefer', winner: 0, blocked: null, ceiling: { level: 'edit' as CeilingLevel, hold: 'asked' },
          candidates: [{ seat: state.winner, label: 'Alpha', runtimeName: 'Alpha', state: 'taken', reason: null, fix: null }],
        }
        return plan
      },
      now: () => 1,
    },
  }
  return state
}

test('the shipped comparison previews a same-vendor judge without independence problems', async () => {
  const state = rig()
  state.agentsRoster = [AGENT('implementer'), { ...AGENT('judge'), definition: { ...AGENT('judge').definition!, answers: ['picked'], produces: ['review'] } }]
  state.port.providerOf = async () => 'same-vendor'
  const source = await readFile(join(builtinFlowRoot(), 'comparison.yml'), 'utf8')
  const preview = await new FlowPreviews(state.port).preview('/repo', source, { task: 'Fix the cart' })
  assert.deepEqual(preview.problems, [])
  assert.ok(preview.token)
  assert.equal(preview.seats.find(one => one.role === 'judge')?.plan.winner, 0)
})

test('a comparison with no judge previews its terminal person choice without problems', async () => {
  const state = rig()
  state.agentsRoster = [AGENT('implementer')]
  const source = `version: 2
name: Side by side
roles:
  competitor: { kind: agent, uses: [implementer], count: 2, isolate: true, grant: edit }
  referee: { kind: person, review: true, outcomes: [merged] }
complete: { referee: [merged] }
seed: { role: competitor, title: Fix the cart }
rules:
  - { id: to-person, on: competitor, then: { role: referee, title: Choose and merge an attempt } }
`
  const preview = await new FlowPreviews(state.port).preview('/repo', source)
  assert.deepEqual(preview.problems, [])
  assert.ok(preview.token)
  assert.equal(preview.seats.length, 2)
})

const attachmentRig = (suppress = true) => {
  const state = rig()
  const agent = AGENT('writer')
  state.agentsRoster = [{ ...agent, definition: { ...agent.definition!, skills: ['approved', 'pending'] } }]
  const resolved = ['approved', 'pending'].map(name => {
    const files = [{ path: 'SKILL.md', bytes: Buffer.from(`Load ${name}.`) }]
    return { identity: { kind: 'skill' as const, name, digest: bundleDigest(files), source: 'agent' as const, pathLabel: name }, files, server: null }
  })
  const declarations: AttachmentDeclaration[] = resolved.map(one => ({ kind: 'skill', name: one.identity.name, identity: one.identity, problem: null }))
  const plane = new AttachmentsPlane(tempDir('hd-flow-preflight-'), {
    resolve: async () => ({ declarations, resolved }),
    permits: async (_subject, identity) => identity.name === 'approved',
    support: () => ({ runtime: 'alpha', build: '1', skills: suppress ? 'scoped' : 'unsupported', mcp: 'unsupported', suppressUnapproved: suppress, reason: null }),
    suppressUnapproved: async () => suppress,
  })
  let calls = 0
  state.port.preflightAttachments = async (root, entry, seat, ceiling) => {
    calls += 1
    assert.equal(entry.id, 'writer')
    assert.equal(seat.runtime, 'alpha')
    assert.equal(ceiling, 'edit')
    return plane.preflight({ project: root, incarnation: 'repo', agent: entry.id, origin: entry.origin,
      agentDigest: entry.digest!, runtime: seat.runtime, build: '1', ceiling })
  }
  return { state, calls: () => calls }
}

test('preview reports approved skills and warnings for declared skills that will not load', async () => {
  const { state, calls } = attachmentRig()
  const preview = await new FlowPreviews(state.port).preview('/repo', FLOW)
  const attachments = preview.seats[0]!.attachments
  assert.ok(attachments, 'the winning Seat carries its attachment decisions')
  assert.deepEqual(attachments.declarations.map((one: AttachmentDeclaration) => one.problem), [null, 'Review this content before loading it.'])
  assert.equal(attachments.skillsMode, 'allowlist')
  assert.equal(attachments.mcpMode, 'runtime-defaults')
  assert.equal(attachments.refusal, null)
  assert.ok(preview.token)
  assert.equal(calls(), 1)
  assert.ok(preview.problems.some(one => one.level === 'warning' && /author\[1\].*pending.*Review this content/.test(one.text)))
})

test('a runtime that cannot suppress unapproved declarations refuses Start in the preview', async () => {
  const { state } = attachmentRig(false)
  const preview = await new FlowPreviews(state.port).preview('/repo', FLOW)
  assert.equal(preview.token, null)
  assert.ok(preview.problems.some(one => one.level === 'error' && one.at === 'roles.author.seat' && /cannot be stopped.*Review it on the Agent page/.test(one.text)))
  assert.match(preview.seats[0]!.attachments!.refusal!, /cannot be stopped/)
})

test('Agents with no declarations and blocked Seats do not run attachment preflight', async () => {
  const { state, calls } = attachmentRig()
  state.agentsRoster = [AGENT('writer')]
  const previews = new FlowPreviews(state.port)
  const empty = await previews.preview('/repo', FLOW)
  assert.equal(empty.seats[0]!.attachments, undefined)
  assert.equal(empty.problems.length, 0)
  assert.equal(calls(), 0)
  state.agentsRoster = attachmentRig().state.agentsRoster
  state.port.previewAgent = async () => ({ id: 'writer', from: 'prefer', winner: null, blocked: 'Unavailable', ceiling: null, candidates: [] })
  const blocked = await previews.preview('/repo', FLOW)
  assert.equal(blocked.seats[0]!.attachments, undefined)
  assert.equal(calls(), 0)
})

test('attachment warnings are not part of the preview token fingerprint', async () => {
  const { state } = attachmentRig()
  const previews = new FlowPreviews(state.port)
  const dry = await previews.preview('/repo', FLOW)
  assert.ok(dry.token)
  state.port.preflightAttachments = async () => ({ skillsMode: 'allowlist', mcpMode: 'runtime-defaults', declarations: [], refusal: null })
  assert.ok(await previews.redeem(dry.token, '/repo', FLOW, {}))
})

test('preview has no execution side effects, however many times it is asked', async () => {
  const state = rig()
  const previews = new FlowPreviews(state.port)
  for (let i = 0; i < 3; i += 1) {
    const result = await previews.preview('/repo', FLOW, {})
    assert.ok(result.token, 'a valid flow mints a token')
    assert.equal(result.problems.filter((one) => one.level === 'error').length, 0)
  }
  // Only reads: no method on this port could open a session, a lane or a Goal —
  // the fake exposes none — and the read counts are exactly one confine/agents
  // read and one seat plan per call, nothing accumulating extra work per read.
  assert.equal(state.counts.confine, 3)
  assert.equal(state.counts.agents, 3)
  assert.equal(state.counts.previewAgent, 3)
})

test('every Seat plan is read at once and kept in role order', async () => {
  const state = rig()
  state.agentsRoster = [AGENT('writer'), AGENT('reviewer')]
  const base = state.port.previewAgent
  let open = 0, widest = 0
  state.port.previewAgent = async (entry, seats, grant, options) => {
    open += 1; widest = Math.max(widest, open)
    // The writer answers last: the order must still be the roles' own.
    await new Promise(resolve => setTimeout(resolve, entry.id === 'writer' ? 20 : 1))
    open -= 1
    return base(entry, seats, grant, options)
  }
  const result = await new FlowPreviews(state.port).preview('/repo', `
version: 2
name: Write and review
roles:
  author: { kind: agent, uses: writer }
  critic: { kind: agent, uses: reviewer }
seed: { role: author, title: Write it }
rules:
  - { id: review, on: author, when: { every: [done] }, then: { role: critic, title: Review } }
`, {})
  // Read one after another, a two-role Flow waited twice for the same agents (blind test, round 10).
  assert.equal(widest, 2)
  assert.deepEqual(result.seats.map(seat => seat.role), ['author', 'critic'])
})

test('a wide Flow reads at most four Seat plans at once and the same question once', async () => {
  const state = rig()
  const ids = ['a', 'b', 'c', 'd', 'e', 'f']
  state.agentsRoster = ids.map(id => AGENT(id))
  const base = state.port.previewAgent
  let open = 0, widest = 0, reads = 0
  state.port.previewAgent = async (entry, seats, grant, options) => {
    reads += 1; open += 1; widest = Math.max(widest, open)
    await new Promise(resolve => setTimeout(resolve, 5))
    open -= 1
    return base(entry, seats, grant, options)
  }
  // Six agents, and a seventh role that asks exactly what the first one asked.
  const roles = [...ids.map(id => `  r${id}: { kind: agent, uses: ${id} }`), '  again: { kind: agent, uses: a }'].join('\n')
  const result = await new FlowPreviews(state.port).preview('/repo', `
version: 2
name: Wide
roles:
${roles}
seed: { role: ra, title: Go }
rules:
${ids.slice(1).map(id => `  - { id: to-${id}, on: ra, when: { every: [done] }, then: { role: r${id}, title: Go } }`).join('\n')}
  - { id: to-again, on: ra, when: { every: [done] }, then: { role: again, title: Go } }
`, {})
  assert.equal(widest, 4)
  assert.equal(reads, 6)
  assert.deepEqual(result.seats.map(seat => seat.role), [...ids.map(id => `r${id}`), 'again'])
})

test('preview keeps onRequest in its compiled and frozen Flow document', async () => {
  const previews = new FlowPreviews(rig().port)
  const source = FLOW.replace('kind: check,', 'kind: check, onRequest: true,')
  const preview = await previews.preview('/repo', source, {})
  assert.ok(preview.token, JSON.stringify(preview.problems))
  const checkOf = (document: typeof preview.compiled.document) => {
    const role = document.flow.roles.find((one) => one.id === 'gate')
    return role?.kind === 'check' ? role.check : null
  }
  const expected = { run: 'pnpm verify', onRequest: true, exits: { 0: 'pass' }, otherwise: 'fail', timeout: 900 }
  assert.deepEqual(checkOf(preview.compiled.document), expected)
  assert.deepEqual(checkOf((await previews.freeze('/repo', source)).compiled.document), expected)
  const redeemed = await previews.redeem(preview.token, '/repo', source, {})
  assert.ok(redeemed)
  assert.deepEqual(checkOf(redeemed.compiled.document), expected)
})

test('Run again previews and redeems the retained Team checkout, while keeping the project roster', async () => {
  const state = rig()
  let cwd = '/repo/retained'
  const reads: string[] = []
  const port: FlowPreviewPort = {
    ...state.port,
    continuation: async (run, root) => {
      assert.equal(run, 'earlier'); assert.equal(root, '/repo')
      return { team: 'team-1', cwd }
    },
    agents: async root => { assert.equal(root, '/repo'); return state.agentsRoster },
    providerOf: async (_runtime, where) => { reads.push(where); return 'provider' },
    pluginToolsProblem: async (_runtime, where) => { reads.push(where); return null },
  }
  const previews = new FlowPreviews(port)
  const options = { continues: 'earlier' }
  const dry = await previews.preview('/repo', FLOW, {}, undefined, undefined, options)
  assert.ok(dry.token)
  assert.equal(dry.commands[0]!.cwd, cwd)
  assert.deepEqual(reads, [cwd, cwd])
  const redeemed = await previews.redeem(dry.token!, '/repo', FLOW, {}, options)
  assert.equal(redeemed?.continuation?.cwd, cwd)
  assert.equal(redeemed?.continuation?.team, 'team-1')
  const moved = await previews.preview('/repo', FLOW, {}, undefined, undefined, options)
  cwd = '/repo/replaced'
  assert.equal(await previews.redeem(moved.token!, '/repo', FLOW, {}, options), null, 'a changed checkout requires fresh consent')
})

test('a continuation token cannot start another Team or an ordinary Run, and an ordinary token cannot continue', async () => {
  const state = rig()
  const previews = new FlowPreviews({ ...state.port, continuation: async run => ({ team: run, cwd: `/repo/${run}` }) })
  for (const options of [{}, { continues: 'another' }]) {
    const dry = await previews.preview('/repo', FLOW, {}, undefined, undefined, { continues: 'earlier' })
    assert.equal(await previews.redeem(dry.token!, '/repo', FLOW, {}, options), null)
  }
  const ordinary = await previews.preview('/repo', FLOW)
  assert.equal(await previews.redeem(ordinary.token!, '/repo', FLOW, {}, { continues: 'earlier' }), null)
  const missing = new FlowPreviews(state.port)
  assert.equal((await missing.preview('/repo', FLOW, {}, undefined, undefined, { continues: 'earlier' })).token, null)
})

test('per-slot preferences preserve both the inferred Seat width and a list of Agents', async () => {
  const state = rig()
  state.agentsRoster = [AGENT('writer'), AGENT('reviewer')]
  const previews = new FlowPreviews(state.port)
  for (const role of ['uses: writer, seats: [alpha, beta]', 'uses: [writer, reviewer]']) {
    const source = `version: 2\nname: Review\nroles:\n  review: { kind: agent, ${role} }\nseed: { role: review, title: Review }\nrules: []\n`
    const options = { seats: { review: [{ runtime: 'alpha', effort: 'high' }, { runtime: 'beta' }] } }
    const dry = await previews.preview('/repo', source, {}, undefined, undefined, options)
    assert.ok(dry.token, JSON.stringify(dry.problems))
    assert.equal(dry.seats.length, 2)
    assert.deepEqual(dry.compiled.bindings.map(one => one.seats), options.seats.review.map(one => [one]))
  }
})

test('a remote base previews managed lanes even for a role without isolate', async () => {
  const state = rig()
  const lanes: boolean[] = []
  state.port.pluginToolsProblem = async (_runtime, _root, lane) => { lanes.push(lane); return null }
  const source = `${FLOW}\nbase: { remote: origin }\n`
  const preview = await new FlowPreviews(state.port).preview('/repo', source, {})
  assert.ok(preview.token)
  assert.deepEqual(lanes, [true])
  assert.equal(preview.seats[0]?.isolate, true)
  assert.ok(preview.problems.some((one) => one.at === 'base' && /fetch/i.test(one.text)), 'the preview says Start will fetch')
})

test('a remote base preview refuses a conflicting target or reused Goal before issuing a token', async () => {
  const state = rig()
  const previews = new FlowPreviews(state.port)
  const source = `${FLOW}\nbase: { remote: origin }\n`
  const target = { context: { kind: 'project' as const, root: '/repo' }, facts: 'project', resolved: null }
  for (const binding of [
    { requireHeld: true as const, goal: { id: 'goal-1', revision: 0 }, target },
    { requireHeld: true as const, goal: null, target: { ...target, resolved: { kind: 'branch' as const, label: 'work', base: 'a'.repeat(40), head: 'b'.repeat(40), pr: null, dirty: false } } },
  ]) {
    const preview = await previews.preview('/repo', source, {}, undefined, binding)
    assert.equal(preview.token, null)
    assert.equal(preview.problems.find((one) => one.level === 'error' && one.at === 'base')?.text,
      'A Flow with a remote base starts a new Team from the project. Remove base to review a target or use an existing Team.')
  }
})

test('a start token binds its exact command, Agent and machine seating: any change refuses, and removing the check proves it', async () => {
  const state = rig()
  const previews = new FlowPreviews(state.port)
  const first = await previews.preview('/repo', FLOW, {})
  assert.ok(first.token)

  // A different root, source or vars than what was previewed: refused before any Goal.
  assert.equal(await previews.redeem(first.token!, '/other-repo', FLOW, {}), null, 'a different root refuses')
  const second = await previews.preview('/repo', FLOW, {})
  assert.equal(await previews.redeem(second.token!, '/repo', `${FLOW}\n`, {}), null, 'a different source refuses')
  const third = await previews.preview('/repo', FLOW, {})
  assert.equal(await previews.redeem(third.token!, '/repo', FLOW, { x: '1' }), null, 'different vars refuse')

  // The winning seat moved (a different runtime now wins) since the preview: still refused.
  const fourth = await previews.preview('/repo', FLOW, {})
  state.winner = { runtime: 'beta' }
  assert.equal(await previews.redeem(fourth.token!, '/repo', FLOW, {}), null, 'a moved seat winner refuses')

  // The Agent itself vanished from the roster since the preview: still refused.
  state.winner = { runtime: 'alpha' }
  const fifth = await previews.preview('/repo', FLOW, {})
  state.agentsRoster = []
  const droppedAgent = await previews.redeem(fifth.token!, '/repo', FLOW, {})
  assert.equal(droppedAgent, null, 'a dropped Agent refuses')

  // Unchanged: the exact same inputs redeem cleanly.
  state.agentsRoster = [AGENT('writer')]
  const sixth = await previews.preview('/repo', FLOW, {})
  const ok = await previews.redeem(sixth.token!, '/repo', FLOW, {})
  assert.ok(ok, 'an unchanged token redeems')
})

test('a token is consumed on its first redeem, whatever the answer', async () => {
  const state = rig()
  const previews = new FlowPreviews(state.port)
  const preview = await previews.preview('/repo', FLOW, {})
  assert.ok(await previews.redeem(preview.token!, '/repo', FLOW, {}))
  assert.equal(await previews.redeem(preview.token!, '/repo', FLOW, {}), null, 'a second redeem of the same token is refused')
})

test('a flow with an error mints no token, and names the problem', async () => {
  const state = rig()
  const previews = new FlowPreviews(state.port)
  const broken = await previews.preview('/repo', 'version: 2\nname: x\nroles: {}\nseed: { role: missing, title: Go }\nrules: []\n', {})
  assert.equal(broken.token, null)
  assert.ok(broken.problems.some((one) => one.level === 'error'))
})

test('a flow preview refuses a selected seat whose runtime will withhold the board tools in its checkout', async () => {
  const state = rig()
  const checked: boolean[] = []
  const port: FlowPreviewPort = {
    ...state.port,
    pluginToolsProblem: async (runtime, root, isolate) => {
      assert.equal(runtime, 'alpha')
      assert.equal(root, '/repo')
      checked.push(isolate)
      return "Gemini doesn't trust this folder, so it can't use the board. Open Gemini here, run /permissions trust, and start again."
    },
  }
  const preview = await new FlowPreviews(port).preview('/repo', FLOW, {})
  assert.equal(preview.token, null)
  assert.ok(preview.problems.some((problem) => problem.level === 'error' && problem.text.includes('Gemini doesn\'t trust this folder')))
  const isolatedSource = FLOW.replace('kind: agent, uses: writer', 'kind: agent, uses: writer, isolate: true')
  await new FlowPreviews(port).preview('/repo', isolatedSource, {})
  assert.deepEqual(checked, [false, true], 'the preview also predicts the managed checkout for an isolated seat')
})

test('a valid flow preview warns once when the selected runtime asks for each board tool', async () => {
  const state = rig()
  const geminiPort: FlowPreviewPort = {
    ...state.port,
    perToolMcpApproval: (runtime) => runtime === 'alpha',
  }
  const preview = await new FlowPreviews(geminiPort).preview('/repo', FLOW, {})
  assert.ok(preview.token)
  assert.equal(preview.problems.filter((problem) => problem.level === 'warning' && problem.text === 'The first time, this agent asks once for each HarnessDesk tool it uses.').length, 1)

  const otherPort: FlowPreviewPort = { ...state.port, perToolMcpApproval: () => false }
  const other = await new FlowPreviews(otherPort).preview('/repo', FLOW, {})
  assert.ok(!other.problems.some((problem) => problem.text.includes('asks once for each HarnessDesk tool')))

  const invalid = await new FlowPreviews({
    ...geminiPort,
    pluginToolsProblem: async () => 'Tools are unavailable in this folder.',
  }).preview('/repo', FLOW, {})
  assert.equal(invalid.token, null)
  assert.ok(!invalid.problems.some((problem) => problem.text.includes('asks once for each HarnessDesk tool')))
})

test('an independent role explains same-provider and ceiling refusals on each candidate', async () => {
  const state = rig()
  state.agentsRoster = [
    AGENT('writer'),
    { ...AGENT('reviewer'), definition: { ...AGENT('reviewer').definition!, prefer: [{ runtime: 'codex' }, { runtime: 'claude-code' }] } },
  ]
  const source = `
version: 2
name: Independent preview
roles:
  writer: { kind: agent, uses: writer, grant: edit }
  reviewer: { kind: agent, uses: reviewer, grant: read, independentOf: [writer] }
seed: { role: writer, title: Write }
rules:
  - { id: review, on: writer, when: { every: [done] }, then: { role: reviewer, title: Review } }
`
  const plan = (agent: string, seats: readonly FlowSeat[], grant: CeilingLevel): SeatPlan => ({
    id: agent, from: 'prefer', winner: 0, blocked: null, ceiling: { level: grant, hold: 'asked' },
    candidates: seats.map((seat, index) => ({
      seat, label: seat.runtime, runtimeName: seat.runtime,
      state: index === 0 ? 'taken' : 'untried',
      reason: null, fix: null,
    })),
  })
  const port = {
    ...state.port,
    previewAgent: async ({ id: agent }, _seats, grant) => {
      if (agent === 'reviewer') {
        const base = plan(agent, [{ runtime: 'codex' }, { runtime: 'claude-code' }], grant)
        return {
          ...base,
          candidates: [
            { ...base.candidates[0]!, state: 'taken' },
            {
              ...base.candidates[1]!, state: 'passed',
              reason: { kind: 'unheld', level: 'read', detail: null }, fix: { kind: 'ceilings' },
            },
          ],
        }
      }
      return plan(agent, [{ runtime: 'alpha' }], grant)
    },
    providerOf: async (runtime: string) => runtime === 'codex' || runtime === 'alpha' ? 'openai' : 'anthropic',
  } as FlowPreviewPort
  const preview = await new FlowPreviews(port).freeze('/repo', source)
  const reviewer = preview.seats.find((seat) => seat.role === 'reviewer')!.plan
  assert.equal(reviewer.winner, null)
  assert.equal(reviewer.candidates[0]?.reason?.kind, 'sameProvider')
  assert.equal(reviewer.candidates[1]?.reason?.kind, 'unheld')
  const refusal = preview.problems.find((problem) => problem.at === 'roles.reviewer.seat[0]' && problem.level === 'error')
  assert.ok(refusal)
  assert.match(refusal.text, /codex uses the same provider as the writer/)
  assert.match(refusal.text, /claude-code cannot enforce read-only access\. Choose another agent that supports this access\./)
})

/** A Write and review desk where the reviewer's candidates are Codex, then Claude Code and Cursor, and only `installed` are there. */
const reviewDesk = (installed: readonly string[]) => {
  const state = rig()
  const reviewers = ['codex', 'claude-code', 'cursor']
  state.agentsRoster = [
    AGENT('writer'),
    { ...AGENT('reviewer'), definition: { ...AGENT('reviewer').definition!, prefer: reviewers.map(runtime => ({ runtime })) } },
  ]
  const asked: string[][] = []
  const port: FlowPreviewPort = {
    ...state.port,
    // As the desk plans: the first candidate that can be seated is taken, and none below it is looked at.
    previewAgent: async ({ id: agent }, seats, grant) => {
      const list = agent === 'writer' ? [{ runtime: 'codex' }] : seats.length ? seats : reviewers.map(runtime => ({ runtime }))
      asked.push(list.map(seat => seat.runtime))
      const winner = list.findIndex(seat => installed.includes(seat.runtime))
      return {
        id: agent, from: 'prefer', winner: winner < 0 ? null : winner, blocked: null, ceiling: { level: grant, hold: 'asked' },
        candidates: list.map((seat, index) => ({
          seat, label: seat.runtime, runtimeName: seat.runtime,
          ...(winner < 0 || index < winner
            ? { state: 'passed' as const, reason: { kind: 'notInstalled' as const, added: false }, fix: { kind: 'add' as const, runtime: seat.runtime } }
            : { state: index === winner ? 'taken' as const : 'untried' as const, reason: null, fix: null }),
        })),
      }
    },
    providerOf: async runtime => runtime === 'codex' ? 'openai' : runtime === 'claude-code' ? 'anthropic' : null,
  }
  return { port, asked }
}
const REVIEW_BY_ANOTHER = `
version: 2
name: Write and review
roles:
  writer: { kind: agent, uses: writer, grant: edit }
  reviewer: { kind: agent, uses: reviewer, grant: read, independentOf: [writer] }
seed: { role: writer, title: Write }
rules:
  - { id: review, on: writer, when: { every: [done] }, then: { role: reviewer, title: Review } }
`

test('a reviewer of another kind that is not installed is passed over before Start, not picked (#2829)', async () => {
  const desk = reviewDesk(['codex'])
  const preview = await new FlowPreviews(desk.port).preview('/repo', REVIEW_BY_ANOTHER, {}, undefined, undefined, { independent: [] })
  const reviewer = preview.seats.find(seat => seat.role === 'reviewer')!.plan
  assert.equal(reviewer.winner, null)
  assert.deepEqual(reviewer.candidates.map(one => [one.state, one.reason?.kind]),
    [['passed', 'sameProvider'], ['passed', 'notInstalled'], ['passed', 'notInstalled']])
  assert.deepEqual(reviewer.candidates[1]!.fix, { kind: 'add', runtime: 'claude-code' })
  assert.equal(preview.token, null, 'nothing starts')
  const refusal = preview.problems.find(problem => problem.at === 'roles.reviewer.seat[0]' && problem.level === 'error')
  assert.match(refusal?.text ?? '', /claude-code is not installed/)
  assert.ok(!preview.problems.some(problem => problem.confirm), 'nobody is asked about an agent that is not here')
})

test('a reviewer passed over as not installed leaves the seat to the next one that is there (#2829)', async () => {
  const desk = reviewDesk(['codex', 'cursor'])
  const preview = await new FlowPreviews(desk.port).preview('/repo', REVIEW_BY_ANOTHER, {}, undefined, undefined, { independent: [] })
  const reviewer = preview.seats.find(seat => seat.role === 'reviewer')!.plan
  assert.equal(reviewer.winner, 2)
  assert.deepEqual(reviewer.candidates.map(one => one.state), ['passed', 'passed', 'taken'])
  const question = preview.problems.find(problem => problem.confirm)
  assert.match(question?.text ?? '', /cursor/i)
})

test('a refused seat explains account and runtime availability in the blocking problem', async () => {
  const state = rig()
  const reasons: readonly SeatReason[] = [
    { kind: 'signedOut' },
    { kind: 'unavailable', detail: 'The runtime exited before it was ready.' },
  ]
  const port: FlowPreviewPort = {
    ...state.port,
    previewAgent: async ({ id: agent }) => ({
      id: agent, from: 'prefer', winner: null, blocked: null, ceiling: null,
      candidates: reasons.map((reason, index) => ({
        seat: { runtime: `candidate-${index}` }, label: `Candidate ${index}`, runtimeName: `Candidate ${index}`,
        state: 'passed', reason, fix: null,
      })),
    }),
  }
  const preview = await new FlowPreviews(port).preview('/repo', FLOW)
  assert.equal(preview.token, null)
  const refusal = preview.problems.find(problem => problem.at === 'roles.author.seat[0]' && problem.level === 'error')
  assert.ok(refusal)
  assert.match(refusal.text, /Candidate 0 is signed out/)
  assert.match(refusal.text, /Candidate 1 is unavailable: The runtime exited before it was ready\./)
})

test('independence follows the final fallback winner through a chain of roles', async () => {
  const state = rig()
  state.agentsRoster = ['writer', 'middle', 'final'].map((id) => AGENT(id))
  const source = `
version: 2
name: Chained independence
roles:
  writer: { kind: agent, uses: writer, grant: edit }
  final: { kind: agent, uses: final, grant: read, independentOf: [middle] }
  middle: { kind: agent, uses: middle, grant: read, independentOf: [writer] }
seed: { role: writer, title: Write }
rules:
  - { id: middle, on: writer, when: { every: [done] }, then: { role: middle, title: Middle } }
  - { id: final, on: middle, when: { every: [done] }, then: { role: final, title: Final } }
`
  const candidates: Record<string, FlowSeat[]> = {
    writer: [{ runtime: 'alpha' }],
    middle: [{ runtime: 'alpha' }, { runtime: 'beta' }],
    final: [{ runtime: 'beta' }, { runtime: 'gamma' }],
  }
  const port: FlowPreviewPort = {
    ...state.port,
    previewAgent: async ({ id: agent }, _seats, grant) => {
      const list = candidates[agent]!
      return {
        id: agent, from: 'prefer', winner: 0, blocked: null,
        ceiling: { level: grant, hold: 'asked' },
        candidates: list.map((seat, index) => ({
          seat, label: seat.runtime, runtimeName: seat.runtime,
          state: index === 0 ? 'taken' : 'untried', reason: null, fix: null,
        })),
      }
    },
    providerOf: async (runtime) => runtime === 'alpha' ? 'openai' : 'anthropic',
  }
  const preview = await new FlowPreviews(port).freeze('/repo', source)
  const middle = preview.seats.find((seat) => seat.role === 'middle')!.plan
  const final = preview.seats.find((seat) => seat.role === 'final')!.plan
  assert.equal(middle.winner, 1, 'the fallback provider wins after alpha is filtered')
  assert.equal(middle.candidates[0]?.reason?.kind, 'sameProvider')
  assert.equal(final.winner, null, 'the final role compares with middle’s seated beta provider')
  assert.deepEqual(final.candidates.map((candidate) => candidate.reason?.kind), ['sameProvider', 'sameProvider'])
})

test('a trigger again round keeps a mixed predecessor role conditional in the dry run', async () => {
  const state = rig()
  state.agentsRoster = [AGENT('writer'), AGENT('target')]
  const source = `
version: 2
name: Trigger preview
roles:
  writer: { kind: agent, uses: writer, isolate: true, grant: edit }
  target: { kind: agent, uses: target, grant: read }
seed: { role: writer, title: Write }
rules:
  - { id: writer-target, on: writer, when: { every: [done] }, then: { role: target, title: Target } }
`
  const normal = await new FlowPreviews(state.port).freeze('/repo', source)
  assert.equal(normal.seats.find((one) => one.role === 'target')?.atPredecessor, 'always')
  const triggered = await new FlowPreviews(state.port).freeze('/repo', source, { againRole: 'target' })
  assert.equal(triggered.seats.find((one) => one.role === 'target')?.atPredecessor, 'may')
})

test('a check retry preview validates the exact saved source and vars, never a new choice', async () => {
  const state = rig()
  let saved: { source: string; vars: Readonly<Record<string, string>> } | null = { source: FLOW, vars: {} }
  const withRetry: FlowPreviewPort = { ...state.port, storedRun: async () => saved }
  const previews = new FlowPreviews(withRetry)
  const ok = await previews.preview('/repo', FLOW, {}, { run: 'flow-1', card: 3 })
  assert.ok(ok.token, 'matching source and vars still preview cleanly')
  assert.deepEqual(previews.retryTarget(ok.token!), { run: 'flow-1', card: 3 })

  const tampered = await previews.preview('/repo', `${FLOW}\n# different`, {}, { run: 'flow-1', card: 3 })
  assert.equal(tampered.token, null, 'text that does not match the saved run is refused')
  assert.equal(tampered.problems[0]?.text, CHANGED_PREVIEW)

  saved = null
  const gone = await previews.preview('/repo', FLOW, {}, { run: 'flow-1', card: 3 })
  assert.equal(gone.token, null, 'a run that can no longer be read is refused the same way')
})

test('an old-format flow mints no start token, and says to update it', async () => {
  const state = rig()
  const previews = new FlowPreviews(state.port)
  const preview = await previews.preview('/repo', 'name: Old\nroles:\n  w: { kind: agent, seat: alpha, order: Work, outcomes: [done] }\nseed: { role: w, title: W }\n', {})
  assert.equal(preview.compiled.document.format, 'legacy')
  assert.equal(preview.token, null, 'flow/start-goal starts only the Agent format, so nothing here may authorize it')
  assert.deepEqual(preview.problems.filter((one) => one.level === 'error').map((one) => one.text), [
    'This Flow uses the old format, so it cannot start a new Team. Update it from the project’s Flows list first.',
  ])
})

// ------------------------------------------------------------ intake (phase 8)
/*
 * Named addition for trigger arming: a person's one-shot start token and a
 * trigger's arm token are two different authorities, minted and redeemed by
 * two different owners. Neither redeems the other, and the frozen preview an
 * arm is built on mints no start token at all.
 */
test('trigger preview cannot reuse a person start token', async () => {
  const intake = consentRig()
  const flow = intake.world.flows['review-pr']!
  // An ordinary preview's start token offered to arming: refused, nothing armed.
  const person = await intake.previews.preview(intake.world.project, flow, {})
  assert.ok(person.token)
  await assert.rejects(intake.consent.arm(intake.world.project, 'review', person.token!), /Preview it again/)
  assert.equal(await intake.consent.binding(intake.world.project, 'review'), null)
  // An arm token offered to a public flow start: not a start token.
  const arm = await intake.consent.preview(intake.world.project, 'review')
  assert.ok(arm.token)
  assert.equal(await intake.previews.redeem(arm.token!, intake.world.project, flow, {}), null)
  // The frozen preview behind an arm is the same statement with no token, and leaves none behind.
  const frozen = await intake.previews.freeze(intake.world.project, flow)
  assert.equal(frozen.token, null)
  assert.deepEqual(frozen.commands, person.commands)
  assert.deepEqual(frozen.seats, person.seats)
  // The person's token is still the person's: it redeems once for its own start.
  assert.ok(await intake.previews.redeem(person.token!, intake.world.project, flow, {}))
})

// Added in phase 10 (Task 3): a front-door token carries its held-seat policy, target and Goal; a Start cannot shed them.
test('strict token cannot downgrade', async () => {
  const { flowMethods } = await import('../src/methods/flows.js')
  const state = rig()
  const seen: { requireHeld?: boolean; unattended?: boolean }[] = []
  const port: FlowPreviewPort = {
    ...state.port,
    previewAgent: async (entry, seats, grant, options) => {
      seen.push({ ...(options?.requireHeld ? { requireHeld: true } : {}), ...(options?.unattended ? { unattended: true } : {}) })
      return state.port.previewAgent(entry, seats, grant, options)
    },
    resolveTarget: async () => 'facts-1',
  }
  const previews = new FlowPreviews(port)
  const started: { requireHeld?: true; goal?: unknown; authorization: { start?: string } }[] = []
  const startedAt = (index: number) => started[index]!
  const ctx = {
    flowPreviews: previews,
    workspaces: { admitTeamProject: async () => {} },
    flows: { startGoal: async (request: never) => { started.push(request); return { id: 'run' } } },
  } as never
  const binding = { requireHeld: true as const, target: { context: { kind: 'project' as const, root: '/repo' }, facts: 'facts-1', resolved: null }, goal: { id: 'goal-1', revision: 4 } }
  const strict = async () => (await previews.preview('/repo', FLOW, {}, undefined, binding)).token!
  // The dry run itself was strict: every seat plan was asked for held Seats.
  const first = await strict()
  assert.deepEqual(seen.at(-1), { requireHeld: true })
  // Omitting the Goal at Start refuses; so does naming another one, or another revision.
  await assert.rejects(flowMethods['flow/start-goal'](ctx, { root: '/repo', source: FLOW, token: first, sentence: 'Go' }), new RegExp(CHANGED_PREVIEW.replace(/[.]/g, '\\.')))
  await assert.rejects(flowMethods['flow/start-goal'](ctx, { root: '/repo', source: FLOW, token: await strict(), sentence: 'Go', goal: { id: 'goal-1', revision: 5 } }), /Review the dry run again/)
  // Altering the source refuses, whatever else is sent.
  await assert.rejects(flowMethods['flow/start-goal'](ctx, { root: '/repo', source: `${FLOW}\n# edited`, token: await strict(), sentence: 'Go', goal: binding.goal }), /Review the dry run again/)
  // Spent tokens stay spent: the first one cannot be retried the right way now.
  await assert.rejects(flowMethods['flow/start-goal'](ctx, { root: '/repo', source: FLOW, token: first, sentence: 'Go', goal: binding.goal }), /Review the dry run again/)
  assert.equal(started.length, 0)
  // Exactly as previewed, the start is strict — decided by the token, which the request never names.
  await flowMethods['flow/start-goal'](ctx, { root: '/repo', source: FLOW, token: await strict(), sentence: 'Go', goal: binding.goal })
  assert.equal(started.length, 1)
  assert.equal(startedAt(0).requireHeld, true)
  assert.deepEqual(startedAt(0).goal, binding.goal)
  assert.equal(startedAt(0).authorization.start, 'front-door')
  // A target that moved since the preview refuses at Start, too.
  const moved = await strict()
  port.resolveTarget = async () => 'facts-2'
  await assert.rejects(flowMethods['flow/start-goal'](ctx, { root: '/repo', source: FLOW, token: moved, sentence: 'Go', goal: binding.goal }), /Review the dry run again/)
  // An ordinary token stays ordinary: no held-seat policy, no Goal, and one cannot be asked for at Start.
  const plain = (await previews.preview('/repo', FLOW, {})).token!
  await assert.rejects(flowMethods['flow/start-goal'](ctx, { root: '/repo', source: FLOW, token: plain, sentence: 'Go', goal: binding.goal }), /Review the dry run again/)
  await flowMethods['flow/start-goal'](ctx, { root: '/repo', source: FLOW, token: (await previews.preview('/repo', FLOW, {})).token!, sentence: 'Go' })
  assert.equal(started.length, 2)
  assert.equal(startedAt(1).requireHeld, undefined)
  assert.equal(startedAt(1).authorization.start, undefined)
})

/*
 * #1094: an evidence guard's `check:` is matched against the observed fact's
 * own `run` — the literal command a check role ran — never a role's id. A
 * rule written the way it reads naturally, naming the role, could never
 * match; the dry run now reads a role's own id as its command, and refuses a
 * name that explains nothing this flow (or, failing that, the project's own
 * declared checks) runs.
 */
const guardedBy = (value: string) => `
version: 2
name: One writer, one gate, then a person
roles:
  author: { kind: agent, uses: writer }
  gate: { kind: check, run: "pnpm verify", exits: { "0": pass }, otherwise: fail }
  person: { kind: person, outcomes: [shipped] }
seed: { role: author, title: Write it }
rules:
  - { id: check, on: author, when: { every: [done] }, then: { role: gate, title: Verify } }
  - { id: ship, on: gate, when: { evidence: [{ check: ${value} }] }, then: { role: person, title: Ship it } }
`

test('an evidence guard naming a check role’s own id resolves to its command, and never asks the project for its own checks', async () => {
  const state = rig()
  state.port.projectChecks = async () => { throw new Error('a role’s own id never needs the project’s checks') }
  const previews = new FlowPreviews(state.port)
  const preview = await previews.preview('/repo', guardedBy('gate'), {})
  assert.deepEqual(preview.problems, [])
  assert.ok(preview.token, 'a role’s own id is a known, resolvable name')
})

test('an evidence guard naming its check role’s exact command still matches directly', async () => {
  const state = rig()
  const previews = new FlowPreviews(state.port)
  const preview = await previews.preview('/repo', guardedBy('"pnpm verify"'), {})
  assert.deepEqual(preview.problems, [])
  assert.ok(preview.token)
})

test('an evidence guard naming nothing this flow runs is refused at the dry run, in one plain sentence', async () => {
  const state = rig()
  const previews = new FlowPreviews(state.port)
  const preview = await previews.preview('/repo', guardedBy('nonexistent'), {})
  assert.equal(preview.token, null)
  assert.ok(
    preview.problems.some((one) => one.level === 'error' && /waits for a check called "nonexistent".*name a check role or its command/.test(one.text)),
    JSON.stringify(preview.problems),
  )
})

test('an evidence guard the flow’s own roles leave unexplained may still name a project’s own declared check', async () => {
  const state = rig()
  state.port.projectChecks = async () => ['pnpm lint']
  const previews = new FlowPreviews(state.port)
  const preview = await previews.preview('/repo', guardedBy('"pnpm lint"'), {})
  assert.deepEqual(preview.problems, [])
  assert.ok(preview.token, 'a project’s own check, never named by this flow, is still a legitimate guard')
})

test('a lane the run has not opened yet is judged by the project configuration it is cut from', async () => {
  const state = rig()
  state.agentsRoster = ['writer', 'reviewer', 'final'].map((id) => AGENT(id))
  const source = `
version: 2
name: Predecessor provider configuration
roles:
  writer: { kind: agent, uses: writer, grant: edit, isolate: true }
  reviewer: { kind: agent, uses: reviewer, grant: read, independentOf: [writer] }
  final: { kind: agent, uses: final, grant: read, independentOf: [reviewer] }
seed: { role: writer, title: Write }
rules:
  - { id: review, on: writer, when: { every: [done] }, then: { role: reviewer, title: Review } }
  - { id: final, on: reviewer, when: { every: [done] }, then: { role: final, title: Final } }
`
  const checked: string[] = []
  const port: FlowPreviewPort = {
    ...state.port,
    previewAgent: async ({ id: agent }, _seats, grant) => ({
      id: agent, from: 'prefer', winner: 0, blocked: null,
      ceiling: { level: grant, hold: 'asked' },
      candidates: [{ seat: { runtime: agent === 'writer' ? 'alpha' : agent === 'reviewer' ? 'beta' : 'gamma' }, label: agent, runtimeName: agent, state: 'taken', reason: null, fix: null }],
    }),
    providerOf: async (runtime, cwd) => {
      checked.push(`${runtime}:${cwd}`)
      if (runtime === 'alpha') return 'openai'
      // The predecessor checkout has a different account configuration from the root.
      if (runtime === 'beta') return 'anthropic'
      return cwd === '/repo/lane-preview' ? 'anthropic' : 'openai'
    },
    checkoutPath: async (root, lane) => lane ? `${root}/lane-preview` : root,
  }
  const preview = await new FlowPreviews(port).freeze('/repo', source)
  const final = preview.seats.find((seat) => seat.role === 'final')!.plan
  assert.equal(final.winner, 0, 'gamma reads as another vendor in the project, so the preview seats it')
  assert.ok(checked.every((entry) => entry.endsWith(':/repo')), `no provider is read in a checkout that does not exist yet: ${checked.join(', ')}`)
})

test('a known same-provider clash is refused even when another writer\'s provider is unreadable', () => {
  assert.deepEqual(independentProviderReason('openai', new Set(['openai', null])), { kind: 'sameProvider' })
  assert.deepEqual(independentProviderReason('anthropic', new Set(['openai', null])), { kind: 'unknownProvider' })
  assert.deepEqual(independentProviderReason(null, new Set(['openai'])), { kind: 'unknownProvider' })
  assert.equal(independentProviderReason('anthropic', new Set(['openai'])), null)
})

test('retrying one finished check uses its frozen policy even if its earlier Agent is no longer available', async () => {
  const state = rig()
  const frozen = (await new FlowPreviews(state.port).freeze('/repo', FLOW)).compiled
  state.agentsRoster = []
  const target = { command: { role: 'gate', run: 'pnpm verify', cwd: '/repo/lane', timeout: 900 }, at: 'a'.repeat(40), stamp: 'attempt-1' }
  const previews = new FlowPreviews({ ...state.port, storedRun: async () => ({ source: FLOW, vars: {}, compiled: frozen }), previewCheck: async () => target })
  const preview = await previews.preview('/repo', FLOW, {}, { run: 'flow-1', card: 3 })
  assert.ok(preview.token, 'an unavailable earlier Agent does not block a consented mechanical recheck')
  assert.deepEqual(preview.commands, [target.command], 'only this card’s command and actual checkout are shown')
  assert.deepEqual(preview.seats, [])
  assert.ok(await previews.redeem(preview.token!, '/repo', FLOW, {}))
})

test('seat overrides compile per card without rewriting the file, and bind the token with attendance', async () => {
  const state = rig()
  const seen: { seats: readonly FlowSeat[]; unattended: boolean }[] = []
  state.port.previewAgent = async ({ id: agent }, seats, _grant, options) => {
    seen.push({ seats, unattended: options?.unattended === true })
    return { id: agent, from: 'prefer', winner: 0, blocked: null, ceiling: { level: 'read', hold: 'held' }, candidates: [{ seat: seats[0] ?? { runtime: 'alpha' }, label: 'Demo', runtimeName: 'Demo', state: 'taken', reason: null, fix: null }] }
  }
  const previews = new FlowPreviews(state.port)
  const source = FLOW.replace('uses: writer', 'uses: writer, count: 2, grant: read, seats: [alpha]')
  const options = { seats: { author: [{ runtime: 'beta', effort: 'high' }, { runtime: 'gamma' }] }, attended: false }
  const preview = await previews.preview('/repo', source, {}, undefined, undefined, options)
  assert.ok(preview.token, JSON.stringify(preview.problems))
  assert.deepEqual(seen.map(one => one.seats), options.seats.author.map(seat => [seat]))
  assert.ok(seen.every(one => one.unattended))
  assert.deepEqual(preview.overrides?.author, { file: [{ runtime: 'alpha' }], run: options.seats.author })
  assert.equal(preview.attended, false)
  const role = preview.compiled.document.flow.roles[0]
  assert.ok(role?.kind === 'agent')
  assert.deepEqual(role.seats, [{ runtime: 'alpha' }])
  assert.equal(await previews.redeem(preview.token, '/repo', source, {}, { ...options, attended: true }), null)
  const second = await previews.preview('/repo', source, {}, undefined, undefined, options)
  assert.equal(await previews.redeem(second.token!, '/repo', source, {}, { ...options, seats: { author: [{ runtime: 'alpha' }] } }), null)
  const third = await previews.preview('/repo', source, {}, undefined, undefined, options)
  const accepted = await previews.redeem(third.token!, '/repo', source, {}, options)
  assert.ok(accepted)
  assert.deepEqual(accepted.overrides, options.seats)
  assert.equal(accepted.attended, false)
  assert.equal(await previews.redeem(third.token!, '/repo', source, {}, options), null)
})

test('overrides refuse unknown and non-agent roles and malformed seats as preview problems', async () => {
  const previews = new FlowPreviews(rig().port)
  const source = FLOW + '\n' // gate is a check; approval is a person
  const withPerson = source.replace('  gate:', '  approval: { kind: person, outcomes: [yes] }\n  gate:')
  const choices: Record<string, readonly FlowSeat[]>[] = [{ missing: [{ runtime: 'alpha' }] }, { gate: [{ runtime: 'alpha' }] }, { approval: [{ runtime: 'alpha' }] }, { author: [{ runtime: '' }] }]
  for (const seats of choices) {
    const result = await previews.preview('/repo', withPerson, {}, undefined, undefined, { seats })
    assert.equal(result.token, null)
    assert.ok(result.problems.some((one: { level: string }) => one.level === 'error'))
  }
})

test('unattended preview uses the same seating policy as a trigger freeze, and snapshots caller options', async () => {
  const state = rig()
  state.port.previewAgent = async ({ id: agent }, _seats, _grant, options) => ({ id: agent, from: 'prefer', winner: null, blocked: options?.unattended ? 'This ceiling can only be asked.' : null, ceiling: null, candidates: [] })
  const previews = new FlowPreviews(state.port)
  const unattended = await previews.preview('/repo', FLOW, {}, undefined, undefined, { attended: false })
  const trigger = await previews.freeze('/repo', FLOW, { unattended: true })
  assert.equal(unattended.token, null)
  assert.deepEqual(unattended.problems, trigger.problems)
  const other = new FlowPreviews(rig().port)
  const options = { seats: { author: [{ runtime: 'alpha' }] }, attended: false }
  const preview = await other.preview('/repo', FLOW, {}, undefined, undefined, options)
  options.seats.author[0]!.runtime = 'beta'
  assert.equal(await other.redeem(preview.token!, '/repo', FLOW, {}, options), null, 'mutating the request cannot mutate the authority')
})

test('a read role with no held ceiling names the missing ceiling in its dry-run problem', async () => {
  const state = rig()
  state.port.previewAgent = async ({ id }) => ({
    id, from: 'prefer', winner: null, blocked: null, ceiling: null,
    candidates: [{ seat: { runtime: 'alpha' }, label: 'Alpha', runtimeName: 'Alpha', state: 'passed',
      reason: { kind: 'unheld', level: 'read', detail: null, required: true }, fix: { kind: 'seats' } }],
  })
  const preview = await new FlowPreviews(state.port).preview('/repo', FLOW.replace('uses: writer', 'uses: writer, grant: read'))
  assert.equal(preview.token, null)
  const problem = preview.problems.find(one => one.level === 'error')!
  assert.equal(problem.at, 'roles.author.seat[0]')
  assert.match(problem.text, /Alpha cannot enforce read-only access\. Choose another agent that supports this access\./)
})

/*
 * #2316: a person's dry run asks once, rather than refusing or deferring,
 * when a reviewer's independence cannot be read; the answer rides the token
 * to the run. Nothing a person was not asked in (a Lead plan, a trigger)
 * changes: that still warns, and the step decides.
 */
const UNREADABLE_WRITER = `
version: 2
name: Write and review
roles:
  writer: { kind: agent, uses: writer, grant: edit }
  reviewer: { kind: agent, uses: reviewer, grant: read, independentOf: [writer] }
seed: { role: writer, title: Write }
rules:
  - { id: review, on: writer, when: { every: [done] }, then: { role: reviewer, title: Review } }
`

const unreadableWriterPort = (): FlowPreviewPort => {
  const state = rig()
  state.agentsRoster = [AGENT('writer'), AGENT('reviewer')]
  return {
    ...state.port,
    previewAgent: async ({ id: agent }, _seats, grant) => ({
      id: agent, from: 'prefer', winner: 0, blocked: null, ceiling: { level: grant, hold: 'asked' },
      candidates: [{ seat: { runtime: agent === 'writer' ? 'alpha' : 'beta' }, label: agent === 'writer' ? 'Alpha' : 'Beta', runtimeName: agent, state: 'taken', reason: null, fix: null }],
    }),
    // The writer's provider cannot be read; the reviewer's can.
    providerOf: async (runtime) => runtime === 'beta' ? 'anthropic' : null,
  }
}

test('a reviewer checked against a writer that cannot open a seat asks nothing about independence: the writer’s refusal leads', async () => {
  const port = unreadableWriterPort()
  const previews = new FlowPreviews({
    ...port,
    // The writer's runtime cannot hold editing, so the writer step opens no seat.
    previewAgent: async ({ id: agent }, _seats, grant) => agent === 'writer'
      ? { id: agent, from: 'prefer', winner: null, blocked: null, ceiling: null,
          candidates: [{ seat: { runtime: 'alpha' }, label: 'Alpha', runtimeName: 'Alpha', state: 'passed', reason: { kind: 'ceiling', level: 'edit' } as never, fix: { kind: 'seats' } }] }
      : port.previewAgent!({ id: agent } as never, _seats, grant),
  })
  const preview = await previews.preview('/repo', UNREADABLE_WRITER, {}, undefined, undefined, { independent: [] })
  assert.ok(!preview.problems.some((problem) => problem.confirm), 'no independence question')
  assert.ok(!preview.problems.some((problem) => /different (kind|company)|independence/.test(problem.text)), 'nothing about independence at all')
  const errors = preview.problems.filter((problem) => problem.level === 'error')
  assert.ok(errors.length > 0 && errors.every((problem) => problem.at.startsWith('roles.writer')), 'the writer’s refusal is the error')
  assert.equal(preview.token, null, 'nothing starts')
})

test('the independence question is one short sentence that names both agents', () => {
  assert.equal(independenceQuestion('reviewer', ['fixer'], { checker: 'Claude', checked: 'Codex' }),
    'Does Claude use a different company’s model from Codex here?')
  // Two agents of one name, or one with none: the steps say which is which.
  for (const names of [{ checker: 'Claude', checked: 'Claude' }, { checker: 'Claude', checked: null }]) {
    assert.equal(independenceQuestion('reviewer', ['fixer'], names),
      'Does the agent on the reviewer step use a different company’s model from the agent on the fixer step here?')
  }
  // In a review loop the steps are named as the cards name them (round 23).
  const named = stepNamesOf({ seed: { role: 'fixer' }, rules: [{ on: 'reviewer', then: { role: 'fixer' } }] })
  assert.equal(independenceQuestion('reviewer', ['fixer'], { checker: 'Claude', checked: 'Claude' }, named),
    'Does the agent that reviews use a different company’s model from the agent that writes here?')
  assert.equal(stepNamesOf({ seed: { role: 'writer' }, rules: [] }).size, 0)
  assert.equal(stepsPhrase(['writer', 'fixer']), 'the writer and fixer steps')
  assert.equal(stepsPhrase(['a', 'b', 'c']), 'the a, b and c steps')
  assert.equal(agentOnSteps(['writer', 'fixer']), 'the agents on the writer and fixer steps')
})

/** A desk that remembers what the person said of two agents, by the pair and never by its order. */
type Dry = Awaited<ReturnType<FlowPreviews['preview']>>
type DryOptions = NonNullable<Parameters<FlowPreviews['preview']>[5]>
/** The questions and notes a dry run carries, without the ids an answer goes back under. */
const asks = (preview: Dry) => preview.problems.flatMap(({ confirm }) => {
  if (!confirm) return []
  const { id: _id, setup: _setup, ...rest } = confirm
  return [rest]
})
const openIds = (preview: Dry): string[] => preview.problems.flatMap(one => one.level === 'error' && one.confirm ? [one.confirm.id] : [])
/** Says yes to one question after the other, for this start alone, until none is left. */
const sayingYes = async (previews: FlowPreviews, source: string, options: DryOptions = {}): Promise<Dry> => {
  const independent: string[] = []
  for (;;) {
    const preview = await previews.preview('/repo', source, {}, undefined, undefined, { ...options, independent })
    const open = openIds(preview).filter(id => !independent.includes(id))
    if (open.length === 0) return preview
    independent.push(...open)
  }
}
/** Which seats a Run holds a yes for, by their step and place. */
const seatsSaid = (independent: readonly string[] | undefined) => (independent ?? []).map(id => id.slice(0, id.indexOf(':')))

const remembering = (port: FlowPreviewPort) => {
  const said = new Map<string, boolean>()
  return { said, port: { ...port, saidIndependent: (a: string, b: string) => said.get(agentPairKey(a, b)) } satisfies FlowPreviewPort }
}

test('two agents whose makers the desk knows are never asked about, and one maker on both sides is refused whatever was said', async () => {
  const base = unreadableWriterPort()
  const known = new FlowPreviews({ ...base, providerOf: async runtime => runtime === 'beta' ? 'anthropic' : 'openai' })
  const preview = await known.preview('/repo', UNREADABLE_WRITER, {}, undefined, undefined, { independent: [] })
  assert.ok(preview.token)
  assert.ok(!preview.problems.some(problem => problem.confirm))

  const desk = remembering({ ...base, providerOf: async () => 'anthropic' })
  desk.said.set(agentPairKey('alpha', 'beta'), true)
  const same = await new FlowPreviews(desk.port).preview('/repo', UNREADABLE_WRITER, {}, undefined, undefined, { independent: [] })
  assert.equal(same.token, null, 'what the desk knows is not outvoted')
  assert.deepEqual(same.seats.find(seat => seat.role === 'reviewer')?.plan.candidates[0]?.reason, { kind: 'sameProvider' })
  assert.ok(!same.problems.some(problem => problem.confirm))
})

test('an answer about two agents is remembered: Yes starts without asking, No refuses the reviewer, and both say so', async () => {
  const desk = remembering(unreadableWriterPort())
  const previews = new FlowPreviews(desk.port)
  const ask = () => previews.preview('/repo', UNREADABLE_WRITER, {}, undefined, undefined, { independent: [] })
  const asked = (await ask()).problems.filter(problem => problem.level === 'error')
  assert.equal(asked.length, 1)
  assert.equal(asked[0]!.text, 'Does reviewer use a different company’s model from writer here?')
  assert.deepEqual(asks(await ask()), [{ kind: 'independent', role: 'reviewer', pair: ['beta', 'alpha'] }])

  desk.said.set(agentPairKey('alpha', 'beta'), true)
  const yes = await ask()
  assert.ok(yes.token)
  assert.deepEqual(yes.problems.filter(problem => problem.confirm).map(({ confirm: _confirm, ...note }) => note), [{ level: 'warning', at: 'roles.reviewer',
    text: 'You said reviewer uses a different company’s model from writer here.' }])
  assert.deepEqual(asks(yes), [{ kind: 'independent', role: 'reviewer', pair: ['beta', 'alpha'], said: true }])
  const redeemed = await previews.redeem(yes.token!, '/repo', UNREADABLE_WRITER, {})
  assert.deepEqual(seatsSaid(redeemed?.independent), ['reviewer[0]'], 'the run seats the reviewer on the same word')
  assert.deepEqual({ ...redeemed?.independentRuntimes }, { writer: ['alpha'], reviewer: ['beta'] })

  desk.said.set(agentPairKey('alpha', 'beta'), false)
  const no = await ask()
  assert.equal(no.token, null)
  assert.deepEqual(no.seats.find(seat => seat.role === 'reviewer')?.plan.candidates[0]?.reason, { kind: 'sameProvider' })
  assert.ok(no.problems.some(problem => problem.level === 'warning' && problem.confirm?.said === false && problem.text === 'You said reviewer doesn’t use a different company’s model from writer here.'))
  assert.ok(!no.problems.some(problem => problem.level === 'error' && problem.confirm), 'it is not asked again')
})

test('a remembered answer is only for a dry run a person is at, and never for one agent on both steps', async () => {
  const desk = remembering(unreadableWriterPort())
  desk.said.set(agentPairKey('alpha', 'beta'), true)
  const unasked = await new FlowPreviews(desk.port).preview('/repo', UNREADABLE_WRITER, {})
  assert.ok(unasked.problems.some(problem => problem.level === 'warning' && /checked when this step is reached\. An answer given in the app doesn’t count here\.$/.test(problem.text)))

  // One agent on both steps can run a different model on each, so no answer about it outlives the start.
  const one = remembering({ ...unreadableWriterPort(), previewAgent: async (...args) => {
    const plan = await unreadableWriterPort().previewAgent(...args)
    return { ...plan, candidates: plan.candidates.map(candidate => ({ ...candidate, seat: { runtime: 'alpha' }, runtimeName: 'Alpha' })) }
  } })
  one.said.set(agentPairKey('alpha', 'alpha'), true)
  const asked = await new FlowPreviews(one.port).preview('/repo', UNREADABLE_WRITER, {}, undefined, undefined, { independent: [] })
  assert.deepEqual(asks(asked), [{ kind: 'independent', role: 'reviewer' }])
})

test('a person’s dry run asks once whether to treat an unreadable reviewer as independent, and nothing starts until they say so', async () => {
  const previews = new FlowPreviews(unreadableWriterPort())
  const asked = await previews.preview('/repo', UNREADABLE_WRITER, {}, undefined, undefined, { independent: [] })
  const question = asked.problems.filter((problem) => problem.confirm)
  assert.equal(question.length, 1, 'one question for the role, however many candidates read unknown')
  assert.equal(question[0]!.level, 'error')
  assert.deepEqual(asks(asked)[0], { kind: 'independent', role: 'reviewer', pair: ['beta', 'alpha'] })
  assert.equal(question[0]!.text, 'Does reviewer use a different company’s model from writer here?')
  assert.equal(asked.token, null, 'without an answer nothing starts')

  const confirmed = await sayingYes(previews, UNREADABLE_WRITER)
  assert.ok(confirmed.token, 'the answer lets the start go ahead')
  assert.ok(!confirmed.problems.some((problem) => problem.level === 'error'))
  assert.ok(confirmed.problems.some((problem) => problem.level === 'warning' && /^You said reviewer uses a different company’s model from writer here\.$/.test(problem.text)), 'the choice stays visible')
  const redeemed = await previews.redeem(confirmed.token!, '/repo', UNREADABLE_WRITER, {})
  assert.deepEqual(seatsSaid(redeemed?.independent), ['reviewer[0]'], 'the token carries the answer to the run')
})

test('a dry run nobody is asked in still only warns, and its token carries no answer', async () => {
  const previews = new FlowPreviews(unreadableWriterPort())
  const unasked = await previews.preview('/repo', UNREADABLE_WRITER, {})
  assert.ok(unasked.token)
  assert.ok(!unasked.problems.some((problem) => problem.confirm))
  assert.ok(unasked.problems.some((problem) => problem.level === 'warning' && /checked when this step is reached/.test(problem.text)))
  assert.deepEqual((await previews.redeem(unasked.token!, '/repo', UNREADABLE_WRITER, {}))?.independent, [])
})

test('Run again carries the answer for the same agents and asks again when either agent changes', async () => {
  let saved: Awaited<ReturnType<NonNullable<FlowPreviewPort['storedRun']>>> = null
  const previews = new FlowPreviews({
    ...unreadableWriterPort(),
    continuation: async () => ({ team: 'team', cwd: '/repo' }),
    storedRun: async () => saved,
  })
  const source = UNREADABLE_WRITER
  const confirmed = await sayingYes(previews, source)
  const original = await previews.redeem(confirmed.token!, '/repo', source, {})
  assert.ok(original)
  saved = { ...original, source, vars: {} }

  const continues = { continues: 'earlier', independent: [] }
  const again = await previews.preview('/repo', source, {}, undefined, undefined, continues)
  assert.ok(again.token, JSON.stringify(again.problems))
  assert.deepEqual((await previews.redeem(again.token, '/repo', source, {}, continues))?.independent, original.independent)

  const sameRuntime = await previews.preview('/repo', source, {}, undefined, undefined, {
    ...continues, seats: { reviewer: [{ runtime: 'alpha', model: 'a-different-model' }] },
  })
  assert.ok(sameRuntime.token, JSON.stringify(sameRuntime.problems))

  for (const role of ['writer', 'reviewer']) {
    const changed = await previews.preview('/repo', source, {}, undefined, undefined, {
      ...continues, seats: { [role]: [{ runtime: 'beta' }] },
    })
    assert.ok(changed.problems.some(problem => problem.confirm?.role === 'reviewer'), JSON.stringify(changed.problems))
  }
})

test('a No kept since outranks the Yes an earlier Run carries', async () => {
  let saved: Awaited<ReturnType<NonNullable<FlowPreviewPort['storedRun']>>> = null
  const desk = remembering({ ...unreadableWriterPort(), continuation: async () => ({ team: 'team', cwd: '/repo' }), storedRun: async () => saved })
  const previews = new FlowPreviews(desk.port)
  const confirmed = await sayingYes(previews, UNREADABLE_WRITER)
  const original = await previews.redeem(confirmed.token!, '/repo', UNREADABLE_WRITER, {})
  assert.ok(original)
  saved = { ...original, source: UNREADABLE_WRITER, vars: {} }
  const again = () => previews.preview('/repo', UNREADABLE_WRITER, {}, undefined, undefined, { continues: 'earlier', independent: [] })
  const carried = await again()
  assert.ok(carried.token)
  assert.deepEqual(asks(carried), [{ kind: 'independent', role: 'reviewer', pair: ['beta', 'alpha'], said: true }], 'and can be changed')
  desk.said.set(agentPairKey('alpha', 'beta'), false)
  assert.equal((await again()).token, null)
})

test('Run again asks about independence when availability changes the effective Agent on either side', async () => {
  const port = unreadableWriterPort()
  let saved: Awaited<ReturnType<NonNullable<FlowPreviewPort['storedRun']>>> = null
  let unavailable: string | null = null
  const previews = new FlowPreviews({
    ...port,
    agents: async () => (await port.agents('/repo')).map(entry => ({ ...entry, definition: { ...entry.definition!,
      prefer: [{ runtime: entry.id === 'writer' ? 'alpha' : 'beta' }, { runtime: 'fallback' }],
    } })),
    continuation: async () => ({ team: 'team', cwd: '/repo' }),
    storedRun: async () => saved,
    previewAgent: async (...args) => {
      const plan = await port.previewAgent(...args)
      const candidate = plan.candidates[0]!
      return { ...plan, winner: args[0].id === unavailable ? 1 : 0,
        candidates: [candidate, { ...candidate, seat: { runtime: 'fallback' }, runtimeName: 'Fallback', label: 'Fallback' }] }
    },
  })
  const source = UNREADABLE_WRITER
  const confirmed = await sayingYes(previews, source)
  assert.ok(confirmed.token, JSON.stringify(confirmed.problems))
  const original = await previews.redeem(confirmed.token!, '/repo', source, {})
  assert.ok(original)
  saved = { ...original, source, vars: {} }

  for (const role of ['writer', 'reviewer']) {
    unavailable = role
    const again = await previews.preview('/repo', source, {}, undefined, undefined, { continues: 'earlier', independent: [] })
    assert.equal(again.token, null)
    assert.deepEqual(asks(again), role === 'writer' ? [{ kind: 'independent', role: 'reviewer', pair: ['beta', 'fallback'] }] : [{ kind: 'independent', role: 'reviewer', pair: ['fallback', 'alpha'] }])
  }
})

/** A desk that keeps answers with what each agent was set up as, and says how each is set up now. */
const deskOf = (port: FlowPreviewPort) => {
  const kept = new Map<string, { different: boolean; setup: string }>()
  const setups = new Map<string, string>([['alpha', 'as it came'], ['beta', 'as it came']])
  let saved: Awaited<ReturnType<NonNullable<FlowPreviewPort['storedRun']>>> = null
  return { setups,
    keep: (preview: Dry, different: boolean) => {
      const confirm = preview.problems.find(one => one.confirm?.pair)?.confirm
      assert.ok(confirm?.pair && confirm.setup)
      kept.set(agentPairKey(...confirm.pair), { different, setup: confirm.setup })
    },
    /** Starts what a dry run said, as a Run that can be run again. */
    start: async (previews: FlowPreviews, preview: Dry, source: string, options: DryOptions = {}) => {
      const run = await previews.redeem(preview.token!, '/repo', source, {}, options)
      assert.ok(run)
      saved = { ...run, source, vars: {} }
      return run
    },
    port: { ...port,
      agentSetup: async (runtime: string) => setups.get(runtime) ?? '',
      saidIndependent: (a: string, b: string, setup: string) => {
        const one = kept.get(agentPairKey(a, b))
        return one?.setup === setup ? one.different : undefined
      },
      continuation: async () => ({ team: 'team', cwd: '/repo' }),
      storedRun: async () => saved,
    } satisfies FlowPreviewPort }
}

test('a kept answer is asked for again once either agent is set up differently, and before a start already checked', async () => {
  for (const agent of ['alpha', 'beta']) for (const different of [true, false]) {
    const desk = deskOf(unreadableWriterPort())
    const previews = new FlowPreviews(desk.port)
    const ask = () => previews.preview('/repo', UNREADABLE_WRITER, {}, undefined, undefined, { independent: [] })
    desk.keep(await ask(), different)
    const said = await ask()
    assert.equal(said.token !== null, different)
    assert.deepEqual(openIds(said), [])

    desk.setups.set(agent, 'another service address')
    if (said.token) assert.equal(await previews.redeem(said.token, '/repo', UNREADABLE_WRITER, {}), null, 'a start checked before that is checked again')
    const changed = await ask()
    assert.equal(changed.token, null)
    assert.deepEqual(asks(changed), [{ kind: 'independent', role: 'reviewer', pair: ['beta', 'alpha'] }], `${agent}, ${different}`)
    desk.keep(changed, true)
    assert.ok((await ask()).token, 'and the new answer is kept for how they are now')
  }
})

test('Run again asks again when an agent was set up differently since, whatever the earlier Run was told', async () => {
  const desk = deskOf(unreadableWriterPort())
  const previews = new FlowPreviews(desk.port)
  await desk.start(previews, await sayingYes(previews, UNREADABLE_WRITER), UNREADABLE_WRITER)
  const again = () => previews.preview('/repo', UNREADABLE_WRITER, {}, undefined, undefined, { continues: 'earlier', independent: [] })
  assert.ok((await again()).token)
  desk.setups.set('alpha', 'added again under the same name')
  assert.equal(openIds(await again()).length, 1)
  assert.equal((await again()).token, null)
})

/** One agent on both steps, on the models each step's seats name. */
const oneAgentPort = (): FlowPreviewPort => ({ ...unreadableWriterPort(), providerOf: async () => null,
  previewAgent: async (agent, seats, grant) => ({
    id: agent.id, from: 'prefer', winner: 0, blocked: null, ceiling: { level: grant, hold: 'asked' },
    candidates: [{ seat: seats[0] ?? { runtime: 'alpha' }, label: 'Alpha', runtimeName: 'Alpha', state: 'taken', reason: null, fix: null }],
  }) })

test('one agent on both steps: Run again with another model on either asks again, and the same models do not', async () => {
  const seats = { writer: [{ runtime: 'alpha', model: 'one' }], reviewer: [{ runtime: 'alpha', model: 'two' }] }
  const desk = deskOf(oneAgentPort())
  const previews = new FlowPreviews(desk.port)
  await desk.start(previews, await sayingYes(previews, UNREADABLE_WRITER, { seats }), UNREADABLE_WRITER, { seats })
  const again = (more: typeof seats) => previews.preview('/repo', UNREADABLE_WRITER, {}, undefined, undefined, { continues: 'earlier', independent: [], seats: more })
  assert.ok((await again(seats)).token)
  for (const role of ['writer', 'reviewer'] as const) {
    const changed = { ...seats, [role]: [{ runtime: 'alpha', model: 'three' }] }
    const asked = await again(changed)
    assert.equal(asked.token, null, role)
    assert.deepEqual(asks(asked), [{ kind: 'independent', role: 'reviewer' }])
    assert.ok((await sayingYes(previews, UNREADABLE_WRITER, { continues: 'earlier', seats: changed })).token, 'and the answer there starts it')
  }
})

test('one agent on both steps: a step that names no model is asked about again when the agent’s own default moves', async () => {
  let usual = 'Alpha · One'
  const desk = deskOf({ ...oneAgentPort(), seatDefaultLabel: async () => usual })
  const previews = new FlowPreviews(desk.port)
  await desk.start(previews, await sayingYes(previews, UNREADABLE_WRITER), UNREADABLE_WRITER)
  const again = () => previews.preview('/repo', UNREADABLE_WRITER, {}, undefined, undefined, { continues: 'earlier', independent: [] })
  assert.ok((await again()).token)
  usual = 'Alpha · Two'
  assert.equal((await again()).token, null)
})

test('a yes to one seat of a reviewing step does not count for the other', async () => {
  const two = { reviewer: [{ runtime: 'beta' }, { runtime: 'gamma' }] }
  const names: Record<string, string> = { alpha: 'Alpha', beta: 'Beta', gamma: 'Gamma' }
  const seated = (runtime: (role: string, asked: string | undefined) => string): FlowPreviewPort => ({ ...unreadableWriterPort(), providerOf: async () => null,
    previewAgent: async (agent, seats, grant) => {
      const seat = { ...seats[0], runtime: runtime(agent.id, seats[0]?.runtime) }
      return { id: agent.id, from: 'prefer', winner: 0, blocked: null, ceiling: { level: grant, hold: 'asked' },
        candidates: [{ seat, label: names[seat.runtime]!, runtimeName: names[seat.runtime]!, state: 'taken', reason: null, fix: null }] }
    } })
  const desk = deskOf(seated((role, asked) => role === 'writer' ? 'alpha' : asked ?? 'beta'))
  const previews = new FlowPreviews(desk.port)
  const ask = (independent: readonly string[]) => previews.preview('/repo', UNREADABLE_WRITER, {}, undefined, undefined, { seats: two, independent })
  const first = await ask([])
  assert.deepEqual(first.problems.filter(one => one.confirm).map(one => one.text), ['Does Beta use a different company’s model from Alpha here?'])
  desk.keep(first, true)
  const second = await ask([])
  assert.equal(second.token, null)
  assert.deepEqual(second.problems.filter(one => one.level === 'error').map(one => one.text), ['Does Gamma use a different company’s model from Alpha here?'])
  assert.equal((await ask(openIds(first))).token, null, 'nor for this start alone')
  const both = await sayingYes(previews, UNREADABLE_WRITER, { seats: two })
  assert.deepEqual(seatsSaid((await previews.redeem(both.token!, '/repo', UNREADABLE_WRITER, {}, { seats: two }))?.independent), ['reviewer[0]', 'reviewer[1]'])

  // One agent everywhere: nothing but its place tells one seat from the other, so the question says which.
  const same = { reviewer: [{ runtime: 'alpha', model: 'one' }, { runtime: 'alpha', model: 'two' }] }
  const lone = new FlowPreviews(deskOf(seated(() => 'alpha')).port)
  const asked: string[] = []
  const independent: string[] = []
  for (let turn = 0; turn < 2; turn += 1) {
    const preview = await lone.preview('/repo', UNREADABLE_WRITER, {}, undefined, undefined, { seats: same, independent })
    asked.push(...preview.problems.filter(one => one.level === 'error').map(one => one.text))
    independent.push(...openIds(preview))
  }
  assert.deepEqual(asked, [
    'Does the agent on seat 1 of the reviewer step use a different company’s model from the agent on the writer step here?',
    'Does the agent on seat 2 of the reviewer step use a different company’s model from the agent on the writer step here?'])
})

test('a confirmation never lets a known shared provider through', () => {
  assert.deepEqual(independentProviderReason('openai', new Set(['openai']), true), { kind: 'sameProvider' })
  assert.deepEqual(independentProviderReason('openai', new Set(['openai', null]), true), { kind: 'sameProvider' })
  assert.equal(independentProviderReason('anthropic', new Set([null]), true), null)
  assert.equal(independentProviderReason(null, new Set(['openai']), true), null)
})

test('a Flow whose Seat may commit asks the project check for Git, and one that only reads does not', async () => {
  const asked: boolean[] = []
  const state = rig()
  state.port.seatProjectProblem = async (_root, _cwd, _isolate, commits) => {
    asked.push(commits === true)
    return commits ? 'This Team commits its work, and this folder is not a Git project with a first commit yet. Run git init and commit once, then preview again.' : null
  }
  const granted = FLOW.replace('author: { kind: agent, uses: writer }', 'author: { kind: agent, uses: writer, grant: edit }')
  const writing = await new FlowPreviews(state.port).preview('/repo', granted)
  assert.ok(writing.problems.some(one => one.level === 'error' && /not a Git project/.test(one.text)))
  state.agentsRoster = [{ ...AGENT('writer'), definition: { ...AGENT('writer').definition!, ceiling: 'read' } }]
  const reading = await new FlowPreviews(state.port).preview('/repo', granted)
  assert.ok(!reading.problems.some(one => /not a Git project/.test(one.text)))
  assert.deepEqual(asked, [true, false])
})

// Tester, 2026-12-15: a Write and review writer on the project's own checkout could not make the branch it was told to.
test('a first step that commits in the project checkout says before Start which branch it commits on', async () => {
  const state = rig()
  state.port.seatProjectProblem = async () => null
  let branch: string | null | undefined = 'main'
  state.port.checkoutState = async () => branch === undefined ? null : { branch, dirtyFiles: 0, dirtyNames: [], dirtyFrom: [] }
  const granted = FLOW.replace('author: { kind: agent, uses: writer }', 'author: { kind: agent, uses: writer, grant: edit }')
  const onMain = await new FlowPreviews(state.port).preview('/repo', granted)
  const said = onMain.problems.filter(one => /branch checked out in this project/.test(one.text))
  assert.equal(said.length, 1)
  assert.equal(said[0]!.level, 'warning')
  assert.match(said[0]!.text, /Any commits the first step makes will go on main, the branch checked out in this project\./)
  assert.ok(onMain.token, 'it warns; the start still goes ahead')
  branch = null
  assert.ok((await new FlowPreviews(state.port).preview('/repo', granted)).problems.some(one => /on no branch/.test(one.text)))
  branch = undefined
  assert.ok(!(await new FlowPreviews(state.port).preview('/repo', granted)).problems.some(one => /branch checked out in this project/.test(one.text)), 'nothing is said when git cannot say')
  // A step that only reads commits nothing, and an isolated one commits in a lane of its own.
  branch = 'main'
  assert.ok(!(await new FlowPreviews(state.port).preview('/repo', FLOW.replace('author: { kind: agent, uses: writer }', 'author: { kind: agent, uses: writer, grant: read }'))).problems.some(one => /branch checked out in this project/.test(one.text)))
  assert.ok(!(await new FlowPreviews(state.port).preview('/repo', FLOW.replace('author: { kind: agent, uses: writer }', 'author: { kind: agent, uses: writer, grant: edit, isolate: true }'))).problems.some(one => /branch checked out in this project/.test(one.text)))
})

test('a first step that commits in the project checkout says before Start which files its commits leave out', async () => {
  const state = rig()
  state.port.seatProjectProblem = async () => null
  let paths: readonly string[] | null = []
  let files: number | null = 0
  state.port.checkoutState = async () => ({ branch: 'main', dirtyFiles: files, dirtyNames: paths, dirtyFrom: [] })
  const granted = FLOW.replace('author: { kind: agent, uses: writer }', 'author: { kind: agent, uses: writer, grant: edit }')
  const dirty = (...names: string[]) => { paths = names; files = names.length }
  const said = async (flow = granted) => {
    const preview = await new FlowPreviews(state.port).preview('/repo', flow)
    assert.ok(preview.token, 'it warns; the start still goes ahead')
    return preview.problems.filter(one => /not committed/.test(one.text))
  }
  assert.deepEqual(await said(), [], 'a clean checkout says nothing')
  dirty('notes.md')
  assert.deepEqual(await said(), [{ level: 'warning', at: 'roles.author', text: '1 file here is not committed: notes.md. The run’s commits leave it out, even if the run changes it. Commit it before Start if the work should build on it.' }])
  dirty('src/a.ts', 'src/b.ts', 'notes.md')
  assert.equal((await said())[0]!.text, '3 files here are not committed: src/a.ts, src/b.ts, notes.md. The run’s commits leave them out, even if the run changes them. Commit them before Start if the work should build on them.')
  dirty('a', 'b', 'c', 'd')
  assert.equal((await said())[0]!.text, '4 files here are not committed. The run’s commits leave them out, even if the run changes them. Commit them before Start if the work should build on them.')
  // Git lists a new folder as one entry, so the count is not called a count of files.
  dirty('drafts/', 'notes.md')
  assert.match((await said())[0]!.text, /^2 files or folders here are not committed: drafts\/, notes\.md\./)
  // Past the cap the desk keeps no list, and commit_work then commits nothing at all.
  paths = null
  files = 600
  assert.equal((await said())[0]!.text, '600 files or folders here are not committed, too many for the desk to keep track of, so it cannot commit the first step’s work. Commit them before Start.')
  files = null
  assert.deepEqual(await said(), [], 'nothing is said when git cannot say')
  dirty('notes.md')
  assert.deepEqual(await said(FLOW.replace('author: { kind: agent, uses: writer }', 'author: { kind: agent, uses: writer, grant: read }')), [])
  assert.deepEqual(await said(FLOW.replace('author: { kind: agent, uses: writer }', 'author: { kind: agent, uses: writer, grant: edit, isolate: true }')), [])
  state.port.checkoutState = async () => null
  assert.deepEqual(await said(), [], 'a failed read holds up nothing')
})

test('a writer seated beside a read-only first seat is still told of the branch and the uncommitted files', async () => {
  const state = rig()
  state.port.seatProjectProblem = async () => null
  state.port.checkoutState = async () => ({ branch: 'main', dirtyFiles: 1, dirtyNames: ['notes.md'], dirtyFrom: [] })
  state.agentsRoster = [{ ...AGENT('reader'), definition: { ...AGENT('reader').definition!, ceiling: 'read' } }, AGENT('writer')]
  const preview = await new FlowPreviews(state.port).preview('/repo', FLOW.replace('author: { kind: agent, uses: writer }', 'author: { kind: agent, uses: [reader, writer], grant: edit }'))
  assert.equal(preview.problems.filter(one => /branch checked out in this project/.test(one.text)).length, 1)
  assert.equal(preview.problems.filter(one => /not committed/.test(one.text)).length, 1)
})

test('a later route into a lane does not hide what the first round does in the project checkout', async () => {
  const state = rig()
  state.port.seatProjectProblem = async () => null
  state.port.checkoutState = async () => ({ branch: 'main', dirtyFiles: 1, dirtyNames: ['notes.md'], dirtyFrom: [] })
  const source = FLOW
    .replace('author: { kind: agent, uses: writer }', 'author: { kind: agent, uses: writer, grant: edit }\n  apart: { kind: agent, uses: writer, grant: edit, isolate: true }')
    .replace('rules:\n', 'rules:\n  - { id: aside, on: author, when: { every: [done] }, then: { role: apart, title: Try it apart } }\n  - { id: back, on: apart, when: { every: [done] }, then: { role: author, title: Take it back } }\n')
  const preview = await new FlowPreviews(state.port).preview('/repo', source)
  assert.equal(preview.seats.find(one => one.role === 'author')?.atPredecessor, 'may', 'the return route opens a lane')
  assert.equal(preview.problems.filter(one => /branch checked out in this project/.test(one.text)).length, 1)
  assert.equal(preview.problems.filter(one => /not committed/.test(one.text)).length, 1)
})

test('Start asks again when the checkout holds uncommitted files the dry run did not say', async () => {
  const state = rig()
  state.port.seatProjectProblem = async () => null
  let paths: readonly string[] | null = []
  let files: number | null = 0
  const holds = (next: readonly string[] | number | null) => {
    // A number is a checkout past the cap: git counts the files and the desk keeps no list.
    paths = typeof next === 'number' ? null : next
    files = typeof next === 'number' ? next : next?.length ?? null
  }
  state.port.checkoutState = async () => ({ branch: 'main', dirtyFiles: files, dirtyNames: paths, dirtyFrom: [] })
  const granted = FLOW.replace('author: { kind: agent, uses: writer }', 'author: { kind: agent, uses: writer, grant: edit }')
  const previews = new FlowPreviews(state.port)
  const start = async (before: readonly string[] | number | null, after: readonly string[] | number | null) => {
    holds(before)
    const { token } = await previews.preview('/repo', granted)
    holds(after)
    return previews.redeem(token!, '/repo', granted, {})
  }
  // Only the checkout moved, so the refusal does not say the Flow or its seating did.
  const refused = (error: Error & { wireCode?: string }) => error.message === CHANGED_CHECKOUT && error.wireCode === 'refused'
  await assert.rejects(start([], ['notes.md']), refused, 'clean at the dry run, dirty at Start')
  await assert.rejects(start(['notes.md'], ['other.md']), refused, 'another file is named')
  await assert.rejects(start(['notes.md'], ['notes.md', 'other.md']), refused, 'there are more of them')
  await assert.rejects(start(['a', 'b', 'c', 'd'], ['a', 'b', 'c', 'e']), refused, 'as many as were counted, one of them another')
  await assert.rejects(start(['notes.md'], 600), refused, 'now more than the desk can commit beside')
  await assert.rejects(start([], 600), refused)
  assert.ok(await start(['notes.md'], ['notes.md']), 'what was said still holds')
  assert.ok(await start(['a', 'b', 'c', 'd'], ['d', 'c', 'b']), 'fewer of the same are left out')
  assert.ok(await start(['notes.md'], []), 'nothing is left out any more')
  assert.ok(await start(600, 700), 'it was already said that nothing can be committed')
  assert.ok(await start(600, ['notes.md']), 'less is left out than was said')
  assert.ok(await start([], null), 'a failed read holds up nothing')
  // A new folder is one entry, so staging in it lists files the dry run had already covered.
  assert.ok(await start(['drafts/'], ['drafts/a.md', 'drafts/b/']), 'the folder was said')
  await assert.rejects(start(['drafts/'], ['drafts.md']), refused, 'a name beside the folder is not in it')
  await assert.rejects(start(['drafts'], ['drafts/a.md']), refused, 'a file is not a folder')
})

test('the warning names a renamed file with its old name, which is not committed either', async () => {
  const state = rig()
  state.port.seatProjectProblem = async () => null
  const { dir, git } = await makeRepo()
  await writeFile(join(dir, 'old.md'), 'the same lines\n')
  await git('add', '-A')
  await git('commit', '-q', '-m', 'old')
  await git('mv', 'old.md', 'new.md')
  await writeFile(join(dir, 'notes.md'), 'x\n')
  state.port.checkoutState = async () => revisionOf(dir)
  const granted = FLOW.replace('author: { kind: agent, uses: writer }', 'author: { kind: agent, uses: writer, grant: edit }')
  const preview = await new FlowPreviews(state.port).preview('/repo', granted)
  assert.match(preview.problems.find(one => /not committed/.test(one.text))!.text, /^2 files here are not committed: new\.md \(renamed from old\.md\), notes\.md\./)
})

test('a Team pinned to a commit seats nobody in the project checkout, so nothing is said of it', async () => {
  const state = rig()
  state.port.seatProjectProblem = async () => null
  let paths: readonly string[] = ['notes.md']
  state.port.checkoutState = async () => ({ branch: 'main', dirtyFiles: paths.length, dirtyNames: paths, dirtyFrom: [] })
  state.port.resolveTarget = async () => 'facts'
  let pinned = true
  state.port.continuation = async () => ({ team: 'team', cwd: '/repo', ...(pinned ? { pinned: true as const } : {}) })
  const granted = FLOW.replace('author: { kind: agent, uses: writer }', 'author: { kind: agent, uses: writer, grant: edit }')
  const previews = new FlowPreviews(state.port)
  const checkout = /branch checked out in this project|not committed/
  const said = (problems: readonly { readonly text: string }[]) => problems.filter(one => checkout.test(one.text)).length
  const target = (head: string | null) => ({ requireHeld: true as const, goal: null, target: {
    context: { kind: 'project' as const, root: '/repo' }, facts: 'facts',
    resolved: { kind: head ? 'branch' as const : 'working-diff' as const, label: 'work', base: 'a'.repeat(40), head, pr: null, dirty: head === null },
  } })
  const onCommit = await previews.preview('/repo', granted, {}, undefined, target('b'.repeat(40)))
  assert.ok(onCommit.token, JSON.stringify(onCommit.problems))
  assert.equal(said(onCommit.problems), 0, 'a review of a commit opens worktrees cut from it')
  const again = await previews.preview('/repo', granted, {}, undefined, undefined, { continues: 'earlier' })
  assert.equal(said(again.problems), 0, 'Run again on that Team does too')
  paths = ['notes.md', 'other.md']
  assert.ok(await previews.redeem(onCommit.token!, '/repo', granted, {}), 'so a file changed there holds up nothing')
  assert.ok(await previews.redeem(again.token!, '/repo', granted, {}, { continues: 'earlier' }))
  // The uncommitted changes themselves are reviewed where they are, and a Team that is not pinned works there.
  assert.equal(said((await previews.preview('/repo', granted, {}, undefined, target(null))).problems), 2)
  pinned = false
  assert.equal(said((await previews.preview('/repo', granted, {}, undefined, undefined, { continues: 'earlier' })).problems), 2)
})

test('Start asks again when a file said as new has since become the new name of a rename', async () => {
  const state = rig()
  state.port.seatProjectProblem = async () => null
  const { dir, git } = await makeRepo()
  await writeFile(join(dir, 'old.md'), 'the same lines\n')
  await git('add', '-A')
  await git('commit', '-q', '-m', 'old')
  await writeFile(join(dir, 'new.md'), 'the same lines\n')
  await git('add', 'new.md')
  state.port.checkoutState = async () => revisionOf(dir)
  const granted = FLOW.replace('author: { kind: agent, uses: writer }', 'author: { kind: agent, uses: writer, grant: edit }')
  const previews = new FlowPreviews(state.port)
  const { token } = await previews.preview('/repo', granted)
  // Git now lists one rename under the name the dry run said; the deletion it did not say is left out too.
  await git('rm', '-q', 'old.md')
  await assert.rejects(previews.redeem(token!, '/repo', granted, {}), (error: Error) => error.message === CHANGED_CHECKOUT)
  // Said as a rename, both names are known: unstaging it leaves out nothing more.
  const again = await previews.preview('/repo', granted)
  await git('reset', '-q')
  assert.ok(await previews.redeem(again.token!, '/repo', granted, {}))
})

// Tester, 2026-12-11: an unchanged Start was refused because the winner's label read differently at redemption.
test('a winner that only reads differently at Start still redeems; the seat itself moving does not', async () => {
  const state = rig()
  const previews = new FlowPreviews(state.port)
  const dry = await previews.preview('/repo', FLOW, {})
  assert.ok(dry.token)
  const base = state.port.previewAgent
  state.port.previewAgent = async (...args) => {
    const plan = await base(...args)
    return { ...plan, candidates: plan.candidates.map(one => ({ ...one, label: `${one.label} · read again` })) }
  }
  assert.ok(await previews.redeem(dry.token!, '/repo', FLOW, {}), 'a relabelled winner redeems')
  const again = await previews.preview('/repo', FLOW, {})
  state.winner = { runtime: 'beta' }
  assert.equal(await previews.redeem(again.token!, '/repo', FLOW, {}), null, 'a moved winner still refuses')
})

const source = `version: 2
name: Archive
inputs:
  scheme: { label: Scheme, default: App }
roles:
  make: { kind: job, job: { plugin: release, kind: archive, input: { scheme: { $ref: inputs.scheme } } } }
  ask: { kind: consent, consent: { plugin: release, action: publish, for: upload, details: { build: { $ref: steps.make.result.build } } } }
  upload: { kind: job, job: { plugin: release, kind: upload, input: { build: { $ref: steps.make.result.build } } } }
seed: { role: make, title: Make }
rules:
  - { on: make, when: { every: [succeeded] }, then: { role: ask, title: Ask } }
  - { on: ask, when: { every: [yes] }, then: { role: upload, title: Upload } }
complete: { upload: [succeeded] }
`
const plugin: PluginInstance = {
  instanceId: pluginInstanceId('release-1'), identity: { id: 'release', name: 'Release', version: '1', source: { kind: 'builtin' } },
  enabled: true, state: { type: 'active' }, revision: 1, permissions: NO_PERMISSIONS, injects: [], provides: [], contributions: [],
  actions: [{ id: 'publish', sentence: 'Publish {build}', undoable: false, audience: 'public', defaultMode: 'ask', fromNowOn: false }],
}
const jobs: JobContribution[] = ['archive', 'upload'].map((name, index) => ({
  kind: 'job', id: contributionId(name), owner: plugin.instanceId, revision: 1, scope: GLOBAL_SCOPE, name, title: name, ...(index ? { flowAction: 'publish' } : {}),
  inputSchema: { type: 'object', properties: { [index ? 'build' : 'scheme']: { type: 'string' } }, required: [index ? 'build' : 'scheme'], additionalProperties: false },
}))
const setup = () => {
  const plugins = new PluginFlows()
  plugins.refresh([plugin], [], jobs)
  const identity = { id: 'folder-1' }
  const reads: string[] = []
  const flowSteps = new FlowStepValidation(plugins, async root => { reads.push(root); return identity.id })
  const previews = new FlowPreviews({
    flowSteps, confine: async () => {}, now: () => 1,
    agents: async () => assert.fail('unexpected roster read'), previewAgent: async () => assert.fail('unexpected seating'),
  })
  return { plugins, identity, reads, flowSteps, previews }
}

test('preview uses only declarations and project reads, leaving ancestor data unresolved', async () => {
  const { previews, reads, flowSteps } = setup()
  const preview = await previews.preview('/repo', source)
  assert.deepEqual(preview.problems, [])
  assert.ok(preview.token)
  assert.deepEqual(preview.seats, [])
  assert.deepEqual(preview.hostSteps?.map(step => [step.role, step.description, step.timeout, step.unresolved]), [
    ['make', 'archive', 3600, []], ['ask', 'Publish ‹build›', 86400, ['steps.make.result.build']], ['upload', 'upload', 3600, ['steps.make.result.build']],
  ])
  assert.deepEqual(preview.hostSteps?.[0]?.input, { scheme: 'App' })
  assert.equal(preview.hostSteps?.[1]?.target, 'upload')
  const filled = await previews.preview('/repo', source.replaceAll('steps.make.result.build', 'inputs.scheme'))
  assert.equal(filled.hostSteps?.[1]?.description, 'Publish “App”')
  const redeemed = await previews.redeem(preview.token, '/repo', source, {})
  assert.ok(redeemed)
  const { document, providers } = redeemed.compiled
  assert.ok(document.format === 'agents')
  const role = document.flow.roles[2]!
  assert.ok(role.kind === 'job')
  await flowSteps.validate('/repo', providers, role, { build: '47' })
  assert.ok(reads.every(root => root === '/repo'))
  await assert.rejects(flowSteps.validate('/other', providers, role, { build: '47' }))
  await assert.rejects(flowSteps.validate('/repo', providers, role, { build: 47 }))
  await assert.rejects(flowSteps.validate('/repo', providers, role, { build: '47', workspaceRoot: '/other' }))
})

test('removed kind, changed action, schema, same-version replacement or changed project invalidate redemption', async () => {
  for (const change of ['kind', 'action', 'schema', 'replacement', 'project']) {
    const { plugins, identity, previews } = setup()
    const { token } = await previews.preview('/repo', source)
    assert.ok(token)
    if (change === 'project') identity.id = 'folder-2'
    else if (change === 'kind') plugins.refresh([plugin], [], jobs.slice(1))
    else if (change === 'action') plugins.refresh([{ ...plugin, actions: [{ ...plugin.actions![0]!, sentence: 'Send {build}' }] }], [], jobs)
    else if (change === 'schema') plugins.refresh([plugin], [], jobs.map(job => ({ ...job, inputSchema: { type: 'object' } })))
    else {
      const instanceId = pluginInstanceId('release-2')
      plugins.refresh([{ ...plugin, instanceId }], [], jobs.map(job => ({ ...job, owner: instanceId })))
    }
    assert.equal(await previews.redeem(token, '/repo', source, {}), null, change)
  }
})

test('invalid static fields and unavailable declarations refuse tokens and describe the affected step', async () => {
  const { plugins, previews } = setup()
  assert.equal((await previews.preview('/repo', source.replace('{ $ref: inputs.scheme }', '42'))).token, null)
  plugins.refresh([plugin], [], jobs.slice(1))
  const preview = await previews.preview('/repo', source)
  assert.equal(preview.token, null)
  assert.equal(preview.hostSteps?.[0]?.available, false)
  assert.match(preview.problems[0]?.text ?? '', /archive/)
})

test('unsupported schema checks fail explicitly even below deferred result references', async () => {
  const { plugins, previews } = setup()
  plugins.refresh([plugin], [], [jobs[0]!, { ...jobs[1]!, inputSchema: { properties: { build: { pattern: '.*' } } } }])
  const preview = await previews.preview('/repo', source)
  assert.equal(preview.token, null)
  assert.match(preview.problems[0]?.text ?? '', /unsupported.*pattern/i)
})

const writerTemplate = 'version: 2\nname: Write\nroles:\n  author: { kind: agent, uses: writer }\nseed: { role: author, title: Write }\nrules: []\n'
const selectedTemplate = (text = writerTemplate) => {
  const root = tempDir('hd-preview-plugin-')
  const plugins = new PluginFlows()
  const catalogue = new FlowCatalog({ plugins, confine: async () => {} })
  const flow = { kind: 'flow' as const, owner: plugin.instanceId, id: contributionId('f'), revision: 1, name: 'archive', scope: GLOBAL_SCOPE, source: text }
  plugins.refresh([plugin], [flow], jobs)
  const pluginSource = { root, id: flow.name, plugin: 'release', contributionId: flow.id, revision: plugins.revision }
  const flowSteps = new FlowStepValidation(plugins, async project => project, catalogue)
  const previews = new FlowPreviews({ ...rig().port, flowSteps })
  const preview = () => previews.preview(root, text, {}, undefined, undefined, { pluginSource })
  return { root, plugins, flow, pluginSource, flowSteps, previews, preview }
}

test('selected plugin source withdrawn before preview is refused even for an agent-only template', async () => {
  const { preview, plugins } = selectedTemplate()
  plugins.refresh([], [], [])
  assert.equal((await preview()).token, null)
})

test('a selected template changes after preview while an identical personal copy stays independent', async () => {
  const { root, plugins, flow, preview, previews } = selectedTemplate()
  const selected = await preview()
  const copy = await previews.preview(root, writerTemplate)
  assert.ok(selected.token)
  assert.ok(copy.token)
  plugins.refresh([plugin], [{ ...flow, source: writerTemplate + '\n' }], jobs)
  assert.equal(await previews.redeem(selected.token, root, writerTemplate, {}), null)
  assert.ok(await previews.redeem(copy.token, root, writerTemplate, {}))
})

test('a selected source is checked at dispatch when a project copy shadows it', async () => {
  const { root, preview, previews, flowSteps } = selectedTemplate(source)
  const selected = await preview()
  assert.ok(selected.token)
  const redeemed = await previews.redeem(selected.token, root, source, {})
  assert.ok(redeemed?.compiled.document.format === 'agents')
  const role = redeemed.compiled.document.flow.roles[0]!
  assert.ok(role.kind === 'job')
  const { mkdir, writeFile } = await import('node:fs/promises')
  await mkdir(join(root, '.harnessdesk/flows'), { recursive: true })
  await writeFile(join(root, '.harnessdesk/flows/archive.yml'), source)
  await assert.rejects(flowSteps.validate(root, redeemed.compiled.providers, role, { scheme: 'App' }))
})

test('preview inputs carry a bounded plugin selection through both preview methods', () => {
  const { root, pluginSource } = selectedTemplate()
  for (const [method, params] of [['flow/preview', { root }], ['authoring/start/preview', { context: { kind: 'project', root } }]] as const) {
    const call = (revision: number) => parseClientMessage({ id: 1, method, params: { ...params, source, vars: {}, pluginSource: { ...pluginSource, revision } } })
    call(1)
    assert.throws(() => call(-1), ValidationError)
  }
})

test('job root inputs must be objects even for permissive schemas', async () => {
  const { plugins, previews, flowSteps } = setup()
  plugins.refresh([plugin], [], jobs.map(job => ({ ...job, inputSchema: {} })))
  const preview = await previews.preview('/repo', source)
  assert.ok(preview.compiled.document.format === 'agents')
  const role = preview.compiled.document.flow.roles[0]!
  assert.ok(role.kind === 'job')
  for (const input of [42, null, [], 'string', true]) {
    const text = source.replace('{ scheme: { $ref: inputs.scheme } }', JSON.stringify(input))
    assert.equal((await previews.preview('/repo', text)).token, null)
    await assert.rejects(flowSteps.validate('/repo', preview.compiled.providers, role, input))
  }
})

test('dispatch rechecks the redeemed provider even after an identical provider restarts', async () => {
  const { plugins, previews, flowSteps } = setup()
  const preview = await previews.preview('/repo', source)
  assert.ok(preview.token)
  const redeemed = await previews.redeem(preview.token, '/repo', source, {})
  assert.ok(redeemed?.compiled.document.format === 'agents')
  const role = redeemed.compiled.document.flow.roles[1]!
  assert.ok(role.kind === 'consent')
  await flowSteps.validate('/repo', redeemed.compiled.providers, role, { build: '47' })
  plugins.refresh([], [], [])
  plugins.refresh([plugin], [], jobs)
  await assert.rejects(flowSteps.validate('/repo', redeemed.compiled.providers, role, { build: '47' }), /changed/)
})

test('array bounds, item types, choices, constants and object keys are enforced at preview', async () => {
  const { plugins, previews } = setup()
  plugins.refresh([plugin], [], [{ ...jobs[0]!, inputSchema: {
    type: 'object', required: ['scheme'], additionalProperties: false,
    properties: { scheme: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'integer', minimum: 1, maximum: 5, enum: [0, 2, 4, 6] } },
      channel: { const: 'test' } },
  } }, jobs[1]!])
  const preview = (fields: string) => previews.preview('/repo', source.replace('scheme: { $ref: inputs.scheme }', fields))
  assert.ok((await preview('scheme: [2, 4], channel: test')).token)
  for (const fields of ['scheme: [2, 4, 2]', 'scheme: []', 'scheme: [0]', 'scheme: [6]', 'scheme: [3]', 'scheme: ["2"]',
    'scheme: [2], channel: public', 'scheme: [2], other: 0', 'channel: test']) {
    assert.equal((await preview(fields)).token, null, fields)
  }
})

test('schema budgets include declaration data and repeated enum, type and required checks', () => {
  for (const schema of [{ enum: Array(9000).fill('a') }, { required: Array(9000).fill('k') },
    { type: Array(9000).fill('object') }, { examples: ['x'.repeat(66000)] }]) {
    assert.throws(() => checkFlowJobSchema(schema, { k: 1 }), /complex|64 KiB/)
  }
  const values = Array.from({ length: 128 }, (_, i) => i)
  for (const [items, value] of [
    [{ enum: values }, 127],
    [{ type: [...Array<string>(128).fill('boolean'), 'object'] }, {}],
    [{ required: Array<string>(128).fill('k') }, { k: 1 }],
    [{ const: values }, values],
  ] as const) {
    assert.throws(() => checkFlowJobSchema({ items }, Array(100).fill(value)), /complex/)
  }
})

test('a true subschema passes deferred descendants to a parent constant until dispatch', async () => {
  const { plugins, previews, flowSteps } = setup()
  const inputSchema = { const: { payload: { id: 1 } }, properties: { payload: true } }
  plugins.refresh([{ ...plugin, actions: [{ ...plugin.actions![0]!, sentence: 'Publish build' }] }], [], [jobs[0]!, { ...jobs[1]!, inputSchema }])
  const text = source.replace('input: { build: { $ref: steps.make.result.build } }', 'input: { payload: { id: { $ref: steps.make.result.build } } }')
  const preview = await previews.preview('/repo', text)
  assert.deepEqual(preview.problems, [])
  assert.ok(preview.token)
  assert.ok(preview.compiled.document.format === 'agents')
  const role = preview.compiled.document.flow.roles[2]!
  assert.ok(role.kind === 'job')
  await flowSteps.validate('/repo', preview.compiled.providers, role, { payload: { id: 1 } })
  await assert.rejects(flowSteps.validate('/repo', preview.compiled.providers, role, { payload: { id: 2 } }), /constant/)
})

test('repeated input expansion refuses preview without returning the oversized payload', async () => {
  const { previews } = setup()
  const text = source.replace('scheme: { $ref: inputs.scheme }', 'scheme: { $ref: inputs.scheme }, extra: { $ref: inputs.scheme }')
  for (const size of [32765, 60000]) {
    const preview = await previews.preview('/repo', text, { scheme: 'x'.repeat(size) })
    assert.equal(preview.token, null)
    assert.match(preview.problems[0]?.text ?? '', /64 KiB/)
    assert.deepEqual(preview.hostSteps?.[0]?.input, { scheme: { $ref: 'inputs.scheme' }, extra: { $ref: 'inputs.scheme' } })
  }
})

test('a fresh provider process with the same first revision cannot inherit a job pin', async () => {
  const first = setup()
  const second = setup()
  const preview = await first.previews.preview('/repo', source)
  const role = preview.compiled.document.flow.roles.find(one => one.id === 'upload')
  assert.ok(role?.kind === 'job')
  await assert.rejects(second.flowSteps.validate('/repo', preview.compiled.providers, role, { build: '47' }), /changed/)
})

test('trigger closure pins a selected Agent template across replacement and withdrawal', async () => {
  const { TriggerClosures } = await import('../src/intake/consent.js')
  const { parseTriggers } = await import('../src/intake/definition.js')
  const definition = parseTriggers('- id: write\n  on: pull-request\n  opens: { flow: archive }\n').definitions[0]!
  const text = 'version: 2\nname: Write\nroles:\n  author: { kind: agent, uses: writer }\nseed: { role: author, title: Write }\nrules: []\n'
  const { root, plugins, flow, previews } = selectedTemplate(text)
  const catalogue = new FlowCatalog({ plugins, confine: async () => {} })
  const closures = new TriggerClosures({
    flowSource: (project, id) => catalogue.resolve(project, id),
    preview: (project, source, againRole, pluginSource) => previews.freeze(project, source, { unattended: true, againRole, pluginSource }),
  })
  const original = await closures.freeze(root, definition)
  assert.equal(original.preview?.compiled.pluginSource?.plugin, 'release')
  plugins.refresh([plugin], [{ ...flow, revision: 2 }], jobs)
  assert.notEqual((await closures.freeze(root, definition)).digest, original.digest)
  const { mkdir, writeFile } = await import('node:fs/promises')
  await mkdir(join(root, '.harnessdesk/flows'), { recursive: true })
  await writeFile(join(root, '.harnessdesk/flows/archive.yml'), text)
  const copy = await closures.freeze(root, definition)
  plugins.refresh([], [], [])
  assert.equal((await closures.freeze(root, definition)).digest, copy.digest)
  assert.equal(copy.preview?.compiled.pluginSource, undefined)
})

test('a guarded Flow job cannot skip its provider’s action or borrow another action', async () => {
  const { plugins, previews } = setup()
  const other = { ...plugin.actions![0]!, id: 'testing', fromNowOn: true, defaultMode: 'act' as const, audience: 'private' as const }
  plugins.refresh([{ ...plugin, actions: [{ ...plugin.actions![0]!, defaultMode: 'off' }, other] }], [], jobs)
  for (const text of [
    source.replace(/^  ask:.*\n/m, '').replace(/^  - \{ on: ask.*\n/m, '').replace('role: ask', 'role: upload'),
    source.replace('action: publish', 'action: testing'),
  ]) {
    const preview = await previews.preview('/repo', text)
    assert.equal(preview.token, null)
    assert.match(preview.problems.map(item => item.text).join(' '), /consent.*publish/i)
  }
})

test('consent cannot cover an unguarded job, including after a provider changes its declaration', async () => {
  const { plugins, previews, flowSteps } = setup()
  const preview = await previews.preview('/repo', source)
  assert.ok(preview.token)
  const role = preview.compiled.document.flow.roles.find(item => item.id === 'upload')
  assert.ok(role?.kind === 'job')
  const unguarded = jobs.map(({ flowAction: _action, ...job }) => job)
  plugins.refresh([plugin], [], unguarded)
  await assert.rejects(flowSteps.validate('/repo', preview.compiled.providers, role, { build: '42' }), /changed/)
  const next = await previews.preview('/repo', source)
  assert.equal(next.token, null)
  assert.match(next.problems.map(item => item.text).join(' '), /does not guard/i)
})

test('consent preview refuses a headline for a different build and fills it from job input alone', async () => {
  const { previews } = setup()
  const text = source.replace('{ $ref: steps.make.result.build }', '"1.0"').replace('{ $ref: steps.make.result.build }', '"9.9"')
  const conflict = await previews.preview('/repo', text)
  assert.equal(conflict.token, null)
  assert.match(conflict.problems.map(item => item.text).join(' '), /build.*job input/i)
  const target = await previews.preview('/repo', text.replace('details: { build: "1.0" }', 'details: {}'))
  assert.ok(target.token, JSON.stringify(target.problems))
  assert.equal(target.hostSteps?.[1]?.description, 'Publish “9.9”')
})

test('consent preview defers build equality when either side comes from an earlier job', async () => {
  const { previews } = setup()
  const ref = '{ $ref: steps.make.result.build }'
  for (const field of ['details', 'input']) {
    const text = source.replace(`${field}: { build: ${ref} }`, `${field}: { build: "9.9" }`)
    const preview = await previews.preview('/repo', text)
    assert.ok(preview.token, JSON.stringify(preview.problems))
    assert.deepEqual(preview.hostSteps?.[1]?.unresolved, ['steps.make.result.build'])
  }
})

test('consent preview refuses a detail still to come against a job input that is an object', async () => {
  const { previews } = setup()
  const ref = '{ $ref: steps.make.result.build }'
  const text = source
    .replace(`details: { build: ${ref} }`, `details: { build: ${ref}, metadata: ${ref} }`)
    .replace(`input: { build: ${ref} }`, `input: { build: ${ref}, metadata: { channel: "stable" } }`)
  assert.notEqual(text, source)
  const preview = await previews.preview('/repo', text)
  assert.equal(preview.token, null)
  assert.match(JSON.stringify(preview.problems), /Consent detail “metadata” conflicts with the job input/)
})

const sitters = 'version: 2\nname: Write\nroles:\n  author: { kind: agent, uses: writer, count: 2, isolate: true, grant: edit }\nseed: { role: author, title: Write }\nrules: []\n'
const chosen = { author: [{ runtime: 'beta', model: 'small', effort: 'high' }, { runtime: 'alpha' }] }

test('who sits on a plugin Flow is a Run option: the pinned text is unchanged and the token covers the choice', async () => {
  const { root, previews, pluginSource } = selectedTemplate(sitters)
  const choose = () => previews.preview(root, sitters, {}, undefined, undefined, { pluginSource, seats: chosen })
  const preview = await choose()
  assert.deepEqual(preview.problems, [])
  assert.ok(preview.token)
  assert.deepEqual(preview.compiled.bindings.map(one => one.seats), [[chosen.author[0]], [chosen.author[1]]])
  assert.deepEqual(preview.compiled.pluginSource, pluginSource)
  const role = preview.compiled.document.format === 'agents' ? preview.compiled.document.flow.roles[0] : undefined
  assert.deepEqual(role?.kind === 'agent' && role.seats, [], 'the plugin’s steps are as shipped')
  assert.equal(await previews.redeem(preview.token, root, sitters, {}), null, 'a start that drops the choice')
  assert.equal(await previews.redeem((await choose()).token!, root, sitters, {}, { seats: { author: [{ runtime: 'alpha' }, { runtime: 'alpha' }] } }), null, 'another choice')
  const redeemed = await previews.redeem((await choose()).token!, root, sitters, {}, { seats: chosen })
  assert.deepEqual(redeemed?.overrides, chosen)
  assert.deepEqual(redeemed?.compiled.bindings, preview.compiled.bindings)
})

test('a plugin Flow’s seat choice cannot change how many sit, its text, or a step that is not an agent’s', async () => {
  const { root, previews, pluginSource } = selectedTemplate(sitters)
  const preview = (seats: Parameters<FlowPreviews['preview']>[5], text = sitters) => previews.preview(root, text, {}, undefined, undefined, { pluginSource, ...seats })
  const one = 'version: 2\nname: Write\nroles:\n  author: { kind: agent, uses: writer, grant: read }\nseed: { role: author, title: Write }\nrules: []\n'
  const single = selectedTemplate(one)
  const two = await single.previews.preview(single.root, one, {}, undefined, undefined, { pluginSource: single.pluginSource, seats: chosen })
  assert.equal(two.token, null)
  assert.match(two.problems.map(problem => problem.text).join(' '), /step "author" has 1 seat/)
  assert.equal((await preview({ seats: { nobody: [{ runtime: 'alpha' }] } })).token, null)
  assert.equal((await preview({ seats: chosen }, sitters.replace('title: Write', 'title: Other'))).token, null)
})

test('a plugin Flow’s preview warns when a seat may not use the plugin’s tools, and still starts', async () => {
  const installed = (id: string, name: string): PluginInstance => ({ ...plugin, instanceId: pluginInstanceId(`${id}-1`),
    identity: { id, name, source: { kind: 'local', path: '/somewhere' } }, permissions: { ...NO_PERMISSIONS, shell: true } })
  const paper = installed('release', 'Paper Exchange')
  const other = installed('other', 'Other Kit')
  const tools = [{ name: 'publish_paper', plugin: paper }, { name: 'render_page', plugin: other }, { name: 'search', plugin: installed('words', 'Words') }]
  const state = rig()
  state.port.installedTools = () => tools
  const agentOnly = selectedTemplate()
  const previews = new FlowPreviews({ ...state.port, flowSteps: agentOnly.flowSteps })
  const ask = (text: string, pluginSource?: typeof agentOnly.pluginSource) => previews.preview(agentOnly.root, text, {}, undefined, undefined, pluginSource ? { pluginSource } : {})
  const warnings = (preview: Awaited<ReturnType<typeof ask>>) => preview.problems.filter(one => one.level === 'warning').map(one => one.text)
  const own = await ask(writerTemplate, agentOnly.pluginSource)
  assert.ok(own.token, 'a warning, never a block')
  assert.deepEqual(warnings(own), ['Paper Exchange can run programs on this computer, so a seat that may only edit cannot use it.'])
  assert.deepEqual(warnings(await ask(writerTemplate)), [], 'a project Flow is not warned')

  const naming = 'version: 2\nname: Write\nroles:\n  author: { kind: agent, uses: writer }\nseed: { role: author, title: "search the notes, then use render_page" }\nrules: []\n'
  const named = selectedTemplate(naming)
  const second = new FlowPreviews({ ...state.port, flowSteps: named.flowSteps })
  assert.deepEqual(warnings(await second.preview(named.root, naming, {}, undefined, undefined, { pluginSource: named.pluginSource })), [
    'Paper Exchange can run programs on this computer, so a seat that may only edit cannot use it.',
    'Other Kit can run programs on this computer, so a seat that may only edit cannot use it.',
  ])

  state.port.previewAgent = async ({ id }) => ({ id, from: 'prefer', winner: 0, blocked: null, ceiling: { level: 'merge', hold: 'asked' },
    candidates: [{ seat: { runtime: 'alpha' }, label: 'Alpha', runtimeName: 'Alpha', state: 'taken', reason: null, fix: null }] })
  const third = new FlowPreviews({ ...state.port, flowSteps: agentOnly.flowSteps })
  assert.deepEqual(warnings(await third.preview(agentOnly.root, writerTemplate, {}, undefined, undefined, { pluginSource: agentOnly.pluginSource })), [])
})
