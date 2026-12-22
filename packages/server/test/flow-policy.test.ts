import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { AgentEntry } from '@harnessdesk/protocol'

import { compileFlowPolicy, parseFlowPolicy, resolveCheckGuard, serializeFlowPolicy } from '../src/flow-policy.js'

const agent = (id: string, ceiling: 'read' | 'edit' | 'publish' | 'merge' = 'edit'): AgentEntry => ({
  id,
  origin: 'project',
  path: `.harnessdesk/agents/${id}/AGENT.md`,
  digest: `${id}-digest`,
  shadows: [],
  problems: [],
  definition: {
    id,
    name: id,
    ceiling,
    ceilingFrom: 'ceiling',
    answers: ['done'],
    produces: [],
    skills: [],
    mcp: [],
    prefer: [{ runtime: 'fixture' }],
    brief: `${id} brief`,
  },
})

test('a remote base round-trips, with the remote default or an explicit branch', () => {
  for (const base of ['{ remote: origin }', '{ remote: upstream, branch: release/next }']) {
    const parsed = parseFlowPolicy(`${source('    kind: agent\n    uses: writer')}\nbase: ${base}\n`)
    assert.equal(parsed.document?.format, 'agents', JSON.stringify(parsed.problems))
    if (parsed.document?.format !== 'agents') return
    const policy = parsed.document.flow
    assert.deepEqual(policy.base, base.includes('upstream')
      ? { remote: 'upstream', branch: 'release/next' } : { remote: 'origin' })
    const again = parseFlowPolicy(serializeFlowPolicy(policy))
    assert.equal(again.document?.format, 'agents')
    if (again.document?.format === 'agents') assert.deepEqual(again.document.flow.base, policy.base)
  }
})

test('malformed remote bases are refused at their own fields', () => {
  for (const [base, at] of [
    ['origin/main', 'base'], ['null', 'base'], ['{}', 'base.remote'],
    ['{ remote: 3 }', 'base.remote'], ['{ remote: "" }', 'base.remote'],
    ['{ remote: "-origin" }', 'base.remote'], ['{ remote: "https://example.com/repo" }', 'base.remote'],
    ['{ remote: origin, branch: "" }', 'base.branch'], ['{ remote: origin, branch: 3 }', 'base.branch'],
    ['{ remote: origin, fetch: false }', 'base.fetch'],
  ] as const) {
    const parsed = parseFlowPolicy(`${source('    kind: agent\n    uses: writer')}\nbase: ${base}\n`)
    assert.equal(parsed.document, null, base)
    assert.ok(parsed.problems.some((one) => one.level === 'error' && one.at === at), `${base}: ${JSON.stringify(parsed.problems)}`)
  }
})

test('hostile remote names and branch options are refused before compilation', async (t) => {
  const cases = [
    ...['--upload-pack=evil', 'origin:refs/heads/main', '*', 'HEAD^', 'main@{1}', '/tmp/repo', './repo', '../repo', 'ext::evil', 'file:///tmp/repo']
      .map((remote) => [`{ remote: ${JSON.stringify(remote)} }`, 'base.remote']),
    ['{ remote: origin, branch: "--upload-pack=evil" }', 'base.branch'],
  ]
  for (const [base, at] of cases) await t.test(base!, () => {
    const parsed = parseFlowPolicy(`${source('    kind: agent\n    uses: writer')}\nbase: ${base}\n`)
    assert.equal(parsed.document, null, base!)
    assert.ok(parsed.problems.some((one) => one.level === 'error' && one.at === at))
  })
})

test('a remote base gives concurrent writers their own lanes even without isolate', () => {
  const parsed = parseFlowPolicy(`${source('    kind: agent\n    uses: writer\n    count: 2\n    grant: edit')}\nbase: { remote: origin }\n`)
  assert.ok(parsed.document, JSON.stringify(parsed.problems))
  const compiled = compileFlowPolicy(parsed.document!, [agent('writer')])
  assert.deepEqual(compiled.problems.filter((one) => one.level === 'error'), [])
})

const source = (role: string) => `
version: 2
name: Policy
roles:
  worker:
${role}
  person:
    kind: person
    outcomes: [done]
seed: { role: worker, title: Work }
rules:
  - { id: handoff, on: worker, when: { every: done }, then: { role: person, title: Review } }
`

const errors = (text: string): readonly string[] => parseFlowPolicy(text).problems.map((one) => `${one.at}: ${one.text}`)

test('a person step can explicitly choose a revision without an outgoing review guard', () => {
  for (const review of [true, false]) {
    const text = source('    kind: agent\n    uses: writer').replace('    outcomes: [done]', `    outcomes: [done]\n    review: ${review}`)
    const parsed = parseFlowPolicy(text)
    assert.equal(parsed.document?.format, 'agents', JSON.stringify(parsed.problems))
    if (parsed.document?.format !== 'agents') return
    assert.deepEqual(parsed.document.flow.roles.find(role => role.id === 'person'), { id: 'person', kind: 'person', outcomes: ['done'], review })
    const reread = parseFlowPolicy(serializeFlowPolicy(parsed.document.flow)).document
    assert.equal(reread?.format, 'agents')
    if (reread?.format === 'agents') assert.deepEqual(reread.flow.roles, parsed.document.flow.roles)
  }
  assert.ok(errors(source('    kind: agent\n    uses: writer').replace('    outcomes: [done]', '    outcomes: [done]\n    review: yes')).some(one => one.includes('roles.person.review')))
})

