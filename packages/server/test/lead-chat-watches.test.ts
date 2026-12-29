import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync } from 'node:fs'
import { chmod, lstat, mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { onFileSetAside } from '../src/home-file.js'

const load = async () => {
  const module = '../src/lead/chat-watches.js'
  return import(module) as Promise<{ LeadChatWatches: new (file: string, noted?: (text: string) => void) => { read(project: string): Promise<readonly string[]>; watch(project: string, id: string): Promise<void>; projects(): Promise<readonly string[]> } }>
}

test('tracked chats survive recreation, stay project-pinned and retain the newest 64 unique ids of each project', async t => {
  const directory = await mkdtemp('/tmp/hd-chat-watch-')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const project = await realpath(directory), other = join(project, 'other')
  await mkdir(other)
  const file = join(directory, 'lead', 'chats.json')
  const { LeadChatWatches } = await load()
  const watches = new LeadChatWatches(file)
  assert.deepEqual(await watches.read(project), [])
  await Promise.all(Array.from({ length: 70 }, (_, n) => watches.watch(project, `demo:session-${n}`)))
  assert.deepEqual(await new LeadChatWatches(file).read(project), Array.from({ length: 64 }, (_, n) => `demo:session-${n + 6}`))
  await watches.watch(project, 'demo:session-6')
  assert.equal((await watches.read(project)).length, 64)
  assert.equal((await watches.read(project)).at(-1), 'demo:session-6')
  assert.deepEqual(await watches.read(other), [])
  assert.ok((await readFile(file, 'utf8')).length < 64 * 1024)
  await watches.watch(other, 'demo:other')
  assert.equal((await watches.read(project)).length, 64, 'a second project does not end the first one’s list')
  assert.deepEqual(await watches.read(other), ['demo:other'])
  assert.deepEqual(await new LeadChatWatches(file).projects(), [project, other], 'the one used last is last')
})

test('the one-project file of an earlier desk is read, and keeps its chats when another project joins it', async t => {
  const directory = await mkdtemp('/tmp/hd-chat-watch-')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const project = await realpath(directory), other = join(project, 'other'), file = join(directory, 'chats.json')
  await mkdir(other)
  await writeFile(file, JSON.stringify({ version: 1, project, ids: ['demo:one', 'demo:two'] }))
  const { LeadChatWatches } = await load()
  const watches = new LeadChatWatches(file)
  assert.deepEqual(await watches.projects(), [project])
  await watches.watch(other, 'demo:three')
  assert.deepEqual(await watches.read(project), ['demo:one', 'demo:two'])
  const noted: string[] = [], many = new LeadChatWatches(file, text => { noted.push(text) })
  for (let n = 0; n < 258; n++) { const more = join(project, `p${n}`); await mkdir(more); await many.watch(more, 'demo:x') }
  assert.equal((await many.projects()).length, 256, 'the projects used longest ago are let go')
  assert.equal(noted.length, 4, 'and each time it is said')
})

test('watch records fail closed on malformed, oversized, missing-project and noncanonical input', async t => {
  const directory = await mkdtemp('/tmp/hd-chat-watch-')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const project = await realpath(directory), file = join(directory, 'chats.json')
  const { LeadChatWatches } = await load()
  const watches = new LeadChatWatches(file)
  for (const contents of ['broken', 'x'.repeat(2 * 1024 * 1024 + 1), JSON.stringify({ version: 1, project, ids: [''] }), JSON.stringify({ version: 1, project, ids: Array(65).fill('demo:s') }),
    JSON.stringify({ version: 3, projects: [{ project, ids: ['demo:a'] }] })]) {
    await writeFile(file, contents)
    assert.deepEqual(await watches.read(project), [])
  }
  await assert.rejects(watches.watch(project, ''))
  await assert.rejects(watches.watch(project, 'x'.repeat(301)))
  await assert.rejects(watches.watch(join(project, 'missing'), 'demo:s'))
  await assert.rejects(watches.watch(`${project}/.`, 'demo:s'))
})

test('one damaged list is left out and said; a file that cannot be read now is never written over', async t => {
  const directory = await mkdtemp('/tmp/hd-chat-watch-')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const project = await realpath(directory), other = join(project, 'other'), file = join(directory, 'chats.json'), said: string[] = []
  await mkdir(other)
  const { LeadChatWatches } = await load()
  const watches = new LeadChatWatches(file, text => said.push(text))
  await writeFile(file, JSON.stringify({ version: 2, projects: [{ project: 'relative', ids: [] }, { project, ids: ['demo:a'] }, { project: other, ids: [''] }] }))
  assert.deepEqual([await watches.read(project), await watches.read(other), said.length > 0], [['demo:a'], [], true])
  await watches.watch(other, 'demo:b'); assert.deepEqual(await watches.read(project), ['demo:a'])
  await rm(file); await mkdir(file)
  await chmod(file, 0o000)
  t.after(() => chmod(file, 0o700).catch(() => {}))
  await assert.rejects(watches.watch(project, 'demo:c'))
})

/** A list of two good projects with one entry between them that cannot be read. */
const partly = (project: string, other: string): string => JSON.stringify({ version: 2, projects: [{ project, ids: ['demo:a', 'demo:b'] }, { project: 'relative', ids: [] }, { project: other, ids: ['demo:c'] }] })

test('a watch of the chat that is already newest leaves every good list standing, and the damaged file beside the new one', async t => {
  const directory = await mkdtemp('/tmp/hd-chat-watch-')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const project = await realpath(directory), other = join(project, 'other'), file = join(directory, 'chats.json')
  await mkdir(other)
  const { LeadChatWatches } = await load()
  const damaged = partly(project, other), watches = new LeadChatWatches(file)
  await writeFile(file, damaged)
  const inPlace: boolean[] = []
  t.after(onFileSetAside(directory, one => { inPlace.push(existsSync(one.file)) }))
  await watches.watch(project, 'demo:b')
  assert.deepEqual(inPlace, [true], 'there is never a moment without a file')
  assert.deepEqual([await watches.read(project), await watches.read(other)], [['demo:a', 'demo:b'], ['demo:c']])
  assert.deepEqual(await new LeadChatWatches(file).projects(), [other, project])
  const kept = (await readdir(directory)).filter(name => name.includes('.damaged-'))
  assert.equal(kept.length, 1); assert.equal(await readFile(join(directory, kept[0]!), 'utf8'), damaged)
  await watches.watch(project, 'demo:b')
  assert.equal((await readdir(directory)).filter(name => name.includes('.damaged-')).length, 1, 'the new one is whole, so nothing is put aside again')
})

test('a save that fails leaves the damaged file and its good lists where they are', async t => {
  const directory = await mkdtemp('/tmp/hd-chat-watch-')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const project = await realpath(directory), other = join(project, 'other')
  await mkdir(other)
  // The new file's name is longer than a disk takes, and the dated name of the old one is not.
  const file = join(directory, `${'c'.repeat(215)}.json`)
  const { LeadChatWatches } = await load()
  const damaged = partly(project, other), watches = new LeadChatWatches(file)
  await writeFile(file, damaged)
  await assert.rejects(watches.watch(project, 'demo:new'))
  assert.equal(await readFile(file, 'utf8'), damaged)
  assert.deepEqual([await watches.read(project), await watches.read(other)], [['demo:a', 'demo:b'], ['demo:c']])
})

test('a damaged file behind a link is not written over', async t => {
  const directory = await mkdtemp('/tmp/hd-chat-watch-')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const project = await realpath(directory), other = join(project, 'other'), file = join(directory, 'chats.json'), real = join(directory, 'elsewhere.json')
  await mkdir(other)
  const { LeadChatWatches } = await load()
  const damaged = partly(project, other), watches = new LeadChatWatches(file)
  await writeFile(real, damaged); await symlink(real, file)
  await watches.watch(project, 'demo:new')
  assert.equal(await readFile(real, 'utf8'), damaged)
  assert.deepEqual([await watches.read(project), await watches.read(other)], [['demo:a', 'demo:b', 'demo:new'], ['demo:c']])
  const [kept] = (await readdir(directory)).filter(name => name.includes('.damaged-'))
  assert.ok((await lstat(join(directory, kept!))).isSymbolicLink(), 'the link is what was put aside')
})
