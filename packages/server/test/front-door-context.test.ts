import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { parseClientMessage, ValidationError, type AgentEntry, type SeatPlan } from '@harnessdesk/protocol'

import { factsKey, hostContextPort, previewStart, resolveContext, type FrontDoorPort } from '../src/authoring/start.js'
import { listBranches } from '../src/git-ops.js'
import { REVIEW_OWN_GOAL } from '../src/flow-execution.js'
import { parseFlowPolicy } from '../src/flow-policy.js'
import { CHANGED_PREVIEW, FlowPreviews } from '../src/flow-preview.js'
import { builtinFlowRoot } from '../src/host.js'
import { projectCheckCommand } from '../src/authoring/project-check.js'
import { flowMethods, startGoal } from '../src/methods/flows.js'
import { authoringMethods } from '../src/methods/authoring.js'
import type { HostContext } from '../src/methods/context.js'
import { tempDir } from './scratch.js'

const run = promisify(execFile)
const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (await run('git', ['-C', cwd, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', ...args])).stdout.trim()

const repository = async (): Promise<string> => {
  const root = tempDir('hd-front-door-repo-')
  await git(root, 'init', '-q', '-b', 'main')
  await writeFile(join(root, 'app.txt'), 'one\n')
  await git(root, 'add', 'app.txt')
  await git(root, 'commit', '-q', '-m', 'one')
  await git(root, 'branch', 'feature')
  return root
}

const reviewer: AgentEntry = {
  id: 'reviewer', origin: 'project', path: '.harnessdesk/agents/reviewer/AGENT.md', digest: 'reviewer-digest', shadows: [], problems: [],
  definition: { id: 'reviewer', name: 'Reviewer', description: null, ceiling: 'read', ceilingFrom: 'ceiling', answers: ['done'], produces: [], skills: [], mcp: [], prefer: [{ runtime: 'holds' }], brief: 'Review.' },
}

const heldPlan = (agent: string): SeatPlan => ({
  id: agent, from: 'prefer', winner: 0, blocked: null, ceiling: { level: 'read', hold: 'held' },
  candidates: [{ seat: { runtime: 'holds' }, label: 'holds', runtimeName: 'Holds', state: 'taken', reason: null, fix: null }],
})

const shape = (binding: 'head' | 'base' | 'branch' | 'pr', contexts: string) => [
  'version: 2',
  'name: Branch review',
  'inputs:',
  '  subject: { label: What to review }',
  'roles:',
  '  reviewer: { kind: agent, uses: [reviewer], grant: read }',
  'seed: { role: reviewer, title: "Review {{subject}}" }',
  `layout: { frontDoor: { contexts: [${contexts}], bindings: [{ input: subject, value: ${binding} }] } }`,
  '',
].join('\n')

type Gh = (args: readonly string[], cwd: string) => Promise<{ stdout: string; exitCode: number }>

test('an unpinned project can review a host-observed origin explicitly without earning merge authority', async () => {
  const root = await repository(), head = await git(root, 'rev-parse', 'HEAD'), calls: readonly string[][] = []
  const gh: Gh = async (args) => { (calls as string[][]).push([...args]); return { stdout: JSON.stringify({ number: 7, state: 'OPEN', headRefOid: head, baseRefOid: head, headRefName: 'feature', baseRefName: 'main', url: 'https://github.com/acme/widgets/pull/7' }), exitCode: 0 } }
  const context = (hostContextPort as any)(gh, async () => null, async () => 'acme/widgets')
  const facts = await resolveContext(context, { kind: 'pull-request', root, number: 7 })
  assert.ok(calls[0]!.includes('--repo') && calls[0]!.includes('github.com/acme/widgets'))
  assert.equal(facts.head, head)
  assert.equal((facts as any).reviewBound, false)
})

const frontDoor = (gh: Gh = async () => ({ stdout: '', exitCode: 1 }), confine: (root: string) => Promise<void> = async () => {}) => {
  const context = hostContextPort(gh, async () => 'acme/widgets')
  const previews = new FlowPreviews({
    confine,
    agents: async () => [reviewer],
    previewAgent: async ({ id: agent }) => heldPlan(agent),
    resolveTarget: async (start) => factsKey(await resolveContext(context, start)),
    now: () => Date.now(),
  })
  const port: FrontDoorPort = {
    confine,
    context,
    previews,
    goal: async () => { throw new Error('no Goals here') },
    canDispatch: () => ({ ok: true }),
    reserved: () => false,
  }
  const started: unknown[] = []
  const ctx = {
    workspaces: { admitTeamProject: async () => {} },
    flowPreviews: previews,
    flows: { startGoal: async (request: unknown) => { started.push(request); return { id: 'run-1' } } },
  } as unknown as HostContext
  return { port, ctx, started }
}

test('project check suggestions follow an unambiguous lockfile and preserve Bun script semantics', async () => {
  for (const [file, command] of [['pnpm-lock.yaml', 'pnpm test'], ['yarn.lock', 'yarn test'], ['bun.lock', 'bun run test'], ['bun.lockb', 'bun run test'], ['package-lock.json', 'npm test'], ['npm-shrinkwrap.json', 'npm test']] as const) {
    const root = tempDir('hd-project-check-lock-')
    await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node check.mjs' } }))
    await writeFile(join(root, file), '')
    assert.equal(await projectCheckCommand(root), command)
  }
})

test('missing, unreadable, undeclared and ambiguous project tests earn no suggestion', async () => {
  const root = tempDir('hd-project-check-unreadable-')
  assert.equal(await projectCheckCommand(root), null)
  for (const content of ['{', 'null', JSON.stringify({ scripts: { lint: 'true' } }), JSON.stringify({ scripts: { test: '   ' } }), JSON.stringify({ packageManager: 'other@1', scripts: { test: 'true' } })]) {
    await writeFile(join(root, 'package.json'), content)
    assert.equal(await projectCheckCommand(root), null)
  }
  await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'true' } }))
  assert.equal(await projectCheckCommand(root), 'npm test', 'a package with no manager declaration uses the package script runner')
  await writeFile(join(root, 'pnpm-lock.yaml'), '')
  await writeFile(join(root, 'yarn.lock'), '')
  assert.equal(await projectCheckCommand(root), null, 'conflicting managers need a person to choose')
  await writeFile(join(root, 'package.json'), JSON.stringify({ packageManager: 'pnpm@10.0.0', scripts: { test: 'true' } }))
  assert.equal(await projectCheckCommand(root), 'pnpm test', 'an explicit manager takes precedence over leftover lockfiles')
  const other = tempDir('hd-project-check-symlink-')
  await symlink(join(root, 'package.json'), join(other, 'package.json'))
  assert.equal(await projectCheckCommand(other), null, 'a suggestion reads the selected project’s own manifest')
})