test('a short summary is optional, validated and survives rendering', () => {
  const plain = source('    kind: agent\n    uses: writer')
  const parsed = parseFlowPolicy(`${plain}\nsummary: One writes, another reads.\n`)
  assert.ok(parsed.document?.format === 'agents', JSON.stringify(parsed.problems))
  assert.equal(parsed.document.flow.summary, 'One writes, another reads.')
  const again = parseFlowPolicy(serializeFlowPolicy(parsed.document.flow))
  assert.ok(again.document?.format === 'agents')
  assert.equal(again.document.flow.summary, parsed.document.flow.summary)
  const absent = parseFlowPolicy(plain)
  assert.ok(absent.document?.format === 'agents')
  assert.equal(absent.document.flow.summary, undefined)
  for (const value of ['42', '[]', 'null', '""', JSON.stringify('x'.repeat(241)), JSON.stringify('Two\nlines')]) {
    const bad = parseFlowPolicy(`${plain}\nsummary: ${value}\n`)
    assert.equal(bad.document, null, value)
    assert.ok(bad.problems.some(one => one.at === 'summary'), value)
  }
})

test('check onRequest is an explicit boolean preserved in flat and nested declarations and on save', () => {
  for (const field of ['', ', onRequest: true', ', onRequest: false']) {
    for (const nested of [false, true]) {
      const command = `run: "pnpm test"${field}`
      const parsed = parseFlowPolicy(source(`    kind: check\n    ${nested ? `check: { ${command} }` : command.replace(', ', '\n    ')}`))
      assert.ok(parsed.document, JSON.stringify(parsed.problems))
      assert.equal(parsed.document.format, 'agents')
      if (parsed.document.format !== 'agents') continue
      const expected = { run: 'pnpm test', timeout: 900, exits: { 0: 'pass' }, otherwise: 'fail', ...(field ? { onRequest: field.includes('true') } : {}) }
      const role = parsed.document.flow.roles[0]!
      assert.deepEqual(role.kind === 'check' ? role.check : null, expected)
      const saved = parseFlowPolicy(serializeFlowPolicy(parsed.document.flow)).document
      assert.ok(saved?.format === 'agents')
      const again = saved.flow.roles[0]!
      assert.deepEqual(again.kind === 'check' ? again.check : null, expected)
    }
  }
})

test('non-boolean onRequest and mixed flat/nested check fields refuse', () => {
  for (const value of ['"true"', '"false"', '1', 'null', '[]', '{}']) {
    for (const nested of [false, true]) {
      const fields = nested ? `check: { run: "pnpm test", onRequest: ${value} }` : `run: "pnpm test"\n    onRequest: ${value}`
      const parsed = parseFlowPolicy(source(`    kind: check\n    ${fields}`))
      assert.equal(parsed.document, null, value)
      assert.ok(parsed.problems.some((one) => one.at === `roles.worker${nested ? '.check' : ''}.onRequest` && /boolean/.test(one.text)), JSON.stringify(parsed.problems))
    }
  }
  assert.ok(errors(source('    kind: check\n    onRequest: true\n    check: { run: "pnpm test" }')).some((one) => /not both/.test(one)))
})

test('specialisation and diversity have one card per list entry', () => {
  const specialisation = parseFlowPolicy(source('    kind: agent\n    uses: [writer, reviewer, tester]'))
  assert.equal(specialisation.document?.format, 'agents')
  const compiled = compileFlowPolicy(specialisation.document!, [agent('writer'), agent('reviewer'), agent('tester')])
  assert.deepEqual(compiled.bindings.map((binding) => [binding.agent.id, binding.seats.length]), [
    ['writer', 0], ['reviewer', 0], ['tester', 0],
  ])

  const diversity = parseFlowPolicy(source('    kind: agent\n    uses: writer\n    seats: [fixture=first, fixture=second]'))
  const diverse = compileFlowPolicy(diversity.document!, [agent('writer')])
  assert.deepEqual(diverse.bindings.map((binding) => [binding.agent.id, binding.seats[0]?.model]), [
    ['writer', 'first'], ['writer', 'second'],
  ])

  const repeated = parseFlowPolicy(source('    kind: agent\n    uses: writer\n    count: 3'))
  assert.equal(compileFlowPolicy(repeated.document!, [agent('writer')]).bindings.length, 3)
})

test('cross products and contradictory counts refuse', () => {
  assert.ok(errors(source('    kind: agent\n    uses: [writer, reviewer]\n    seats: [fixture=one, fixture=two]')).some((one) => /Choose a list/.test(one)))
  assert.ok(errors(source('    kind: agent\n    uses: [writer, reviewer]\n    count: 1')).some((one) => /Count must match/.test(one)))
  assert.ok(errors(source('    kind: agent\n    uses: writer\n    count: 0')).some((one) => /must be a whole/i.test(one)))
  assert.ok(errors(source('    kind: agent\n    uses: writer\n    count: 1.5')).some((one) => /must be a whole/i.test(one)))
})

test('seats need an Agent, and count keeps its 1–32 bound', () => {
  const seatsOnly = errors(source('    kind: agent\n    seats: [fixture=one]'))
  assert.ok(seatsOnly.some((one) => /needs uses: to name an Agent/.test(one)), seatsOnly.join('\n'))

  const countOutOfRange = errors(source('    kind: agent\n    uses: writer\n    count: 33'))
  assert.ok(countOutOfRange.some((one) => /whole number from 1 to 32/.test(one)), countOutOfRange.join('\n'))
})

test('generation detection never chooses a permission by precedence', () => {
  for (const fields of [
    '    kind: agent\n    uses: writer\n    permission: publish',
    '    kind: agent\n    seat: fixture\n    grant: edit',
  ]) {
    const found = errors(source(fields))
    assert.ok(found.some((one) => /mixes old and new fields/.test(one)), found.join('\n'))
  }
  const mixedRoles = parseFlowPolicy(`
name: Mixed
roles:
  new:
    kind: agent
    uses: writer
  old:
    kind: agent
    seat: fixture
    permission: publish
seed: { role: new, title: Work }
`)
  assert.ok(mixedRoles.problems.some((one) => /mixes old and new Agent roles/.test(one.text)))
})

test('merge grant requires evidence on every entry', () => {
  const merge = source('    kind: agent\n    uses: writer\n    grant: merge')
  assert.ok(errors(merge).some((one) => /merge step needs fresh evidence/.test(one)))
  const guarded = merge
    .replace('seed: { role: worker, title: Work }', 'seed: { role: person, title: Start }')
    .replace('when: { every: done }', 'when: { evidence: [{ check: verify }] }')
  assert.equal(errors(guarded).filter((one) => /merge step needs fresh evidence/.test(one)).length, 0)
})

