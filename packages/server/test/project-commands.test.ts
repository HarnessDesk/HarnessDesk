import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { StateStore } from '../src/state.js'
import { workspaceMethods } from '../src/methods/workspace.js'
import type { HostContext } from '../src/methods/context.js'
import { confine } from '../src/workspace.js'
import { Host } from '../src/host.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { makeRepo } from './fixtures/provenance-repo.js'

// Dynamic access lets the regression fail as an assertion on the old table.
const methods = workspaceMethods as unknown as Record<string, (ctx: HostContext, params: Record<string, unknown>) => Promise<unknown>>
test('saved run commands are shared by project worktrees and survive a host reload', async t => {
  assert.equal(typeof methods['workspace/commands/read'], 'function')
  assert.equal(typeof methods['workspace/commands/set'], 'function')
  const root = await mkdtemp(join(tmpdir(), 'hd-command-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const worktree = join(root, 'feature'); await mkdir(worktree)
  const state = new StateStore(join(root, 'state.json')); await state.load()
  const ctx = { state, workspaces: { confineProjectRoot: async (path: string) => { await confine(path, [root]); return root }, openRoots: () => [root], repoOf: async () => ({ root, worktree: true }), realPath: async (path: string) => path } } as unknown as HostContext
  assert.deepEqual(await methods['workspace/commands/read']!(ctx, { root: worktree }), { run: null, setup: null, suggestedSetup: null, suggestedRun: null })
  await methods['workspace/commands/set']!(ctx, { root: worktree, run: 'pnpm dev -- --host 127.0.0.1' })
  const reloaded = new StateStore(join(root, 'state.json')); await reloaded.load()
  assert.deepEqual(await methods['workspace/commands/read']!({ ...ctx, state: reloaded }, { root }), { run: 'pnpm dev -- --host 127.0.0.1', setup: null, suggestedSetup: null })
  await assert.rejects(methods['workspace/commands/set']!(ctx, { root, run: 'bad\0command' }))
  await assert.rejects(methods['workspace/commands/set']!(ctx, { root, run: 'x'.repeat(16_385) }))
  await methods['workspace/commands/set']!(ctx, { root, run: null })
  assert.deepEqual(await methods['workspace/commands/read']!(ctx, { root: worktree }), { run: null, setup: null, suggestedSetup: null, suggestedRun: null })
})
test('a project with no saved setup is offered the command its lockfile implies, and a saved one is not second-guessed', async t => {
  const { detectSetupCommand } = await import('../src/project-commands.js')
  const root = await mkdtemp(join(tmpdir(), 'hd-setup-detect-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const at = async (files: Record<string, string>) => {
    const dir = await mkdtemp(join(root, 'p-'))
    for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text)
    return detectSetupCommand(dir)
  }
  const deps = '{"dependencies":{"left-pad":"1"}}'
  assert.equal(await at({ 'package.json': '{}', 'package-lock.json': '{}' }), 'npm ci')
  assert.equal(await at({ 'package.json': deps }), 'npm install')
  // A package.json with nothing to install and no lockfile needs no setup.
  assert.equal(await at({ 'package.json': '{}' }), null)
  assert.equal(await at({ 'package.json': '{"devDependencies":{}}' }), null)
  assert.equal(await at({ 'package.json': '{}', 'pnpm-lock.yaml': '' }), 'pnpm install')
  assert.equal(await at({ 'package.json': '{}', 'yarn.lock': '' }), 'yarn install')
  assert.equal(await at({ 'package.json': '{}', 'bun.lock': '' }), 'bun install')
  assert.equal(await at({ 'package.json': '{"packageManager":"pnpm@9.0.0"}' }), 'pnpm install')
  assert.equal(await at({ 'package.json': '{"packageManager":"pnpm@9.0.0"}', 'pnpm-lock.yaml': '' }), 'pnpm install')
  // Manifests that disagree earn no guess: a declaration against another
  // manager's lockfile, two managers' lockfiles, an unreadable declaration.
  assert.equal(await at({ 'package.json': '{"packageManager":"pnpm@9.0.0"}', 'package-lock.json': '{}' }), null)
  assert.equal(await at({ 'package.json': '{}', 'yarn.lock': '', 'package-lock.json': '{}' }), null)
  assert.equal(await at({ 'package.json': '{"packageManager":"pip@1"}' }), null)
  assert.equal(await at({ 'package.json': '{"packageManager":7}' }), null)
  assert.equal(await at({ 'uv.lock': '' }), 'uv sync')
  assert.equal(await at({ 'README.md': '' }), null)
  // A symlinked lockfile counts when it stays inside the root; one leading out does not.
  const linked = await mkdtemp(join(root, 'linked-'))
  await mkdir(join(linked, 'locks')); await writeFile(join(linked, 'locks', 'pnpm-lock.yaml'), '')
  await writeFile(join(linked, 'package.json'), '{}'); await symlink(join(linked, 'locks', 'pnpm-lock.yaml'), join(linked, 'pnpm-lock.yaml'))
  assert.equal(await detectSetupCommand(linked), 'pnpm install')
  const outside = await mkdtemp(join(root, 'outside-')), escaped = await mkdtemp(join(root, 'escaped-'))
  await writeFile(join(outside, 'uv.lock'), ''); await symlink(join(outside, 'uv.lock'), join(escaped, 'uv.lock'))
  assert.equal(await detectSetupCommand(escaped), null)

  const project = await mkdtemp(join(root, 'project-'))
  await writeFile(join(project, 'package.json'), '{}'); await writeFile(join(project, 'package-lock.json'), '{}')
  const state = new StateStore(join(root, 'state.json')); await state.load()
  const ctx = { state, workspaces: { confineProjectRoot: async (path: string) => path, openRoots: () => [project], repoOf: async () => null, realPath: async (path: string) => path } } as unknown as HostContext
  assert.deepEqual(await methods['workspace/commands/read']!(ctx, { root: project }), { run: null, setup: null, suggestedSetup: 'npm ci', suggestedRun: null })
  await methods['workspace/commands/set']!(ctx, { root: project, run: null, setup: 'make deps' })
  assert.deepEqual(await methods['workspace/commands/read']!(ctx, { root: project }), { run: null, setup: 'make deps', suggestedRun: null })
})

test('a project with no saved run command is offered its dev or start script, never run', async t => {
  const { detectRunCommand } = await import('../src/project-commands.js')
  const root = await mkdtemp(join(tmpdir(), 'hd-run-detect-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const at = async (files: Record<string, string>) => {
    const dir = await mkdtemp(join(root, 'p-'))
    for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text)
    return detectRunCommand(dir)
  }
  const dev = '{"scripts":{"dev":"vite","start":"node server.js"}}'
  assert.equal(await at({ 'package.json': dev }), 'npm run dev')
  assert.equal(await at({ 'package.json': '{"scripts":{"start":"node server.js"}}' }), 'npm start')
  assert.equal(await at({ 'package.json': dev, 'pnpm-lock.yaml': '' }), 'pnpm dev')
  assert.equal(await at({ 'package.json': dev, 'yarn.lock': '' }), 'yarn dev')
  assert.equal(await at({ 'package.json': dev, 'bun.lock': '' }), 'bun run dev')
  assert.equal(await at({ 'package.json': '{"packageManager":"pnpm@9.0.0","scripts":{"start":"x"}}' }), 'pnpm start')
  // Nothing to run, or manifests that disagree about the manager, earn no guess.
  assert.equal(await at({ 'package.json': '{"scripts":{"build":"tsc","dev":"  "}}' }), null)
  assert.equal(await at({ 'package.json': dev, 'yarn.lock': '', 'package-lock.json': '{}' }), null)
  assert.equal(await at({ 'README.md': '' }), null)

  const project = await mkdtemp(join(root, 'project-'))
  await writeFile(join(project, 'package.json'), dev); await writeFile(join(project, 'pnpm-lock.yaml'), '')
  const state = new StateStore(join(root, 'state.json')); await state.load()
  const ctx = { state, workspaces: { confineProjectRoot: async (path: string) => path, openRoots: () => [project], repoOf: async () => null, realPath: async (path: string) => path } } as unknown as HostContext
  assert.deepEqual(await methods['workspace/commands/read']!(ctx, { root: project }), { run: null, setup: null, suggestedSetup: 'pnpm install', suggestedRun: 'pnpm dev' })
  // A saved run command is the person's; the guess goes away.
  await methods['workspace/commands/set']!(ctx, { root: project, run: 'pnpm dev --port 4000' })
  assert.deepEqual(await methods['workspace/commands/read']!(ctx, { root: project }), { run: 'pnpm dev --port 4000', setup: null, suggestedSetup: 'pnpm install' })
})

test('saving a command refuses unopened roots and invalid command text without spawning anything', async () => {
  assert.equal(typeof methods['workspace/commands/set'], 'function')
  const ctx = { workspaces: { confineProjectRoot: async (path: string) => confine(path, []), openRoots: () => [] } } as unknown as HostContext
  await assert.rejects(methods['workspace/commands/set']!(ctx, { root: '/closed', run: 'pnpm dev' }), /outside every open workspace/)
})

test('setup is saved explicitly and an older run-only edit preserves it', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hd-setup-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const state = new StateStore(join(root, 'state.json')); await state.load()
  const ctx = { state, workspaces: { confineProjectRoot: async (path: string) => { await confine(path, [root]); return root }, openRoots: () => [root], repoOf: async () => null, realPath: async (path: string) => path } } as unknown as HostContext
  await methods['workspace/commands/set']!(ctx, { root, run: 'pnpm dev', setup: 'pnpm install --frozen-lockfile' })
  assert.deepEqual(await methods['workspace/commands/read']!(ctx, { root }), { run: 'pnpm dev', setup: 'pnpm install --frozen-lockfile' })
  const reloaded = new StateStore(join(root, 'state.json')); await reloaded.load()
  assert.deepEqual(await methods['workspace/commands/read']!({ ...ctx, state: reloaded }, { root }), { run: 'pnpm dev', setup: 'pnpm install --frozen-lockfile' })
  await methods['workspace/commands/set']!(ctx, { root, run: 'npm run dev' })
  assert.deepEqual(await methods['workspace/commands/read']!(ctx, { root }), { run: 'npm run dev', setup: 'pnpm install --frozen-lockfile' })
  // And the other way: saving setup alone keeps a run command edited since the caller read it.
  await methods['workspace/commands/set']!(ctx, { root, setup: 'npm ci' })
  assert.deepEqual(await methods['workspace/commands/read']!(ctx, { root }), { run: 'npm run dev', setup: 'npm ci' })
})

test('project settings can read and save the main checkout when only its linked worktree is open', async t => {
  const repo = await makeRepo()
  const head = await repo.commitTree(null, { 'README.md': 'Fixture\n' }, 'Initial fixture')
  await repo.git('update-ref', 'refs/heads/main', head)
  const linked = join(repo.stateDir, 'linked')
  await repo.git('worktree', 'add', '--detach', linked, head)
  const host = new Host({ state: new StateStore(join(repo.stateDir, 'state.json')), logger: silent, version: 'test' })
  host.register(new FakeRuntime())
  await host.start()
  t.after(() => host.dispose())
  await host.call('workspace/open', { path: linked })
  assert.equal((await host.call('workspace/commands/read', { root: repo.dir })).run, null)
  await host.call('workspace/commands/set', { root: repo.dir, run: 'pnpm dev' })
  assert.equal((await host.call('workspace/commands/read', { root: linked })).run, 'pnpm dev')
  const unrelated = await makeRepo()
  await assert.rejects(host.call('workspace/commands/read', { root: unrelated.dir }), /outside every open workspace/)
  await assert.rejects(host.call('workspace/commands/set', { root: unrelated.dir, run: 'pnpm dev' }), /outside every open workspace/)
})

test('command settings use project admission for both reads and writes from a linked-only project page', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'hd-project-admission-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const root = join(directory, 'main'), linked = join(directory, 'linked')
  await mkdir(root); await mkdir(linked)
  const state = new StateStore(join(directory, 'state.json')); await state.load()
  const admitted: string[] = []
  const ctx = { state, workspaces: {
    openRoots: () => [linked], repoOf: async () => ({ root }), realPath: async (path: string) => path,
    confineProjectRoot: async (path: string) => { admitted.push(path); assert.ok(path === root || path === linked); return root },
  } } as unknown as HostContext
  assert.equal((await methods['workspace/commands/read']!(ctx, { root }) as { run: unknown }).run, null)
  await methods['workspace/commands/set']!(ctx, { root, run: 'pnpm dev' })
  assert.equal((await methods['workspace/commands/read']!(ctx, { root: linked }) as { run: unknown }).run, 'pnpm dev')
  assert.deepEqual(admitted, [root, root, linked])
})