for (const manager of ['npm', 'pnpm', 'yarn', 'bun']) {
  test(`the project preview suggests the declared test through ${manager}, without running it`, async () => {
    const root = tempDir('hd-front-door-project-check-')
    await writeFile(join(root, 'package.json'), JSON.stringify({ packageManager: `${manager}@1.0.0`, scripts: { test: 'exit 99' } }))
    const { port } = frontDoor()
    const preview = await previewStart(port, { context: { kind: 'project', root }, source: 'version: 2\nname: Read\nroles:\n  reviewer: { kind: agent, uses: [reviewer], grant: read }\nseed: { role: reviewer, title: Read }\n', vars: {} })
    assert.equal(preview.projectCheckCommand, manager === 'bun' ? 'bun run test' : `${manager} test`)
    assert.deepEqual(preview.flow.commands, [], 'reading the suggestion does not add or run a check')
  })
}

test('moved branch invalidates preview', async () => {
  const root = await repository()
  const first = await git(root, 'rev-parse', 'feature')
  const { port, ctx, started } = frontDoor()
  const source = shape('head', 'branch')
  const preview = await previewStart(port, { context: { kind: 'branch', root, branch: 'feature' }, source, vars: {} })
  assert.ok(preview.flow.token, JSON.stringify(preview.flow.problems))
  assert.deepEqual(preview.vars, { subject: first })
  assert.equal(preview.target.head, first)
  assert.equal(preview.target.independence, 'unknown', 'no author Seat is known for a branch someone else wrote')
  // The branch moves between the dry run and Start.
  await git(root, 'checkout', '-q', 'feature')
  await writeFile(join(root, 'app.txt'), 'two\n')
  await git(root, 'commit', '-q', '-am', 'two')
  await assert.rejects(
    flowMethods['flow/start-goal'](ctx, { root, source, token: preview.flow.token!, sentence: preview.sentence, vars: preview.vars }),
    new RegExp(CHANGED_PREVIEW.replace(/[.]/g, '\\.')),
  )
  assert.deepEqual(started, [], 'nothing started against a head nobody reviewed')
  // A fresh preview binds the new head, and that start carries the held-seat policy the token froze.
  const second = await git(root, 'rev-parse', 'feature')
  const again = await previewStart(port, { context: { kind: 'branch', root, branch: 'feature' }, source, vars: {} })
  assert.deepEqual(again.vars, { subject: second })
  await flowMethods['flow/start-goal'](ctx, { root, source, token: again.flow.token!, sentence: again.sentence, vars: again.vars })
  assert.equal(started.length, 1)
  const request = started[0] as unknown as { requireHeld?: true; vars?: Record<string, string>; authorization: { start?: string } }
  assert.equal(request.requireHeld, true)
  assert.equal(request.authorization.start, 'front-door')
  assert.deepEqual(request.vars, { subject: second })
})