test('Agent lookup keeps a broken nearer shadow', () => {
  const parsed = parseFlowPolicy(source('    kind: agent\n    uses: writer'))
  const broken = { ...agent('writer'), definition: null, digest: null, problems: [{ level: 'error' as const, at: 'file', text: 'broken project Agent' }] }
  const compiled = compileFlowPolicy(parsed.document!, [broken, agent('writer')])
  assert.equal(compiled.bindings.length, 0)
  assert.ok(compiled.problems.some((one) => /broken project Agent/.test(one.text)))
})

test('hostile YAML stops before Agent lookup', () => {
  const parsed = parseFlowPolicy('version: 2\nname: Bad\nroles: &roles {}\nseed: { role: worker, title: Work }')
  assert.equal(parsed.document, null)
  assert.ok(parsed.problems.some((one) => one.at === 'line 3'))
})

test('serialized policy round-trips without interpreting input text', () => {
  const parsed = parseFlowPolicy(`
version: 2
name: "A {{literal}} policy"
inputs:
  task: { label: "Task", default: "use {{literal}}\\nand punctuation: []" }
roles:
  worker:
    kind: agent
    uses: writer
  person:
    kind: person
    outcomes: [done]
seed: { role: worker, title: "{{task}}" }
rules:
  - id: handoff
    on: worker
    when: { every: done, evidence: [{ check: verify }] }
    then: { role: person, title: "Review {{task}}" }
`)
  assert.equal(parsed.document?.format, 'agents')
  const reread = parseFlowPolicy(serializeFlowPolicy(parsed.document!.flow))
  assert.equal(reread.document?.format, 'agents')
  assert.deepEqual(reread.document!.flow.inputs, parsed.document!.flow.inputs)
  assert.deepEqual(reread.document!.flow.rules, parsed.document!.flow.rules)
})

test('v2 checks keep the ordinary pass-at-zero default and reject mixed forms', () => {
  const parsed = parseFlowPolicy(`
version: 2
name: Check
roles:
  verify:
    kind: check
    run: pnpm test
  person:
    kind: person
    outcomes: [done]
seed: { role: verify, title: Verify }
`)
  assert.equal(parsed.document?.format, 'agents')
  const check = parsed.document!.flow.roles.find((role) => role.kind === 'check')
  assert.deepEqual(check?.kind === 'check' ? check.check : null, {
    run: 'pnpm test', timeout: 900, exits: { 0: 'pass' }, otherwise: 'fail',
  })
  const mixed = parseFlowPolicy(`
version: 2
name: Check
roles:
  verify:
    kind: check
    check: { run: pnpm test }
    run: pnpm lint
seed: { role: verify, title: Verify }
`)
  assert.ok(mixed.problems.some((one) => /nested check or flat check/.test(one.text)))
  const unknown = parseFlowPolicy(`
version: 2
name: Check
roles:
  verify:
    kind: check
    check: { run: pnpm test, messages: leaked }
seed: { role: verify, title: Verify }
`)
  assert.ok(unknown.problems.some((one) => /messages.*not read here/.test(one.text)))
})

test('independence names a preceding Agent path and rules use every possible Agent answer', () => {
  const parsed = parseFlowPolicy(`
version: 2
name: Independent
roles:
  writer:
    kind: agent
    uses: writer
  judge:
    kind: agent
    uses: [judge, alternate]
    independentOf: [writer]
  person:
    kind: person
seed: { role: judge, title: Judge }
rules:
  - { on: judge, when: { every: approve }, then: { role: person, title: Decide } }
`)
  assert.ok(parsed.problems.some((one) => /no predecessor path/.test(one.text)))

  const connected = parseFlowPolicy(`
version: 2
name: Independent
roles:
  writer:
    kind: agent
    uses: writer
  judge:
    kind: agent
    uses: [judge, alternate]
    independentOf: [writer]
  person:
    kind: person
seed: { role: writer, title: Write }
rules:
  - { on: writer, then: { role: judge, title: Judge } }
  - { on: judge, when: { every: approve }, then: { role: person, title: Decide } }
`)
  const compiled = compileFlowPolicy(connected.document!, [
    agent('writer'), { ...agent('judge'), definition: { ...agent('judge').definition!, answers: ['approve'] } },
    { ...agent('alternate'), definition: { ...agent('alternate').definition!, answers: ['request-changes'] } },
  ])
  assert.ok(compiled.problems.some((one) => /alternate never answers "approve"/.test(one.text)))
})

test('hostile v2 source is refused before a policy can compile', () => {
  const manyRules = Array.from({ length: 257 }, (_value, index) =>
    `  - { id: r${index}, on: worker, then: { role: person, title: Next } }`,
  ).join('\n')
  const base = `
version: 2
name: Boundaries
roles:
  worker:
    kind: agent
    uses: writer
  person:
    kind: person
seed: { role: worker, title: Work }
rules:
${manyRules}
`
  assert.ok(parseFlowPolicy(base).problems.some((one) => /at most 256 rules/.test(one.text)))
  assert.ok(parseFlowPolicy(base.replace('rules:', 'messages: nope\nrules:')).problems.some((one) => /not read here/.test(one.text)))
  assert.ok(parseFlowPolicy(base.replace('    uses: writer', '    uses: writer\n    count: 33')).problems.some((one) => /whole number from 1 to 32/.test(one.text)))
  assert.ok(parseFlowPolicy('version: 2\nname: Broken\nroles: &roles {}').problems.some((one) => one.at === 'line 3'))
  assert.ok(parseFlowPolicy(`version: 2\nname: ${'x'.repeat(256 * 1024)}\nroles: {}`).problems.some((one) => /256 KiB/.test(one.text)))
})

