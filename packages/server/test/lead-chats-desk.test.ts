import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runtimeId, sessionId, type LeadProject } from '@harnessdesk/protocol'
import type { LeadPermissionCall } from '@harnessdesk/lead'
import { adoptLeadIncidents, leadIncidentFile, LeadDeskChats, type LeadListedProject } from '../src/lead/chats-desk.js'
import { folderPlace, type FolderPlace } from '../src/folder-place.js'
import { leadProjectOf } from '../src/lead/assembly.js'
import type { LeadChats } from '../src/lead/chats.js'

/** Controllers that only write down what reached them: which project a call is for is this file's whole subject. */
const rig = async (t: TestContext, followed: readonly string[] = []) => {
  const home = await realpath(await mkdtemp('/tmp/hd-lead-desk-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const at = async (name: string) => { const path = join(home, name); await mkdir(path, { recursive: true }); return path }
  const shop = await at('shop'), site = await at('site'), old = await at('old')
  const project: LeadProject = { ...leadProjectOf(shop) }
  // Where a folder is comes from the disk, unless a test has it silent.
  const silent = new Set<string>(), shut = new Set<string>()
  const place = async (path: string): Promise<FolderPlace> => silent.has(path) ? { state: 'silent', path } : folderPlace(path)
  let open: readonly { readonly name: string; readonly root: string }[] = [{ name: 'shop', root: shop }, { name: 'Site', root: site }]
  const folders = new Map<string, string>(), told: string[] = [], rooms: string[] = []
  const desk = new LeadDeskChats({
    selected: () => project, projects: () => Promise.all(open.map(async ({ name, root }) => { const { state, path } = await place(root); return { name, root: path, state } })), folder: id => folders.get(id) ?? null, place,
    followed: async () => followed.map(name => join(home, name)),
    open: (one) => {
      const name = one.path.split('/').at(-1)!; rooms.push(name)
      const say = (what: string) => (params: any) => { told.push(`${name} ${what} ${typeof params === 'string' ? params : params?.id ?? params?.text ?? ''}`.trim()) }
      return { inScope: async () => !shut.has(one.path), restore: async () => {}, close: async () => {}, idle: async () => {}, activities: async () => [{ id: `demo:${name}`, project: one.path, state: 'idle', stage: 'done' }],
        list: async (params: any) => { say('list')(params); return { items: [] } }, read: async (params: any) => { say('read')(params); return {} }, start: async (params: any) => { say('start')(params); return { id: 'demo:new' } },
        send: async (params: any) => { say('send')(params); return {} }, stop: async (params: any) => { say('stop')(params); return {} }, changed: (_runtime: string, session: string) => { say('changed')(session); return Promise.resolve() },
        canRead: async () => true, recovers: async () => false, workState: () => name, liveHeld: () => 1, effectsQueued: false,
        incidents: { waiting: (id: string) => id === `demo:${name}`, stop: async (id: string) => id === `demo:${name}`, cancel: () => { say('cancel')('') }, idle: async () => {} } } as unknown as LeadChats
    } })
  t.after(() => desk.close())
  await desk.restore()
  return { desk, project, shop, site, old, folders, told, rooms, silent, shut, close: (name: string) => { open = open.filter(one => one.name !== name) }, openAgain: (name: string) => { open = [...open, { name, root: join(home, name) }] },
    go: async (method: string, params: Record<string, unknown>) => { const found = await desk.target({ method, params } as unknown as LeadPermissionCall); return found && { project: found.project.path, params: found.call.params as Record<string, unknown> } } }
}

test('a call goes to the project it names, by the name the person knows it by, and to no other folder', async t => {
  const r = await rig(t)
  assert.deepEqual(await r.go('lead/chat/start', { text: 'Fix it' }), { project: r.shop, params: { text: 'Fix it' } }, 'nobody named one')
  assert.deepEqual(await r.go('lead/chat/start', { text: 'Fix it', project: 'shop' }), { project: r.shop, params: { text: 'Fix it' } }, 'the selected one needs no name')
  for (const name of ['Site', 'site ', 'SITE']) assert.deepEqual(await r.go('lead/chat/start', { text: 'Fix it', project: name }), { project: r.site, params: { text: 'Fix it', project: r.site } }, name)
  assert.deepEqual(await r.go('lead/chat/start', { text: 'Fix it', project: r.site }), { project: r.site, params: { text: 'Fix it', project: r.site } }, 'asked again at the next step, it stays')
  for (const name of ['old', r.old, '/', '../site', '']) assert.equal(await r.go('lead/chat/list', { project: name }), null, `${name} is no open project`)
  r.close('Site')
  assert.equal(await r.go('lead/chat/list', { project: 'Site' }), null, 'closed since')
})

test('a chat is answered by its own project, a move stays in it, and a chat elsewhere is the selected project’s to refuse', async t => {
  const r = await rig(t)
  r.folders.set('demo:here', r.shop); r.folders.set('demo:there', r.site); r.folders.set('demo:closed', r.old)
  for (const method of ['lead/chat/read', 'lead/chat/send', 'lead/chat/stop']) {
    assert.equal((await r.go(method, { id: 'demo:here' }))?.project, r.shop)
    assert.equal((await r.go(method, { id: 'demo:there' }))?.project, r.site)
    assert.equal((await r.go(method, { id: 'demo:closed' }))?.project, r.shop)
    assert.equal((await r.go(method, { id: 'demo:unknown' }))?.project, r.shop)
  }
  assert.deepEqual(await r.go('lead/chat/start', { text: 'Go on', moveFrom: 'demo:there', project: 'shop' }), { project: r.site, params: { text: 'Go on', moveFrom: 'demo:there', project: r.site } })
  assert.deepEqual(await r.go('lead/chat/start', { text: 'Go on', moveFrom: 'demo:here', project: 'Site' }), { project: r.shop, params: { text: 'Go on', moveFrom: 'demo:here' } })
  assert.equal(await r.desk.canRead('demo:there'), true)
  assert.equal(await r.desk.canRead('demo:closed'), false, 'a project the person closed is not read')
  await r.desk.read({ id: 'demo:there' } as never); await r.desk.send({ id: 'demo:there', text: 'x' } as never); await r.desk.stop({ id: 'demo:here' } as never)
  assert.equal((await r.desk.start({ text: 'New', project: r.site })).project, 'Site', 'the answer names a project that is not the selected one')
  assert.equal((await r.desk.start({ text: 'New' })).project, undefined)
  assert.throws(() => r.desk.list({ project: r.old }), /outside the selected scope/, 'only what the desk resolved is a folder')
  assert.deepEqual(r.told, ['site read demo:there', 'site send demo:there', 'shop stop demo:here', 'site start New', 'shop start New'])
})

test('a followed project the person opens again is watched again from its first news', async t => {
  const r = await rig(t, ['old', 'site'])
  r.folders.set('demo:closed', r.old)
  assert.deepEqual(r.rooms, ['shop', 'site'])
  await r.desk.changed(runtimeId('demo'), sessionId('closed')); assert.deepEqual(r.told, [], 'not open yet')
  r.openAgain('old')
  await r.desk.changed(runtimeId('demo'), sessionId('closed'))
  assert.deepEqual([r.rooms, r.told], [['shop', 'site', 'old'], ['old changed closed']])
})

test('moving the selected project keeps the earlier one watched, with its waiting chats', async t => {
  const r = await rig(t)
  r.folders.set('demo:one', r.shop); r.folders.set('demo:two', r.site)
  Object.assign(r.project, leadProjectOf(r.site)); r.desk.select()
  assert.deepEqual(r.rooms, ['shop', 'site'])
  void r.desk.changed(runtimeId('demo'), sessionId('one')); void r.desk.changed(runtimeId('demo'), sessionId('two'))
  assert.deepEqual(r.told, ['shop changed one', 'site changed two'], 'each told at once, while the host handles the event; nothing cancelled')
  assert.equal(r.desk.incidents.waiting('demo:shop'), true)
  assert.equal(await r.desk.incidents.stop('demo:shop'), true)
  assert.equal(r.desk.liveHeld(), 2)
  assert.deepEqual((await r.desk.activities()).map(one => one.id), ['demo:site', 'demo:shop'])
  assert.equal((await r.go('lead/chat/start', { text: 'More' }))?.project, r.site)
})

test('after a restart every open project with a followed chat is watched again, and a closed one is not', async t => {
  const r = await rig(t, ['site', 'old'])
  assert.deepEqual(r.rooms, ['shop', 'site'])
})

test('a look that names no project is about the selected one', async t => {
  const r = await rig(t)
  assert.deepEqual((await r.go('goal/list', {}))?.params, { root: r.shop })
  assert.deepEqual((await r.go('flow/executions', {}))?.params, { project: r.shop })
  assert.deepEqual((await r.go('flow/executions', { team: 'team-1' }))?.params, { team: 'team-1' })
  assert.deepEqual((await r.go('library/read', { id: 'x' }))?.params, { id: 'x', cwd: r.shop })
  assert.deepEqual((await r.go('goal/list', { root: '/elsewhere' }))?.params, { root: '/elsewhere' }, 'a named one is left for the permission rules')
})

test('the one stuck-chat record of an earlier desk goes to the project it was for, once', async t => {
  const home = await mkdtemp('/tmp/hd-lead-adopt-')
  t.after(() => rm(home, { recursive: true, force: true }))
  const before = join(home, 'incidents.json'), project = leadProjectOf('/work/shop'), after = leadIncidentFile(home, project)
  adoptLeadIncidents(home)
  assert.equal(existsSync(join(home, 'incidents')), false, 'nothing to do, nothing made')
  await writeFile(before, '{broken'); adoptLeadIncidents(home)
  assert.equal(existsSync(before), true)
  const kept = JSON.stringify({ version: 1, project: '/work/shop', records: [] })
  await writeFile(before, kept); adoptLeadIncidents(home)
  assert.equal(await readFile(after, 'utf8'), kept); assert.equal(existsSync(before), false)
  await writeFile(before, JSON.stringify({ version: 1, project: '/work/shop', records: ['later'] })); adoptLeadIncidents(home)
  assert.equal(await readFile(after, 'utf8'), kept, 'the project’s own record is never replaced')
})

test('a project that cannot be worked in now is refused by name, for a look, a start and a chat of it', async t => {
  const r = await rig(t)
  r.folders.set('demo:there', r.site)
  const asked: readonly (readonly [string, Record<string, unknown>])[] = [['lead/chat/list', { project: 'Site' }], ['lead/chat/start', { text: 'Fix it', project: 'site' }],
    ['lead/chat/start', { text: 'Go on', moveFrom: 'demo:there' }], ['lead/chat/read', { id: 'demo:there' }], ['lead/chat/send', { id: 'demo:there', text: 'x' }], ['lead/chat/stop', { id: 'demo:there' }]]
  const every = async (code: string | null) => {
    for (const [method, params] of asked) {
      if (code) await assert.rejects(r.go(method, params), (error: { wireCode?: unknown }) => error.wireCode === code, `${method}: ${code}`)
      else assert.equal((await r.go(method, params))?.project, r.site, method)
    }
    assert.equal((await r.go('lead/chat/list', { project: 'shop' }))?.project, r.shop, 'the selected one is not touched by it')
    assert.equal((await r.go('lead/chat/list', {}))?.project, r.shop)
  }
  await every(null)
  r.shut.add(r.site); await every('lead-project-not-open')
  r.silent.add(r.site); await every('lead-project-silent')
  assert.equal(await r.desk.canRead('demo:there'), false)
  r.silent.clear(); r.shut.clear(); await rm(r.site, { recursive: true }); await every('lead-project-gone')
  assert.equal(await r.desk.canRead('demo:there'), false); assert.equal(await r.desk.folderOf('demo:there'), null)
  assert.equal(await r.go('lead/chat/list', { project: 'old' }), null, 'a name that is not on the list is still unknown')
  await mkdir(r.site); await every(null)
})

/** A desk with a list of its own, where only the projects and what is opened matter. */
const listed = (t: TestContext, r: Awaited<ReturnType<typeof rig>>, projects: readonly LeadListedProject[], followed: readonly string[] = []) => {
  const rooms: string[] = []
  const desk = new LeadDeskChats({ selected: () => r.project, projects: async () => projects, folder: () => null, followed: async () => followed,
    open: one => { rooms.push(one.path); return { inScope: async () => true, restore: async () => {}, close: async () => {}, idle: async () => {} } as unknown as LeadChats } })
  t.after(() => desk.close())
  return { desk, rooms }
}

test('a name in another spelling is the project that is there, not one that is gone', async t => {
  const r = await rig(t), list = (project: string) => ({ method: 'lead/chat/list', params: { project } }) as unknown as LeadPermissionCall
  const { desk } = listed(t, r, [{ name: 'Web App', root: r.old, state: 'gone' }, { name: 'web app', root: r.site, state: 'there' }])
  assert.equal((await desk.target(list('WEB APP')))?.project.path, r.site)
  await assert.rejects(desk.target(list('Web App')), (error: { wireCode?: unknown }) => error.wireCode === 'lead-project-gone', 'its own spelling is the gone one')
})

test('a followed project whose folder is gone is not watched; one that does not answer is', async t => {
  const r = await rig(t)
  for (const [state, want] of [['gone', [r.shop]], ['silent', [r.shop, r.site]]] as const) {
    const { desk, rooms } = listed(t, r, [{ name: 'site', root: r.site, state }], [r.site])
    await desk.restore()
    assert.deepEqual(rooms, want, state)
  }
})
