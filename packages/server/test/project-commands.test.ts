import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { StateStore } from '../src/state.js'
import { workspaceMethods } from '../src/methods/workspace.js'
import type { HostContext } from '../src/methods/context.js'

// Dynamic access lets the regression fail as an assertion on the old table.
const methods = workspaceMethods as unknown as Record<string, (ctx: HostContext, params: Record<string, unknown>) => Promise<unknown>>
test('saved run commands are shared by project worktrees and survive a host reload', async t => {
  assert.equal(typeof methods['workspace/commands/read'], 'function')
  assert.equal(typeof methods['workspace/commands/set'], 'function')
  const root = await mkdtemp(join(tmpdir(), 'hd-command-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const worktree = join(root, 'feature'); await mkdir(worktree)
  const state = new StateStore(join(root, 'state.json')); await state.load()
  const ctx = { state, workspaces: { openRoots: () => [root], repoOf: async () => ({ root, worktree: true }), realPath: async (path: string) => path } } as unknown as HostContext
  assert.deepEqual(await methods['workspace/commands/read']!(ctx, { root: worktree }), { run: null, setup: null })
  await methods['workspace/commands/set']!(ctx, { root: worktree, run: 'pnpm dev -- --host 127.0.0.1' })
  const reloaded = new StateStore(join(root, 'state.json')); await reloaded.load()
  assert.deepEqual(await methods['workspace/commands/read']!({ ...ctx, state: reloaded }, { root }), { run: 'pnpm dev -- --host 127.0.0.1', setup: null })
  await assert.rejects(methods['workspace/commands/set']!(ctx, { root, run: 'bad\0command' }))
  await assert.rejects(methods['workspace/commands/set']!(ctx, { root, run: 'x'.repeat(16_385) }))
  await methods['workspace/commands/set']!(ctx, { root, run: null })
  assert.deepEqual(await methods['workspace/commands/read']!(ctx, { root: worktree }), { run: null, setup: null })
})
test('saving a command refuses unopened roots and invalid command text without spawning anything', async () => {
  assert.equal(typeof methods['workspace/commands/set'], 'function')
  const ctx = { workspaces: { openRoots: () => [] } } as unknown as HostContext
  await assert.rejects(methods['workspace/commands/set']!(ctx, { root: '/closed', run: 'pnpm dev' }), /outside every open workspace/)
})

test('setup is saved explicitly and an older run-only edit preserves it', async t => {
  const root = await mkdtemp(join(process.cwd(), '.pr/setup-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const state = new StateStore(join(root, 'state.json')); await state.load()
  const ctx = { state, workspaces: { openRoots: () => [root], repoOf: async () => null, realPath: async (path: string) => path } } as unknown as HostContext
  await methods['workspace/commands/set']!(ctx, { root, run: 'pnpm dev', setup: 'pnpm install --frozen-lockfile' })
  assert.deepEqual(await methods['workspace/commands/read']!(ctx, { root }), { run: 'pnpm dev', setup: 'pnpm install --frozen-lockfile' })
  const reloaded = new StateStore(join(root, 'state.json')); await reloaded.load()
  assert.deepEqual(await methods['workspace/commands/read']!({ ...ctx, state: reloaded }, { root }), { run: 'pnpm dev', setup: 'pnpm install --frozen-lockfile' })
  await methods['workspace/commands/set']!(ctx, { root, run: 'npm run dev' })
  assert.deepEqual(await methods['workspace/commands/read']!(ctx, { root }), { run: 'npm run dev', setup: 'pnpm install --frozen-lockfile' })
})