test('policy collections reject non-text members instead of dropping them', () => {
  const collections: readonly (readonly [string, string])[] = [
    ['uses: [writer, 3]', 'roles.person.uses[1]'],
    ['independentOf: [writer, false]', 'roles.person.independentOf[1]'],
    ['outcomes: [done, 3]', 'roles.person.outcomes[1]'],
  ]
  for (const [field, at] of collections) {
    const body = field.startsWith('outcomes')
      ? `    kind: person\n    ${field}`
      : `    kind: agent\n    ${field}`
    const text = source(`    kind: agent\n    uses: writer`).replace('  person:\n    kind: person\n    outcomes: [done]', `  person:\n${body}`)
    const parsed = parseFlowPolicy(text)
    assert.equal(parsed.document, null, field)
    assert.ok(parsed.problems.some((problem) => problem.at === at), field)
  }
  const rule = parseFlowPolicy(source('    kind: agent\n    uses: writer').replace('when: { every: done }', 'when: { every: [done, 3], any: [done, false] }'))
  assert.equal(rule.document, null)
  assert.ok(rule.problems.some((problem) => problem.at === 'rules[0].when.every[1]'))
  assert.ok(rule.problems.some((problem) => problem.at === 'rules[0].when.any[1]'))
  const files = parseFlowPolicy(source('    kind: agent\n    uses: writer').replace('then: { role: person, title: Review }', 'then: { role: person, title: Review, files: [safe, 3] }'))
  assert.equal(files.document, null)
  assert.ok(files.problems.some((problem) => problem.at === 'rules[0].then.files[1]'))
})

test('legacy parsing preserves old meanings and names the compatibility exception', () => {
  const legacy = parseFlowPolicy(`
name: Old
roles:
  writer:
    kind: agent
    seat: fixture=writer
    permission: read
    outcomes: [published]
  verify:
    kind: check
    check: { run: pnpm test, exits: { 0: pass }, otherwise: fail }
seed: { role: writer, title: Write }
`)
  assert.equal(legacy.document?.format, 'legacy')
  assert.equal(legacy.document?.flow.roles.find((role) => role.id === 'writer')?.permission, 'read')
  assert.ok(legacy.problems.some((one) => one.text === 'This flow uses the old format'))
  assert.ok(legacy.problems.some((one) => one.text === 'Old read permission allows editing and committing.'))
})

test('rules must be a list: a scalar, a map or null is a parse error, never an empty list', () => {
  const base = source('    kind: agent\n    uses: writer')
  const rules = '  - { id: handoff, on: worker, when: { every: done }, then: { role: person, title: Review } }\n'
  for (const [label, value] of [['scalar', ' handoff'], ['map', '\n  handoff: { on: worker, then: { role: person, title: Review } }'], ['null', ' null'], ['empty', '']] as const) {
    const parsed = parseFlowPolicy(base.replace(`rules:\n${rules}`, `rules:${value}\n`))
    assert.ok(parsed.problems.some((one) => one.level === 'error' && one.at === 'rules' && /list of rules/.test(one.text)), `${label}: ${JSON.stringify(parsed.problems)}`)
  }
  // An absent collection is still simply no rules.
  const absent = parseFlowPolicy(base.replace(`rules:\n${rules}`, ''))
  assert.equal(absent.problems.filter((one) => one.at === 'rules').length, 0)
  assert.deepEqual(absent.document?.format === 'agents' ? absent.document.flow.rules : null, [])
})

test('when.evidence must be a list: a scalar, a map or null is a parse error, never an empty guard', () => {
  for (const [label, value] of [['scalar', 'verify'], ['map', '{ check: verify }'], ['null', 'null']] as const) {
    const parsed = parseFlowPolicy(source('    kind: agent\n    uses: writer').replace('when: { every: done }', `when: { every: done, evidence: ${value} }`))
    assert.ok(parsed.problems.some((one) => one.level === 'error' && one.at === 'rules[0].when.evidence' && /list of guards/.test(one.text)), `${label}: ${JSON.stringify(parsed.problems)}`)
  }
  const listed = parseFlowPolicy(source('    kind: agent\n    uses: writer').replace('when: { every: done }', 'when: { every: done, evidence: [{ check: verify }] }'))
  assert.equal(listed.problems.filter((one) => one.level === 'error').length, 0)
})

/*
 * #1094: a `check:` evidence guard is matched against the observed fact's
 * own `run` — the literal command a check role ran — never a role's id. A
 * rule naming the role, which reads naturally, could never match. Compiling
 * the flow now reads a value equal to a check role's own id as that role's
 * command, and refuses a name that names neither a role, a command, nor (of
 * the caller passes them) a project's own declared checks.
 */
test('a check: evidence guard reads a check role’s own id as its command, and refuses a name nothing runs', () => {
  const guardedFlow = (value: string) => `
version: 2
name: Guarded
roles:
  worker: { kind: agent, uses: writer }
  gate: { kind: check, run: "node --test" }
  person: { kind: person, outcomes: [done] }
seed: { role: worker, title: Work }
rules:
  - { id: check, on: worker, when: { every: done }, then: { role: gate, title: Verify } }
  - { id: ship, on: gate, when: { evidence: [{ check: ${value} }] }, then: { role: person, title: Ship } }
`
  const policyOf = (text: string) => {
    const parsed = parseFlowPolicy(text)
    if (parsed.document?.format !== 'agents') throw new Error('expected the current format')
    return parsed.document
  }

  const byRoleId = policyOf(guardedFlow('gate'))
  assert.deepEqual(compileFlowPolicy(byRoleId, [agent('writer')]).problems, [], 'the role’s own id names its own command')
  assert.equal(resolveCheckGuard(byRoleId.flow, 'gate'), 'node --test')

  const byCommand = policyOf(guardedFlow('"node --test"'))
  assert.deepEqual(compileFlowPolicy(byCommand, [agent('writer')]).problems, [], 'the literal command still matches directly')
  assert.equal(resolveCheckGuard(byCommand.flow, 'node --test'), 'node --test', 'a value that is already a command passes through unchanged')

  const byUnknownName = parseFlowPolicy(guardedFlow('nonexistent'))
  const problems = compileFlowPolicy(byUnknownName.document!, [agent('writer')]).problems
  assert.ok(
    problems.some((one) => one.level === 'error' && one.at === 'rules[1].when.evidence' && /waits for a check called "nonexistent".*name a check role or its command/.test(one.text)),
    JSON.stringify(problems),
  )

  // A project's own declared check (.harnessdesk/checks.yml), passed in by the caller, is a legitimate name too.
  const withProjectCheck = compileFlowPolicy(byUnknownName.document!, [agent('writer')], ['nonexistent'])
  assert.deepEqual(withProjectCheck.problems, [], 'a name the flow does not run may still be a project’s own declared check')
})

