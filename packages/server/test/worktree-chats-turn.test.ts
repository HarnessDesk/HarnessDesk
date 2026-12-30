import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmod, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import type { SessionId, SessionSummary } from '@harnessdesk/protocol'

import { Host } from '../src/host.js'
import { Logger } from '../src/log.js'
import { StateStore } from '../src/state.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { tempDir } from './scratch.js'

const run = promisify(execFile)
const git = async (cwd: string, ...args: string[]) => (await run('git', ['-C', cwd, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args])).stdout.trim()

test('a turn that ends asks its own worktree once and no other, and the list hears what it merged', { skip: process.platform === 'win32' ? 'counts through a shell script on PATH' : false }, async (t) => {
  const base = await realpath(await tempDir('worktree-turn-')), repo = join(base, 'repo'), home = join(base, 'home')
  await mkdir(repo)
  await git(repo, 'init', '-q', '-b', 'main')
  await git(repo, 'commit', '--allow-empty', '-q', '-m', 'fixture')
  // Every git started from here on, one line each.
  const bin = join(base, 'bin'), log = join(base, 'log'), path = process.env['PATH'] ?? ''
  await mkdir(bin)
  const real = (await run('/bin/sh', ['-c', 'command -v git'])).stdout.trim()
  await writeFile(log, '')
  await writeFile(join(bin, 'git'), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${real}' "$@"\n`)
  await chmod(join(bin, 'git'), 0o755)
  process.env['PATH'] = `${bin}${delimiter}${path}`
  t.after(() => { process.env['PATH'] = path })

  const host = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'), libraryHome: join(home, 'library'), logger: new Logger('test', { level: 'error', console: false }) })
  const runtime = new FakeRuntime()
  host.register(runtime)
  t.after(() => host.dispose())
  await host.start()
  await host.call('workspace/open', { path: repo })
  const chat = async (name: string) => {
    const tree = await host.call('worktree/create', { root: repo, name })
    const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })
    return { tree, id: session.id }
  }
  const row = async (id: SessionId, until: (row: SessionSummary) => boolean): Promise<SessionSummary> => {
    for (let at = 0; at < 500; at += 1) {
      const found = (await host.call('session/index', {})).data.find(one => one.id === id)
      if (found && until(found)) return found
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw new Error('The row never said so.')
  }
  const turn = async (id: SessionId): Promise<void> => {
    await host.call('turn/send', { runtime: runtime.info.id, sessionId: id, input: [{ type: 'text', text: 'Work' }] })
    runtime.sessions.get(String(id))!.finish('Done')
  }
  const one = await chat('session-one'), two = await chat('session-two')
  for (const { id } of [one, two]) await row(id, found => found.worktree?.state === 'present')

  await git(one.tree.path, 'commit', '--allow-empty', '-q', '-m', 'Work')
  await writeFile(log, '')
  await turn(two.id)
  assert.equal((await row(two.id, found => found.worktree?.done === true)).worktree?.done, true)
  const started = (await readFile(log, 'utf8')).split('\n')
  assert.deepEqual(started.filter(line => line.includes(one.tree.path) && !line.includes('rev-parse')), [], 'no other worktree is asked')
  assert.equal(started.filter(line => line.includes('for-each-ref --merged')).length, 1)

  // Its own work is not merged; a turn in the project itself merges it.
  await turn(one.id)
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.equal((await row(one.id, () => true)).worktree?.done, undefined)
  const main = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: repo } })
  await row(main.id, found => found.repo?.root === repo)
  await git(repo, 'merge', '-q', '--no-edit', one.tree.branch!)
  await turn(main.id)
  assert.equal((await row(one.id, found => found.worktree?.done === true)).worktree?.done, true)
})

test('a chat added to a finished worktree and sent to at once keeps its chats in view', async (t) => {
  const base = await realpath(await tempDir('worktree-turn-at-once-')), repo = join(base, 'repo'), home = join(base, 'home')
  await mkdir(repo)
  await git(repo, 'init', '-q', '-b', 'main')
  await git(repo, 'commit', '--allow-empty', '-q', '-m', 'fixture')
  const host = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'), libraryHome: join(home, 'library'), logger: new Logger('test', { level: 'error', console: false }) })
  const runtime = new FakeRuntime()
  host.register(runtime)
  t.after(() => host.dispose())
  await host.start()
  await host.call('workspace/open', { path: repo })
  const tree = await host.call('worktree/create', { root: repo, name: 'session-shared' })
  const make = (cwd = tree.path) => host.call('session/create', { runtime: runtime.info.id, options: { cwd } })
  const send = (id: SessionId) => host.call('turn/send', { runtime: runtime.info.id, sessionId: id, input: [{ type: 'text', text: 'Work' }] })
  const worktree = async (id: SessionId) => (await host.call('session/index', {})).data.find(one => one.id === id)?.worktree
  const until = async (id: SessionId, is: (at: SessionSummary['worktree']) => boolean): Promise<void> => {
    for (let at = 0; at < 500; at += 1) {
      if (is(await worktree(id))) return
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw new Error('The row never said so.')
  }
  const first = await make()
  await until(first.id, at => at?.state === 'present')
  await send(first.id)
  runtime.sessions.get(String(first.id))!.finish('Done')
  await until(first.id, at => at?.done === true)

  // As a draft's first message is: before the new chat's worktree is on record. A folder inside it is the same worktree.
  await mkdir(join(tree.path, 'docs'))
  for (const cwd of [tree.path, join(tree.path, 'docs')]) {
    const second = await make(cwd)
    await send(second.id)
    await until(second.id, at => at?.state === 'present')
    assert.equal((await worktree(first.id))?.done, undefined, 'the first chat, while the second works')
    assert.equal((await worktree(second.id))?.done, undefined, 'the second chat')
    runtime.sessions.get(String(second.id))!.finish('Done')
    await until(first.id, at => at?.done === true)
  }
})