test('working diff never acquires a committed approval', async () => {
  const root = await repository()
  const head = await git(root, 'rev-parse', 'HEAD')
  await writeFile(join(root, 'app.txt'), 'edited, not committed\n')
  await writeFile(join(root, 'new.txt'), 'untracked\n')
  const { port, ctx, started } = frontDoor()
  // A working tree has no committed head to bind: the shape that wants one is refused, never handed HEAD.
  const wantsHead = await previewStart(port, { context: { kind: 'working-diff', root }, source: shape('head', 'working-diff'), vars: {} })
  assert.equal(wantsHead.flow.token, null)
  assert.ok(wantsHead.flow.problems.some((one) => /fills “subject” from the head, which the working tree \(not committed\) does not have/.test(one.text)))
  assert.equal(wantsHead.target.head, null)
  assert.equal(wantsHead.target.dirty, true)
  assert.equal(wantsHead.target.base, head)
  assert.match(wantsHead.target.label, /not committed/)
  // What it has is the commit it sits on, named as the base.
  const source = shape('base', 'working-diff')
  const onBase = await previewStart(port, { context: { kind: 'working-diff', root }, source, vars: {} })
  assert.ok(onBase.flow.token, JSON.stringify(onBase.flow.problems))
  assert.deepEqual(onBase.vars, { subject: head })
  assert.equal(onBase.target.head, null)
  // The snapshot is bound: an untracked file edited after the dry run changes what would be reviewed.
  await writeFile(join(root, 'new.txt'), 'untracked, and edited again\n')
  await assert.rejects(flowMethods['flow/start-goal'](ctx, { root, source, token: onBase.flow.token!, sentence: onBase.sentence, vars: onBase.vars }), /Review the dry run again/)
  assert.deepEqual(started, [])
})