// ------------------------------------------------------------- findings (phase 7)
/*
 * Named addition for the findings ledger: a flow's budget. YAML spells the
 * second key `without-progress`; each is a whole number from 1 to 100; a file
 * that names none keeps no budget in its document — a run started from it
 * freezes the default — and a save writes the budget out explicitly.
 */
test('budget spelling and strict bounds', () => {
  const withBudget = (budget: string) => `${source('    kind: agent\n    uses: writer')}${budget}\n`
  const parsed = parseFlowPolicy(withBudget('budget: { rounds: 5, without-progress: 4 }'))
  assert.equal(parsed.document?.format, 'agents')
  assert.deepEqual(parsed.document!.format === 'agents' ? parsed.document!.flow.budget : null, { rounds: 5, withoutProgress: 4 })
  // Absent: the document says nothing, so a run saved before budgets existed still reads as it was written.
  const plain = parseFlowPolicy(source('    kind: agent\n    uses: writer'))
  assert.equal(plain.document!.format === 'agents' && 'budget' in plain.document!.flow, false)
  // Saved, the budget is written out — the file's own, or the default.
  const saved = serializeFlowPolicy(parsed.document!.format === 'agents' ? parsed.document!.flow : (null as never))
  assert.match(saved, /budget: \{ rounds: 5, without-progress: 4 \}/)
  const defaulted = serializeFlowPolicy(plain.document!.format === 'agents' ? plain.document!.flow : (null as never))
  assert.match(defaulted, /budget: \{ rounds: 3, without-progress: 2 \}/)
  const reread = parseFlowPolicy(defaulted)
  assert.deepEqual(reread.document!.format === 'agents' ? reread.document!.flow.budget : null, { rounds: 3, withoutProgress: 2 })
  // Each bad value is refused at its own key.
  for (const [budget, at] of [
    ['budget: { rounds: 0, without-progress: 2 }', 'budget.rounds'],
    ['budget: { rounds: 1.5, without-progress: 2 }', 'budget.rounds'],
    ['budget: { rounds: 101, without-progress: 2 }', 'budget.rounds'],
    ['budget: { rounds: "3", without-progress: 2 }', 'budget.rounds'],
    ['budget: { rounds: 3, without-progress: 0 }', 'budget.without-progress'],
    ['budget: { rounds: 3, without-progress: 101 }', 'budget.without-progress'],
    ['budget: { rounds: 3, withoutProgress: 2 }', 'budget.withoutProgress'],
    ['budget: { rounds: 3 }', 'budget.without-progress'],
    ['budget: 3', 'budget'],
  ] as const) {
    const refused = errors(withBudget(budget))
    assert.ok(refused.some((one) => one.startsWith(`${at}:`)), `${budget} → ${refused.join(' | ')}`)
    assert.equal(parseFlowPolicy(withBudget(budget)).document, null)
  }
})

test('layout survives without changing compilation', () => {
  const layout = '\nlayout: { frontDoor: { order: 1, contexts: [branch] }, positions: { worker: { x: 12.5, y: -4 } }, foreign: { keep: [1, "two"] } }\n'
  const plain = parseFlowPolicy(source('    kind: agent\n    uses: writer'))
  const laid = parseFlowPolicy(source('    kind: agent\n    uses: writer') + layout)
  assert.equal(laid.document?.format, 'agents')
  const compiledPlain = compileFlowPolicy(plain.document!, [agent('writer')])
  const compiledLaid = compileFlowPolicy(laid.document!, [agent('writer')])
  assert.deepEqual(compiledLaid.bindings, compiledPlain.bindings)
  assert.deepEqual(compiledLaid.problems, compiledPlain.problems)
  const policy = laid.document!.format === 'agents' ? laid.document!.flow : null
  assert.deepEqual(policy?.layout, { frontDoor: { order: 1, contexts: ['branch'] }, positions: { worker: { x: 12.5, y: -4 } }, foreign: { keep: [1, 'two'] } })
  // The reserved subtree comes back whole, foreign siblings included, and still compiles the same.
  const again = parseFlowPolicy(serializeFlowPolicy(policy!))
  assert.deepEqual(again.document!.format === 'agents' ? again.document!.flow.layout : null, policy?.layout)
  assert.deepEqual(compileFlowPolicy(again.document!, [agent('writer')]).bindings, compiledPlain.bindings)
  assert.deepEqual(
    { ...(again.document!.flow as object), layout: undefined },
    { ...(plain.document!.flow as object), layout: undefined, budget: { rounds: 3, withoutProgress: 2 } },
  )
})

