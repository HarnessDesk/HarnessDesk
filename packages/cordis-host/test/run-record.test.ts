import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { RunRecordQuery, RunRecordView } from '@harnessdesk/protocol'

import { ExtensionKernel, PermissionDenied, RUN_RECORD_UNAVAILABLE, setRunRecordEngine, type HarnessContext, type RunRecordApi } from '../src/index.js'

/**
 * `ctx.runRecord` (`run-record.ts`): a plugin reads its project's run record
 * only by naming the proposal, only with `workspace.read`, and only for the
 * project its call runs in; the host's engine answers.
 */

const project = (t: TestContext): string => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'hd-run-record-')))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

const load = async (t: TestContext, manifest: { proposedApi?: readonly string[]; permissions?: Record<string, unknown> }) => {
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => kernel.dispose())
  let seen: HarnessContext | undefined
  await kernel.load({
    manifest: { id: 'acme-ledger', name: 'Ledger', ...manifest },
    plugin: { name: 'ledger', apply(ctx: HarnessContext) { seen = ctx } },
  })
  return { kernel, ctx: () => seen as unknown as Record<string, unknown> }
}

const engine = (t: TestContext) => {
  const asked: { query: RunRecordQuery; root: string | null }[] = []
  setRunRecordEngine({
    read: async (query, root): Promise<RunRecordView> => {
      asked.push({ query, root })
      return { project: root ?? '', entries: [], more: false }
    },
  })
  t.after(() => setRunRecordEngine(null))
  return asked
}

test('a plugin that does not name the proposal has no ctx.runRecord', async (t) => {
  engine(t)
  const { ctx } = await load(t, { permissions: { workspace: { read: true } } })
  assert.equal('runRecord' in ctx(), false)
  assert.throws(() => ctx()['runRecord'], { message: 'ctx.runRecord is a proposed API. Add "runRecord" to proposedApi in harnessdesk.plugin.json to use it.' })
})

test('naming the proposal is not enough: reading the record takes workspace.read', async (t) => {
  const asked = engine(t)
  const { kernel, ctx } = await load(t, { proposedApi: ['runRecord'] })
  kernel.setWorkspace({ root: project(t), branch: 'main' })
  const record = ctx()['runRecord'] as RunRecordApi
  await assert.rejects(record.read(), (error: unknown) => error instanceof PermissionDenied && error.capability === 'workspace.read')
  assert.deepEqual(asked, [], 'nothing reached the host')
})

test('with both, a read goes to the host for the open project, with a checked query', async (t) => {
  const asked = engine(t)
  const { kernel, ctx } = await load(t, { proposedApi: ['runRecord'], permissions: { workspace: { read: true } } })
  const record = ctx()['runRecord'] as RunRecordApi
  await assert.rejects(record.read(), /No project is open/)
  const root = project(t)
  kernel.setWorkspace({ root, branch: 'main' })
  const view = await record.read({ limit: 5, kinds: ['delivered', 'turn', 'turn'], turnId: 'turn-1' })
  assert.equal(view.project, root)
  assert.deepEqual(asked, [{ query: { limit: 5, kinds: ['delivered', 'turn'], turnId: 'turn-1' }, root }])
  // A filter this version does not know is refused rather than dropped, and so is a limit past the cap.
  await assert.rejects(record.read({ project: '/elsewhere' } as RunRecordQuery), /unexpected field project/)
  await assert.rejects(record.read({ limit: 501 }), /from 1 to 500/)
  assert.equal(asked.length, 1)
  await kernel.setEnabled('acme-ledger', false)
  await assert.rejects(record.read(), /has stopped/)
})

test('with no engine the read is refused', async (t) => {
  setRunRecordEngine(null)
  const { kernel, ctx } = await load(t, { proposedApi: ['runRecord'], permissions: { workspace: { read: true } } })
  kernel.setWorkspace({ root: project(t), branch: 'main' })
  await assert.rejects((ctx()['runRecord'] as RunRecordApi).read(), { message: RUN_RECORD_UNAVAILABLE })
})
