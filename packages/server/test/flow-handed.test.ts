import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { AgentEntry } from '@harnessdesk/protocol'

import { compileFlowPolicy, parseFlowPolicy } from '../src/flow-policy.js'
import { checksBeforeAnyWriter, rolesAtPredecessor, writerRole } from '../src/flow-handed.js'

const agent = (id: string): AgentEntry => ({
  id, origin: 'project', path: `.harnessdesk/agents/${id}/AGENT.md`, digest: `${id}-digest`, shadows: [], problems: [],
  definition: {
    id, name: id, ceiling: 'edit', ceilingFrom: 'ceiling', answers: ['done'], produces: ['diff'], skills: [], mcp: [],
    prefer: [{ runtime: 'fixture' }], brief: `${id} brief`,
  },
})

const compiled = (source: string, agents: readonly AgentEntry[]) => {
  const parsed = parseFlowPolicy(source)
  assert.ok(parsed.document, JSON.stringify(parsed.problems))
  const result = compileFlowPolicy(parsed.document!, agents)
  assert.deepEqual(result.problems, [])
  return result
}

test('a role reached through one lane and one named predecessor is marked as may', () => {
  const flow = compiled(`
version: 2
name: Mixed predecessor routes
roles:
  start: { kind: person, outcomes: [one, many] }
  one: { kind: agent, uses: one, isolate: true, grant: edit }
  many: { kind: agent, uses: many, count: 2, isolate: true, grant: edit }
  target: { kind: agent, uses: target, grant: read }
seed: { role: start, title: Start }
rules:
  - { id: start-one, on: start, when: { any: [one] }, then: { role: one, title: One } }
  - { id: start-many, on: start, when: { any: [many] }, then: { role: many, title: Many } }
  - { id: one-target, on: one, when: { every: [done] }, then: { role: target, title: Target } }
  - { id: many-target, on: many, when: { every: [done] }, then: { role: target, title: Target } }
`, [agent('one'), agent('many'), agent('target')])

  assert.equal(rolesAtPredecessor(flow).get('target'), 'may')
})

test('a role whose every rule hands one apart writer keeps the unconditional marker', () => {
  const flow = compiled(`
version: 2
name: All predecessor routes
roles:
  start: { kind: person, outcomes: [one, other] }
  one: { kind: agent, uses: one, isolate: true, grant: edit }
  other: { kind: agent, uses: other, isolate: true, grant: edit }
  target: { kind: agent, uses: target, grant: read }
seed: { role: start, title: Start }
rules:
  - { id: start-one, on: start, when: { any: [one] }, then: { role: one, title: One } }
  - { id: start-other, on: start, when: { any: [other] }, then: { role: other, title: Other } }
  - { id: one-target, on: one, when: { every: [done] }, then: { role: target, title: Target } }
  - { id: other-target, on: other, when: { every: [done] }, then: { role: target, title: Target } }
`, [agent('one'), agent('other'), agent('target')])

  assert.equal(rolesAtPredecessor(flow).get('target'), 'always')
})

test('a trigger again round is a shared-checkout way into its role', () => {
  const flow = compiled(`
version: 2
name: Trigger again predecessor route
roles:
  writer: { kind: agent, uses: writer, isolate: true, grant: edit }
  target: { kind: agent, uses: target, grant: read }
seed: { role: writer, title: Write }
rules:
  - { id: writer-target, on: writer, when: { every: [done] }, then: { role: target, title: Target } }
`, [agent('writer'), agent('target')])

  assert.equal(rolesAtPredecessor(flow, 'target').get('target'), 'may')
})

test('a mixed upstream role keeps its downstream route conditional', () => {
  const flow = compiled(`
version: 2
name: Mixed upstream route
roles:
  start: { kind: person, outcomes: [shared, isolated] }
  writer: { kind: agent, uses: writer, isolate: true, grant: edit }
  upstream: { kind: agent, uses: upstream, grant: edit }
  target: { kind: agent, uses: target, grant: read }
seed: { role: start, title: Start }
rules:
  - { id: start-shared, on: start, when: { any: [shared] }, then: { role: upstream, title: Shared } }
  - { id: start-isolated, on: start, when: { any: [isolated] }, then: { role: writer, title: Isolated } }
  - { id: writer-upstream, on: writer, when: { every: [done] }, then: { role: upstream, title: Isolated } }
  - { id: upstream-target, on: upstream, when: { every: [done] }, then: { role: target, title: Target } }
`, [agent('writer'), agent('upstream'), agent('target')])

  assert.equal(rolesAtPredecessor(flow).get('upstream'), 'may')
  assert.equal(rolesAtPredecessor(flow).get('target'), 'may')
})