test('an Agent role\'s ask parses, writes back identically, and each bound is its own problem', () => {
  const roleOf = (parsed: ReturnType<typeof parseFlowPolicy>) =>
    parsed.document?.format === 'agents' ? parsed.document.flow.roles.find((one) => one.id === 'worker') : undefined
  for (const [extra, expected] of [
    ['', undefined],
    ['\n    ask: { seats: [fake], times: 2 }', { seats: [{ runtime: 'fake' }], times: 2 }],
    ['\n    ask:\n      seats: [fake, fake-two=m1/high]\n      times: 20\n      timeoutSeconds: 900', { seats: [{ runtime: 'fake' }, { runtime: 'fake-two', model: 'm1', effort: 'high' }], times: 20, timeoutSeconds: 900 }],
    ['\n    ask: { seats: [{ runtime: fake, model: "m: odd" }], times: 1, timeoutSeconds: 30 }', { seats: [{ runtime: 'fake', model: 'm: odd' }], times: 1, timeoutSeconds: 30 }],
  ] as const) {
    const parsed = parseFlowPolicy(source(`    kind: agent\n    uses: writer${extra}`))
    assert.deepEqual(parsed.problems.filter((one) => one.level === 'error'), [], extra)
    const worker = roleOf(parsed)
    assert.deepEqual(worker?.kind === 'agent' ? JSON.parse(JSON.stringify(worker.ask ?? null)) : 'missing', expected ?? null, extra)
    const written = serializeFlowPolicy(parsed.document!.flow as import('@harnessdesk/protocol').FlowPolicy)
    const reread = parseFlowPolicy(written)
    assert.deepEqual(roleOf(reread), worker, written)
    // Written back identically: a second write is byte-for-byte the first.
    assert.equal(serializeFlowPolicy(reread.document!.flow as import('@harnessdesk/protocol').FlowPolicy), written)
  }
  const refused: [string, string][] = [
    ['ask: { seats: [fake], times: 0 }', 'roles.worker.ask.times'],
    ['ask: { seats: [fake], times: 21 }', 'roles.worker.ask.times'],
    ['ask: { seats: [fake], times: 1.5 }', 'roles.worker.ask.times'],
    ['ask: { seats: [fake] }', 'roles.worker.ask.times'],
    ['ask: { seats: [fake], times: 1, timeoutSeconds: 29 }', 'roles.worker.ask.timeoutSeconds'],
    ['ask: { seats: [fake], times: 1, timeoutSeconds: 901 }', 'roles.worker.ask.timeoutSeconds'],
    ['ask: { seats: [], times: 1 }', 'roles.worker.ask.seats'],
    ['ask: { times: 1 }', 'roles.worker.ask.seats'],
    ['ask: { seats: [a, b, c, d, e], times: 1 }', 'roles.worker.ask.seats'],
    ['ask: { seats: ["=broken"], times: 1 }', 'roles.worker.ask.seats[0]'],
    ['ask: { seats: [fake], times: 1, depth: 2 }', 'roles.worker.ask.depth'],
    ['ask: fake', 'roles.worker.ask'],
  ]
  for (const [bad, at] of refused) {
    const found = errors(source(`    kind: agent\n    uses: writer\n    ${bad}`))
    assert.ok(found.some((one) => one.startsWith(`${at}:`)), `${bad} → ${found.join(' | ')}`)
  }
  // Only an Agent role asks.
  const person = errors(source('    kind: agent\n    uses: writer').replace('    outcomes: [done]', '    outcomes: [done]\n    ask: { seats: [fake], times: 1 }'))
  assert.ok(person.some((one) => one.startsWith('roles.person.ask:')), person.join(' | '))
})

test('blindness is a boolean Agent-role policy', () => {
  const role = (extra: string) => parseFlowPolicy(source(`    kind: agent\n    uses: writer${extra}`))
  const blindOf = (parsed: ReturnType<typeof parseFlowPolicy>) =>
    parsed.document?.format === 'agents' ? parsed.document.flow.roles.find((one) => one.id === 'worker') : undefined
  for (const [extra, expected] of [['', undefined], ['\n    blind: true', true], ['\n    blind: false', false]] as const) {
    const parsed = role(extra)
    const worker = blindOf(parsed)
    assert.equal(worker?.kind === 'agent' ? worker.blind : 'missing', expected)
    const reread = parseFlowPolicy(serializeFlowPolicy(parsed.document!.flow as import('@harnessdesk/protocol').FlowPolicy))
    const back = blindOf(reread)
    assert.equal(back?.kind === 'agent' ? back.blind : 'missing', expected)
  }
  for (const bad of ['\n    blind: "false"', '\n    blind: yes', '\n    blind: 0', '\n    blind: [true]']) {
    assert.ok(errors(source(`    kind: agent\n    uses: writer${bad}`)).some((one) => one.startsWith('roles.worker.blind:')), bad)
  }
  const check = errors(source('    kind: agent\n    uses: writer').replace('  person:\n    kind: person\n', '  person:\n    kind: person\n    blind: false\n'))
  assert.ok(check.some((one) => one.startsWith('roles.person.blind:')), check.join(' | '))
  const checkRole = errors(`
version: 2
name: Checked
roles:
  verify: { kind: check, run: "pnpm test", blind: true }
seed: { role: verify, title: Verify }
`)
  assert.ok(checkRole.some((one) => one.startsWith('roles.verify.blind:')), checkRole.join(' | '))
})

test('a round of several cards takes its files from an agreed split, never one shared list (#1015)', () => {
  // Judged when compiled — the dry run and the start — so a saved run's own source still parses.
  const errors = (text: string): readonly string[] => {
    const parsed = parseFlowPolicy(text)
    assert.deepEqual(parsed.problems, [], 'the text itself parses')
    return compileFlowPolicy(parsed.document!, [agent('writer')]).problems.map((one) => `${one.at}: ${one.text}`)
  }
  const flow = (then: string, seed = '{ role: contract, title: Agree }') => `
version: 2
name: Pair
roles:
  contract: { kind: agent, uses: writer }
  dev: { kind: agent, uses: writer, count: 2, isolate: true }
  person: { kind: person, outcomes: [done] }
seed: ${seed}
rules:
  - { id: build, on: contract, when: { every: done }, then: ${then} }
`
  assert.deepEqual(errors(flow('{ role: dev, title: Build, files: [src/**] }')), [
    'rules[0].then.files: all 2 cards of "dev" would own the same paths, and two cards whose paths overlap are never both worked — give each card its own part with split: naming the role that agrees it',
  ])
  assert.deepEqual(errors(flow('{ role: dev, title: Build, split: contract, files: [src/**] }')), [
    'rules[0].then.split: a round takes its files from files or from split, not both',
  ])
  assert.deepEqual(errors(flow('{ role: dev, title: Build, split: person }')), [
    'rules[0].then.split: "person" is not an Agent role, so it cannot agree a split',
  ])
  assert.deepEqual(errors(flow('{ role: dev, title: Build, split: dev }')), [
    'rules[0].then.split: "dev" never finishes before this rule, so no split of its would be recorded yet',
  ])
  assert.deepEqual(errors(flow('{ role: dev, title: Build }', '{ role: contract, title: Agree, split: dev }')), [
    'seed.split: the seed opens the first round, so no round before it can have agreed a split',
  ])
  // One card may own one list, and a split reads back exactly as written.
  assert.deepEqual(errors(flow('{ role: person, title: Check, files: [src/**] }')), [])
  const parsed = parseFlowPolicy(flow('{ role: dev, title: Build, split: contract }'))
  assert.deepEqual(parsed.problems, [])
  const again = parseFlowPolicy(serializeFlowPolicy(parsed.document!.format === 'agents' ? parsed.document!.flow : (null as never)))
  assert.equal(again.document?.format === 'agents' ? again.document.flow.rules[0]!.then.split : null, 'contract')
})