test('host resolves PR without following input URL', async () => {
  const root = await repository()
  const params = (context: unknown, extra: Record<string, unknown> = {}) => ({ id: 1, method: 'authoring/start/preview', params: { context, source: 'x', vars: {}, ...extra } })
  // Refused on the wire, before any handler: a URL, a non-number, an option-like ref, a range, a relative or foreign-shaped root.
  for (const context of [
    { kind: 'pull-request', root, number: 'https://github.com/acme/widgets/pull/7' },
    { kind: 'pull-request', root, number: '7' },
    { kind: 'pull-request', root, number: 0 },
    { kind: 'pull-request', root, number: -7 },
    { kind: 'pull-request', root, number: 7.5 },
    { kind: 'pull-request', root, number: 7, url: 'https://github.com/acme/widgets/pull/7' },
    { kind: 'branch', root, branch: '--upload-pack=touch x' },
    { kind: 'branch', root, branch: '-x' },
    { kind: 'branch', root, branch: 'main..feature' },
    { kind: 'diff', root, from: 'HEAD^@', to: 'HEAD' },
    { kind: 'pull-request', root: 'relative/repo', number: 7 },
    { kind: 'project', root, grant: 'merge' },
  ]) {
    assert.throws(() => parseClientMessage(params(context)), ValidationError, JSON.stringify(context))
  }
  assert.throws(() => parseClientMessage(params({ kind: 'project', root }, { requireHeld: false })), ValidationError)
  assert.doesNotThrow(() => parseClientMessage(params({ kind: 'pull-request', root, number: 7 })))

  // A positive number in an admitted project: the forge is asked about that number, in that project, and nothing else.
  const head = await git(root, 'rev-parse', 'HEAD')
  const calls: [readonly string[], string][] = []
  const gh: Gh = async (args, cwd) => {
    calls.push([args, cwd])
    return { stdout: JSON.stringify({ number: 7, state: 'OPEN', headRefOid: head, baseRefOid: head, headRefName: 'feature', baseRefName: 'main', url: 'https://github.com/acme/widgets/pull/7' }), exitCode: 0 }
  }
  const { port } = frontDoor(gh, async (candidate) => { if (candidate !== root) throw new Error(`${candidate} is outside every open workspace.`) })
  const preview = await previewStart(port, { context: { kind: 'pull-request', root, number: 7 }, source: shape('pr', 'pull-request'), vars: {} })
  assert.ok(preview.flow.token, JSON.stringify(preview.flow.problems))
  assert.deepEqual(preview.vars, { subject: '7' })
  assert.equal(preview.target.label, 'pull request #7')
  assert.deepEqual(calls, [[['pr', 'view', '7', '--repo', 'github.com/acme/widgets', '--json', 'number,state,headRefOid,baseRefOid,headRefName,baseRefName,url'], root]])
  // A forge that answers for another pull request is not believed.
  const liar = frontDoor(async () => ({ stdout: JSON.stringify({ number: 8, state: 'OPEN', headRefOid: head, baseRefOid: head }), exitCode: 0 }))
  await assert.rejects(previewStart(liar.port, { context: { kind: 'pull-request', root, number: 7 }, source: shape('pr', 'pull-request'), vars: {} }), /There is no pull request #7/)
  // A folder that is not open here is refused before the forge or git is asked anything.
  calls.length = 0
  const foreign = tempDir('hd-front-door-foreign-')
  await assert.rejects(previewStart(port, { context: { kind: 'pull-request', root: foreign, number: 7 }, source: shape('pr', 'pull-request'), vars: {} }), /outside every open workspace/)
  assert.deepEqual(calls, [])
})

const REVIEW = readFileSync(join(builtinFlowRoot(), 'review.yml'), 'utf8')

test('a pull-request preview cannot start after its destination branch changes at the same tip', async () => {
  const root = await repository()
  const head = await git(root, 'rev-parse', 'HEAD')
  let baseRef = 'main'
  const gh: Gh = async () => ({ stdout: JSON.stringify({ number: 7, state: 'OPEN', headRefOid: head, baseRefOid: head, headRefName: 'feature', baseRefName: baseRef, url: 'https://github.com/acme/widgets/pull/7' }), exitCode: 0 })
  const { port, ctx, started } = frontDoor(gh)
  const source = shape('pr', 'pull-request')
  const preview = await previewStart(port, { context: { kind: 'pull-request', root, number: 7 }, source, vars: {} })
  assert.ok(preview.flow.token, JSON.stringify(preview.flow.problems))
  baseRef = 'release'
  await assert.rejects(flowMethods['flow/start-goal'](ctx, { root, source, token: preview.flow.token!, sentence: preview.sentence, vars: preview.vars }), /Review the dry run again/)
  assert.deepEqual(started, [], 'no review starts on an unseen target branch')
})

test('a pull-request preview refuses a forge answer for another repository', async () => {
  const root = await repository()
  const head = await git(root, 'rev-parse', 'HEAD')
  const gh: Gh = async () => ({ stdout: JSON.stringify({ number: 7, state: 'OPEN', headRefOid: head, baseRefOid: head, headRefName: 'feature', baseRefName: 'main', url: 'https://github.com/other/widgets/pull/7' }), exitCode: 0 })
  const { port } = frontDoor(gh)
  await assert.rejects(previewStart(port, { context: { kind: 'pull-request', root, number: 7 }, source: shape('pr', 'pull-request'), vars: {} }), /repository/)
})

test('a base-only advance invalidates a review preview even when its merge-base is unchanged', async () => {
  const root = await repository()
  const head = await git(root, 'rev-parse', 'feature')
  const firstBase = await git(root, 'rev-parse', 'main')
  let base = firstBase
  const gh: Gh = async () => ({ stdout: JSON.stringify({ number: 7, state: 'OPEN', headRefOid: head, baseRefOid: base, headRefName: 'feature', baseRefName: 'main', url: 'https://github.com/acme/widgets/pull/7' }), exitCode: 0 })
  const { port, ctx, started } = frontDoor(gh)
  const source = shape('pr', 'pull-request')
  const preview = await previewStart(port, { context: { kind: 'pull-request', root, number: 7 }, source, vars: {} })
  assert.ok(preview.flow.token)
  await writeFile(join(root, 'base-only.txt'), 'new base\n')
  await git(root, 'add', 'base-only.txt')
  await git(root, 'commit', '-q', '-m', 'base advance')
  base = await git(root, 'rev-parse', 'main')
  assert.equal(await git(root, 'merge-base', head, base), firstBase)
  await assert.rejects(flowMethods['flow/start-goal'](ctx, { root, source, token: preview.flow.token!, sentence: preview.sentence, vars: preview.vars }), /Review the dry run again/)
  assert.deepEqual(started, [])
})

test('a pull-request review refuses a missing destination commit object', async () => {
  const root = await repository()
  const head = await git(root, 'rev-parse', 'HEAD')
  const { port } = frontDoor(async () => ({ stdout: JSON.stringify({ number: 7, state: 'OPEN', headRefOid: head, baseRefOid: 'f'.repeat(40), headRefName: 'feature', baseRefName: 'main', url: 'https://github.com/acme/widgets/pull/7' }), exitCode: 0 }))
  await assert.rejects(previewStart(port, { context: { kind: 'pull-request', root, number: 7 }, source: shape('pr', 'pull-request'), vars: {} }), /destination commit is not in this project/)
})

test('a branch review hands its run the head, the base and the pull request it resolved, and the folder it works in', async () => {
  const root = await repository()
  await git(root, 'checkout', '-q', 'feature')
  await writeFile(join(root, 'app.txt'), 'feature work\n')
  await git(root, 'commit', '-q', '-am', 'feature work')
  await git(root, 'checkout', '-q', 'main')
  const head = await git(root, 'rev-parse', 'feature')
  const { port, ctx, started } = frontDoor()
  // The shipped review shape names Agents this fake roster does not have; only its bindings are under test here.
  const preview = await previewStart(port, { context: { kind: 'branch', root, branch: 'feature' }, source: REVIEW, vars: {} })
  const inputs = parseFlowPolicy(REVIEW).document?.flow.inputs ?? []
  const fallback = (id: string) => inputs.find((one) => one.id === id)?.default
  // A branch has a head; it has no pull request and, with no default branch recorded, no base: those take the shape's written defaults.
  assert.deepEqual(preview.vars, { head, base: fallback('base'), pr: fallback('pr') })
  assert.equal(preview.target.head, head)
  // Typed over, a bound input is refused, even one that fell back to its default.
  const typed = await previewStart(port, { context: { kind: 'branch', root, branch: 'feature' }, source: REVIEW, vars: { pr: '12' } })
  assert.ok(typed.flow.problems.some((one) => one.at === 'inputs.pr' && /cannot be typed/.test(one.text)))

  // What start-goal hands the run: the folder and the resolved target, from the token — never from the request.
  const own = shape('head', 'branch')
  const bound = await previewStart(port, { context: { kind: 'branch', root, branch: 'feature' }, source: own, vars: {} })
  assert.ok(bound.flow.token, JSON.stringify(bound.flow.problems))
  await flowMethods['flow/start-goal'](ctx, { root, source: own, token: bound.flow.token!, sentence: bound.sentence, vars: bound.vars })
  const request = started[0] as { cwd?: string; target?: { kind: string; head: string | null; base: string | null; pr: number | null; dirty: boolean; label: string } }
  assert.equal(request.cwd, root)
  assert.deepEqual(request.target, { kind: 'branch', label: 'branch feature', base: null, head, pr: null, dirty: false })
})

test('independence from the author is known only when the author is a Seat of the run', async () => {
  const root = await repository()
  const { port } = frontDoor()
  const builtThenReviewed = [
    'version: 2',
    'name: Build then review',
    'roles:',
    '  builder: { kind: agent, uses: [reviewer], grant: read }',
    '  reviewer: { kind: agent, uses: [reviewer], grant: read, independentOf: [builder] }',
    'seed: { role: builder, title: Build it }',
    'rules:',
    '  - { id: review, on: builder, then: { role: reviewer, title: Review it } }',
    'layout: { frontDoor: { contexts: [project, branch] } }',
    '',
  ].join('\n')
  const fromProject = await previewStart(port, { context: { kind: 'project', root }, source: builtThenReviewed, vars: {} })
  assert.equal(fromProject.target.independence, 'known', 'the builder is a Seat of this run')
  // The branch was written by somebody outside the run: its author's provider is not known, whatever the shape says.
  const fromBranch = await previewStart(port, { context: { kind: 'branch', root, branch: 'feature' }, source: builtThenReviewed, vars: {} })
  assert.equal(fromBranch.target.independence, 'unknown')
})

test('a review of a committed change starts a Goal of its own, and a pull request whose head is not here is refused before any preview', async () => {
  const root = await repository()
  const { port } = frontDoor()
  const reuse = await previewStart(port, { context: { kind: 'branch', root, branch: 'feature' }, source: shape('head', 'branch'), vars: {}, goal: { id: 'goal-1', revision: 0 } })
  assert.equal(reuse.flow.token, null)
  assert.ok(reuse.flow.problems.some((one) => one.text === REVIEW_OWN_GOAL))
  const absent = 'f'.repeat(40)
  const remote = frontDoor(async () => ({ stdout: JSON.stringify({ number: 9, state: 'OPEN', headRefOid: absent, baseRefOid: await git(root, 'rev-parse', 'HEAD'), headRefName: 'elsewhere', baseRefName: 'main', url: 'https://github.com/acme/widgets/pull/9' }), exitCode: 0 }))
  await assert.rejects(
    previewStart(remote.port, { context: { kind: 'pull-request', root, number: 9 }, source: shape('pr', 'pull-request'), vars: {} }),
    /Pull request #9’s head commit is not in this project yet\. Fetch it/,
  )
})

test('a branch start and the branch picker measure from the same base: origin/HEAD, or none', async () => {
  const root = await repository()
  await git(root, 'checkout', '-q', 'feature')
  await writeFile(join(root, 'app.txt'), 'feature work\n')
  await git(root, 'commit', '-q', '-am', 'feature work')
  await git(root, 'checkout', '-q', 'main')
  const port = { git: async (cwd: string, args: readonly string[]) => git(cwd, ...args), pullRequest: async () => null }
  const aheadOf = async () => (await listBranches(root, { withBase: true })).find((branch) => branch.name === 'feature')!.aheadOfBase
  // A local main is not a base: with origin/HEAD unset neither side has one.
  assert.equal((await resolveContext(port, { kind: 'branch', root, branch: 'feature' })).base, null)
  assert.equal(await aheadOf(), null)
  await git(root, 'update-ref', 'refs/remotes/origin/main', 'main')
  await git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  assert.equal((await resolveContext(port, { kind: 'branch', root, branch: 'feature' })).base, await git(root, 'rev-parse', 'main'))
  assert.equal(await aheadOf(), 1)
})

test('the front door carries a Run’s seat choice to the preview, its token and the start', async () => {
  const root = await repository()
  const { port, ctx, started } = frontDoor()
  const source = 'version: 2\nname: Read\nroles:\n  reviewer: { kind: agent, uses: [reviewer], grant: read }\nseed: { role: reviewer, title: Read }\n'
  const seats = { reviewer: [{ runtime: 'holds', model: 'small' }] }
  const message = parseClientMessage({ id: 1, method: 'authoring/start/preview', params: { context: { kind: 'project', root }, source, vars: {}, seats } })
  const preview = await authoringMethods['authoring/start/preview']({ frontDoor: { preview: (input: Parameters<typeof previewStart>[1]) => previewStart(port, input) } } as never, message.params as never)
  const sent = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown
  assert.deepEqual(sent(preview.flow.overrides?.reviewer?.run), seats.reviewer)
  await assert.rejects(startGoal(ctx, { root, source, token: preview.flow.token!, sentence: 'Read' }), new RegExp(CHANGED_PREVIEW))
  const again = await previewStart(port, { context: { kind: 'project', root }, source, vars: {}, seats })
  await startGoal(ctx, { root, source, token: again.flow.token!, sentence: 'Read', seats })
  assert.deepEqual(sent((started[0] as { overrides: unknown }).overrides), seats)
})