test('a checkout whose packages are not installed is offered the install first, by the setup rules, and never once installed', async t => {
  const { detectMissingInstall } = await import('../src/project-commands.js')
  const root = await mkdtemp(join(tmpdir(), 'hd-install-detect-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const at = async (files: Record<string, string>, folders: readonly string[] = []) => {
    const dir = await mkdtemp(join(root, 'p-'))
    for (const folder of folders) await mkdir(join(dir, folder))
    for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text)
    return detectMissingInstall(dir)
  }
  const game = '{"scripts":{"dev":"vite"},"devDependencies":{"vite":"7"}}'
  assert.equal(await at({ 'package.json': game, 'package-lock.json': '{}' }), 'npm ci')
  assert.equal(await at({ 'package.json': game, 'pnpm-lock.yaml': '' }), 'pnpm install')
  assert.equal(await at({ 'package.json': game }), 'npm install')
  // Installed — any manager's mark of a finished install — needs nothing.
  assert.equal(await at({ 'package.json': game, 'package-lock.json': '{}' }, ['node_modules', 'node_modules/.bin']), null)
  assert.equal(await at({ 'package.json': game, 'package-lock.json': '{}', 'node_modules/.package-lock.json': '{}' }, ['node_modules']), null)
  assert.equal(await at({ 'package.json': game, 'pnpm-lock.yaml': '', 'node_modules/.modules.yaml': '' }, ['node_modules']), null)
  assert.equal(await at({ 'package.json': game, 'yarn.lock': '', 'node_modules/.yarn-state.yml': '' }, ['node_modules']), null)
  assert.equal(await at({ 'package.json': game, 'yarn.lock': '', '.pnp.cjs': '' }), null)
  // An empty or partial node_modules is not an install: a failed npm ci, or a dev server's own cache.
  assert.equal(await at({ 'package.json': game, 'package-lock.json': '{}' }, ['node_modules']), 'npm ci')
  assert.equal(await at({ 'package.json': game, 'package-lock.json': '{}' }, ['node_modules', 'node_modules/.vite']), 'npm ci')
  assert.equal(await at({ 'package.json': game, 'package-lock.json': '{}', 'node_modules/.bin': '' }, ['node_modules']), 'npm ci')
  // Nothing to install, manifests that disagree, or no Node project: no guess.
  assert.equal(await at({ 'package.json': '{"scripts":{"dev":"node x.js"}}', 'package-lock.json': '{}' }), null)
  assert.equal(await at({ 'package.json': game, 'yarn.lock': '', 'package-lock.json': '{}' }), null)
  assert.equal(await at({ 'uv.lock': '' }), null)

  // The read answers for the checkout the command runs in, not the project's main checkout.
  const project = await mkdtemp(join(root, 'project-'))
  await writeFile(join(project, 'package.json'), game); await writeFile(join(project, 'package-lock.json'), '{}')
  await mkdir(join(project, 'node_modules', '.bin'), { recursive: true })
  const worktree = await mkdtemp(join(root, 'worktree-'))
  await writeFile(join(worktree, 'package.json'), game); await writeFile(join(worktree, 'package-lock.json'), '{}')
  const state = new StateStore(join(root, 'state.json')); await state.load()
  const ctx = { state, workspaces: { confineProjectRoot: async () => project, openRoots: () => [project], repoOf: async () => null, realPath: async (path: string) => path } } as unknown as HostContext
  assert.deepEqual(await methods['workspace/commands/read']!(ctx, { root: project }), { run: null, setup: null, suggestedSetup: 'npm ci', suggestedRun: 'npm run dev' })
  assert.deepEqual(await methods['workspace/commands/read']!(ctx, { root: worktree }), { run: null, setup: null, suggestedSetup: 'npm ci', suggestedRun: 'npm run dev', installFirst: 'npm ci' })
})