test('successful end declarations survive parsing and serialization (#1548)', () => {
  const parsed = parseFlowPolicy(`${source('    kind: check\n    run: "true"\n    exits: { 0: done }\n    otherwise: failed')}\ncomplete: { worker: [done], person: [done] }\n`)
  assert.equal(parsed.document?.format, 'agents', JSON.stringify(parsed.problems))
  if (parsed.document?.format !== 'agents') return
  const again = parseFlowPolicy(serializeFlowPolicy(parsed.document.flow))
  assert.equal(again.document?.format, 'agents')
  if (again.document?.format === 'agents') assert.deepEqual(again.document.flow.complete, parsed.document.flow.complete)
})

test('malformed successful ends and unknown roles or outcomes are refused (#1548)', () => {
  for (const complete of ['null', '[]', '{ missing: [done] }', '{ worker: [] }', '{ worker: [unknown] }', '{ worker: [3] }', '{ worker: done }']) {
    const parsed = parseFlowPolicy(`${source('    kind: person\n    outcomes: [done]')}\ncomplete: ${complete}\n`)
    assert.equal(parsed.document, null, complete)
    assert.ok(parsed.problems.some(one => one.at.startsWith('complete')), JSON.stringify(parsed.problems))
  }
})

test('an Agent must declare every successful end word when the Flow compiles (#1548)', () => {
 const parsed=parseFlowPolicy(`${source('    kind: agent\n    uses: writer')}\ncomplete: { worker: [unknown] }\n`)
 assert.ok(parsed.document,JSON.stringify(parsed.problems))
 const compiled=compileFlowPolicy(parsed.document!,[agent('writer')])
 assert.ok(compiled.problems.some(one=>one.at==='complete.worker' && one.text.includes('never answers')))
})

test('a rule may ask whether the finished round left findings open, and the word round-trips', () => {
  const text = source('    kind: agent\n    uses: writer').replace('when: { every: done }', 'when: { every: done, findings: open }')
  const parsed = parseFlowPolicy(text)
  assert.equal(parsed.document?.format, 'agents', JSON.stringify(parsed.problems))
  if (parsed.document?.format !== 'agents') return
  assert.deepEqual(parsed.document.flow.rules[0]!.when, { every: ['done'], findings: 'open' })
  const again = parseFlowPolicy(serializeFlowPolicy(parsed.document.flow))
  assert.equal(again.document?.format, 'agents')
  if (again.document?.format === 'agents') assert.deepEqual(again.document.flow.rules[0]!.when, { every: ['done'], findings: 'open' })
  const alone = parseFlowPolicy(source('    kind: agent\n    uses: writer').replace('when: { every: done }', 'when: { findings: open }'))
  assert.equal(alone.document?.format === 'agents' && alone.document.flow.rules[0]!.when?.findings, 'open', 'it can stand without an answer word')
})

test('the findings condition names only open', () => {
  assert.ok(errors(source('    kind: agent\n    uses: writer').replace('when: { every: done }', 'when: { every: done, findings: closed }'))
    .some((one) => /when\.findings: findings is "open"/.test(one)))
})

const pluginFlow = `version: 2
budget: { rounds: 8, without-progress: 4 }
inputs:
  scheme: { label: Scheme, default: App }
  build: Build
  brief: { label: Brief, default: "" }
roles:
  archive: { kind: job, job: { plugin: release, kind: archive, input: { scheme: { $ref: inputs.scheme }, build: { $ref: inputs.build } } } }
  approve_upload: { kind: consent, consent: { plugin: release, action: publish, for: upload, details: { build: { $ref: inputs.build } } } }
  upload: { kind: job, job: { plugin: release, kind: upload, input: { archive: { $ref: steps.archive.result.archive }, build: { $ref: inputs.build } } } }
  notes: { kind: agent, uses: writer }
seed: { role: archive, title: Archive }
rules:
  - { on: archive, when: { every: [succeeded] }, then: { role: approve_upload, title: Approve } }
  - { on: approve_upload, when: { every: [yes] }, then: { role: upload, title: Upload } }
  - { on: upload, when: { every: [succeeded] }, then: { role: notes, title: Notes } }
complete: { notes: [committed] }
`

test('plugin roles round-trip through YAML and the authoring wire without seats', async () => {
  const parsed = parseFlowPolicy(pluginFlow)
  assert.ok(parsed.document?.format === 'agents', JSON.stringify(parsed.problems))
  const policy = parsed.document.flow
  const [job, consent] = policy.roles
  assert.ok(job?.kind === 'job' && consent?.kind === 'consent')
  assert.equal(job.job.timeout, 3600)
  assert.equal(consent.consent.timeout, 86400)
  assert.deepEqual(parseFlowPolicy(serializeFlowPolicy(policy)).document, parsed.document)
  const { parseClientMessage } = await import('@harnessdesk/protocol')
  const render = (roles: unknown) => parseClientMessage({ id: 1, method: 'authoring/shape/render', params: { policy: { ...policy, roles } } })
  assert.doesNotThrow(() => render(policy.roles))
  assert.throws(() => render([{ ...job, seats: [] }]))
})

