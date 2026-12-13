import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { runtimeId } from '@harnessdesk/protocol'

import { commitStateOf, LibraryUpdates } from '../src/library-updates.js'

/**
 * #2414: a conversation in its own worktree is cut from the last commit, so a
 * project `.mcp.json` the commit does not have never reaches it. The library
 * read says which copies those are; the sheet says what it means.
 */

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgSign=false', ...args], { stdio: 'pipe' })

const repo = async (t: { after: (fn: () => Promise<void>) => void }) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-mcp-commit-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  git(dir, 'init', '-q')
  await writeFile(join(dir, 'README.md'), 'shop\n')
  git(dir, 'add', 'README.md')
  git(dir, 'commit', '-qm', 'first')
  return dir
}

const SERVER = JSON.stringify({ mcpServers: { shop: { command: 'node', args: ['shop.js'] } } })

test('an untracked, an ignored and an edited .mcp.json each say so; a committed one says nothing', async t => {
  const dir = await repo(t)
  const file = join(dir, '.mcp.json')
  await writeFile(file, SERVER)
  assert.equal(await commitStateOf(file), 'untracked')
  await writeFile(join(dir, '.gitignore'), '.mcp.json\n')
  assert.equal(await commitStateOf(file), 'untracked', 'an ignored file never reaches a worktree either')
  await rm(join(dir, '.gitignore'))
  git(dir, 'add', '.mcp.json')
  assert.equal(await commitStateOf(file), 'changed', 'staged is not committed')
  git(dir, 'commit', '-qm', 'server')
  assert.equal(await commitStateOf(file), null)
  await writeFile(file, SERVER.replace('shop.js', 'shop2.js'))
  assert.equal(await commitStateOf(file), 'changed')
})

test('outside a repository nothing is claimed', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-mcp-commit-none-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, '.mcp.json'), SERVER)
  assert.equal(await commitStateOf(join(dir, '.mcp.json')), null)
})

test('the library read marks only the project copy the last commit does not have', async t => {
  const home = await mkdtemp(join(tmpdir(), 'hd-mcp-commit-home-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const cwd = await repo(t)
  await writeFile(join(cwd, '.mcp.json'), SERVER)
  await writeFile(join(home, '.claude.json'), JSON.stringify({ mcpServers: { global: { command: 'g' } } }))
  const updates = new LibraryUpdates(join(home, 'library'), { check: async () => ({ state: 'current' }) as never }, home)
  const library = await updates.read([{ id: runtimeId('claudecode'), brand: 'claudecode' }], { cwd })
  const copyOf = (name: string) => library.entries.find(entry => entry.name === name)?.copies[0]
  assert.equal(copyOf('shop')?.uncommitted, 'untracked')
  assert.equal(copyOf('global')?.uncommitted, undefined, 'a user file is read from the home folder, never from a worktree')
})