// ------------------------------------------------------------------ a check with no writer before it

const reviewing = (id: string): AgentEntry => ({ ...agent(id), definition: { ...agent(id).definition!, answers: ['approve', 'request-changes'], produces: ['review'] } })
const CHECK = '  verify: { kind: check, run: "pnpm test", exits: { "0": pass }, otherwise: fail, timeout: 30 }'
const flowWith = (roles: string[], seed: string, rules: string[]): string => ['', 'version: 2', 'name: Routes to a check', 'roles:', ...roles, `seed: { role: ${seed}, title: Start }`, 'rules:', ...rules, ''].join('\n')
const bare = (source: string, agents: readonly AgentEntry[]): readonly string[] => {
  const flow = compiled(source, agents)
  assert.equal(flow.document.format, 'agents')
  return flow.document.format === 'agents' ? checksBeforeAnyWriter(flow.document.flow, writerRole(flow)) : []
}

test('a check is found bare when some route reaches it with no writer before it, by the run’s own test of a writer', () => {
  const writer = '  writer: { kind: agent, uses: writer, isolate: true, grant: edit }'
  const reader = (id: string) => `  ${id}: { kind: agent, uses: ${id}, isolate: true, grant: read }`
  const to = (from: string, role: string, word = 'done') => `  - { id: ${from}-${role}, on: ${from}, when: { any: [${word}] }, then: { role: ${role}, title: Next } }`
  // A writer, then the check: the check runs on that writer's work.
  assert.deepEqual(bare(flowWith([writer, CHECK], 'writer', [to('writer', 'verify')]), [agent('writer')]), [])
  // A reader, then the check: nothing was written for it to run on.
  assert.deepEqual(bare(flowWith([reader('scout'), CHECK], 'scout', [to('scout', 'verify')]), [agent('scout')]), ['verify'])
  // A reader first is no trouble while every check follows a writer.
  assert.deepEqual(bare(flowWith([reader('scout'), writer, CHECK], 'scout', [to('scout', 'writer'), to('writer', 'verify')]), [agent('scout'), agent('writer')]), [])
  // A reader, the check, and only then the writer.
  assert.deepEqual(bare(flowWith([reader('scout'), CHECK, writer], 'scout', [to('scout', 'verify'), to('verify', 'writer', 'pass')]), [agent('scout'), agent('writer')]), ['verify'])
  // May write by its grant, and its agent only reviews: no writer to the run, so none to the check.
  assert.deepEqual(bare(flowWith([writer, CHECK], 'writer', [to('writer', 'verify', 'approve')]), [reviewing('writer')]), ['verify'])
  // Two routes to the check, and one of them has no writer on it.
  assert.deepEqual(bare(flowWith([reader('scout'), writer, CHECK], 'scout', [to('scout', 'writer'), to('writer', 'verify'), `  - { id: straight, on: scout, when: { any: [skip] }, then: { role: verify, title: Next } }`]),
    [{ ...agent('scout'), definition: { ...agent('scout').definition!, answers: ['done', 'skip'] } }, agent('writer')]), ['verify'])
  // A loop back to the writer does not hide it, and the check itself as the first step has nothing before it.
  assert.deepEqual(bare(flowWith([writer, CHECK, reader('reviewer')], 'writer', [to('writer', 'verify'), to('verify', 'reviewer', 'pass'), to('reviewer', 'writer', 'request-changes')]), [agent('writer'), reviewing('reviewer')]), [])
  assert.deepEqual(bare(flowWith([CHECK, writer], 'verify', [to('verify', 'writer', 'pass')]), [agent('writer')]), ['verify'])
  // A Flow with no check has none to find, whoever starts it.
  assert.deepEqual(bare(flowWith([reader('reviewer'), '  referee: { kind: person, outcomes: [merged] }'], 'reviewer', [to('reviewer', 'referee', 'approve')]), [reviewing('reviewer')]), [])
})