test('plugin role declarations, references and consent edges fail closed at their fields', () => {
  for (const [before, after, at] of [
    ['version: 2', 'version: 1', 'version'],
    ['kind: job,', 'kind: job, seats: [],', 'roles.archive.seats'],
    ['kind: archive,', 'kind: archive, timeout: 1209601,', 'roles.archive.job.timeout'],
    ['inputs.scheme', 'inputs.missing', 'roles.archive.job.input.scheme'],
    ['inputs.scheme', 'steps.upload.result.name', 'roles.archive.job.input.scheme'],
    ['result.archive', 'result.constructor', 'roles.upload.job.input.archive'],
    ['plugin: release, action', 'plugin: other, action', 'roles.approve_upload.consent.for'],
    ['when: { every: [yes] }, ', '', 'rules[1].when'],
    ['[yes]', '[no]', 'rules[1].when'],
    ['[succeeded]', '[cancelled]', 'rules[0].when'],
    ['role: notes, title: Notes', 'role: archive, title: Again', 'roles.upload.job.input.archive'],
  ] as const) {
    const parsed = parseFlowPolicy(pluginFlow.replace(before, after))
    assert.equal(parsed.document, null, after)
    assert.ok(parsed.problems.some(p => p.at === at), JSON.stringify(parsed.problems))
  }
})

test('host step hard stops cannot follow a fallback rule or complete implicitly', async () => {
  const { followOf } = await import('@harnessdesk/protocol')
  const parsed = parseFlowPolicy(pluginFlow)
  assert.ok(parsed.document?.format === 'agents')
  const policy = parsed.document.flow
  for (const [role, outcome] of [['approve_upload', 'no'], ['approve_upload', 'expired'], ['upload', 'cancelled']] as const) {
    const rules = [{ id: 'fallback', on: role, then: policy.seed }]
    assert.deepEqual(followOf({ ...policy, rules }, role, [outcome]), { kind: 'none', ruled: true })
  }
})

test('omitted consent details default to an empty map', () => {
  const parsed = parseFlowPolicy(pluginFlow.replace(', details: { build: { $ref: inputs.build } }', ''))
  assert.ok(parsed.document?.format === 'agents', JSON.stringify(parsed.problems))
  const consent = parsed.document.flow.roles[1]
  assert.ok(consent?.kind === 'consent')
  assert.deepEqual(consent.consent.details, {})
})

test('a job may route failure only to an Agent and interruption always stops', async () => {
  const { followOf } = await import('@harnessdesk/protocol')
  const parsed = parseFlowPolicy(pluginFlow.replace('on: upload, when: { every: [succeeded]', 'on: upload, when: { every: [failed]'))
  assert.ok(parsed.document?.format === 'agents', JSON.stringify(parsed.problems))
  assert.equal(followOf(parsed.document.flow, 'upload', ['failed']).kind, 'opens')
  assert.deepEqual(followOf({ ...parsed.document.flow, rules: [{ id: 'fallback', on: 'upload', then: parsed.document.flow.seed }] },
    'upload', ['interrupted']), { kind: 'none', ruled: true })
  for (const outcome of ['failed', 'interrupted']) {
    assert.equal(parseFlowPolicy(pluginFlow.replace('[succeeded]', `[${outcome}]`)).document, null)
  }
})

test('a result reference requires a successful producer on all paths through later Agents', () => {
  for (const outcomes of ['failed', 'succeeded, failed']) {
    const source = pluginFlow.replace('  notes:', '  diagnose: { kind: agent, uses: writer }\n  notes:')
      .replace('[succeeded] }, then: { role: approve_upload', `[${outcomes}] }, then: { role: diagnose, title: Diagnose } }
  - { on: diagnose, then: { role: approve_upload`)
    const parsed = parseFlowPolicy(source)
    assert.equal(parsed.document, null)
    assert.ok(parsed.problems.some(p => p.at === 'roles.upload.job.input.archive'), JSON.stringify(parsed.problems))
  }
})

test('host JSON numbers and control strings retain their types and values through YAML', () => {
  const parsed = parseFlowPolicy(pluginFlow)
  assert.ok(parsed.document?.format === 'agents')
  const policy = parsed.document.flow
  const input = { values: [0.0000001, Number.MIN_VALUE, Number.MAX_VALUE, -1.5e40, '\b\f\u0000\u001f', '\\b\\u0000'] }
  const roles = policy.roles.map(role => role.kind === 'job' && role.id === 'archive' ? { ...role, job: { ...role.job, input } } : role)
  const again = parseFlowPolicy(serializeFlowPolicy({ ...policy, roles }))
  assert.ok(again.document?.format === 'agents', JSON.stringify(again.problems))
  assert.deepEqual(again.document.flow.roles, roles)
})

test('input names job and consent keep existing YAML string escapes', () => {
  const parsed = parseFlowPolicy(pluginFlow.replace('  build: Build', String.raw`  build: Build
  job: { default: "C:\build" }
  consent: { default: "C:\files" }`))
  assert.ok(parsed.document?.format === 'agents')
  assert.equal(parsed.document.flow.inputs.find(input => input.id === 'job')?.default, 'C:\\build')
  assert.equal(parsed.document.flow.inputs.find(input => input.id === 'consent')?.default, 'C:\\files')
})

test('inline and block job declarations read exponential values as numbers', () => {
  for (const archive of [
    '  archive: { kind: job, job: { plugin: release, kind: archive, input: 1e-7 } }',
    '  archive:\n    kind: job\n    job:\n      plugin: release\n      kind: archive\n      input: 1e-7',
  ]) {
    const parsed = parseFlowPolicy(pluginFlow.replace(/^  archive: .*$/m, archive))
    assert.ok(parsed.document?.format === 'agents', JSON.stringify(parsed.problems))
    const role = parsed.document.flow.roles[0]
    assert.ok(role?.kind === 'job')
    assert.equal(role.job.input, 1e-7)
  }
})
