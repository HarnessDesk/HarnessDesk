import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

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
