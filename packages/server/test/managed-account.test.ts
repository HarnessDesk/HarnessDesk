import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { PhoneSim } from '@harnessdesk/phone-link/sim'

import { fakeAccountService } from './fixtures/fake-account-service.js'
import { until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const fixture = new URL('./fixtures/managed-phone-rig.js', import.meta.url).pathname
const PASSPHRASE = 'placeholder words for a test'

test('a background host joins the account relay from its command line, keeps that across restarts, and stays out while locked', { timeout: 120_000 }, async t => {
  const service = await fakeAccountService()
  const home = tempDir('hd-managed-account-')
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, HARNESSDESK_HOME: home, HARNESSDESK_NO_UPDATE_CHECK: '1', HARNESSDESK_CLOUD_URL: service.url }
  const cli = (args: readonly string[], input = ''): Promise<string> => new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [fixture, home, ...args], { env, timeout: 40_000 }, (error, out, err) =>
      error ? reject(new Error(`${args.join(' ')}: ${err}${out}`)) : resolve(out))
    child.stdin?.end(input)
  })
  const unlock = () => cli(['--unlock', 'start'], `${PASSPHRASE}\n`)
  t.after(async () => { await cli(['stop']).catch(() => {}); await service.close() })
  const sealed = async () => (await readdir(home)).filter(name => name.endsWith('.sealed'))

  const unlocked = async (): Promise<unknown> => (JSON.parse(await cli(['status'])) as { unlocked?: unknown }).unlocked
  await unlock()
  assert.equal(await unlocked(), true)
  const signingIn = cli(['account', 'sign-in'])
  await until(() => service.calls.includes('/v1/desk-link/poll'))
  service.approved = true
  const said = await signingIn
  assert.match(said, /ABCD-EFGH/)
  assert.ok(said.includes(`${service.url}/link#code=ABCD-EFGH`))
  assert.match(said, /jane@example\.com/)
  assert.equal((await sealed()).length, 1)

  // Signed in is not reachable: each is its own choice, and so is letting phones in at all.
  await cli(['phone', 'on'])
  assert.equal(service.relay!.desks.length, 0)
  assert.equal((await PhoneSim.fromCode(/harnessdesk:\/\/\S+/.exec(await cli(['phone', 'pair']))![0])).offer!.invite, undefined)
  assert.match(await cli(['account', 'reachable', 'on']), /reach/i)
  await until(() => service.relay!.desks.length === 1)

  let url = ''
  for (let tries = 0; tries < 40; tries++) {
    url = /harnessdesk:\/\/\S+/.exec(await cli(['phone', 'pair']))![0]
    if ((await PhoneSim.fromCode(url)).offer!.invite) break
  }
  const phone = await PhoneSim.fromCode(url)
  assert.equal(phone.offer!.relay, service.relay!.url)
  const away = async (sim: PhoneSim) => sim.connect(`${service.relay!.url}/v1/phone/${service.relay!.deskId}`, phone.offer!.deskPub, { authorization: `Bearer ${await service.relay!.ticketFor(sim)}` })
  await away(phone)
  await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
  let id: string | undefined
  for (let tries = 0; !id && tries < 40; tries++) id = /Waiting for your answer:\n {2}(\S+)/.exec(await cli(['phone', 'list']))?.[1]
  await cli(['phone', 'allow', id!])
  await phone.next(m => m.t === 'enroll.ok')
  assert.equal((await phone.request('phone/sessions/list', {})).ok, true)
  assert.match(await cli(['phone', 'list']), /connected through your account/)

  // Unlocked again, the host is back on the relay by itself, and the phone needs no new code.
  await cli(['stop'])
  await unlock()
  await until(() => service.relay!.desks.length === 2)
  const back = await PhoneSim.create(phone.key, phone.offer)
  await away(back)
  await back.auth()
  await back.next(m => m.t === 'auth.ok')
  assert.equal(service.calls.filter(path => path === '/v1/desk-link/start').length, 1, 'no second sign-in')

  // Started without the passphrase it stays off the relay, and leaves what is sealed as it was.
  await cli(['stop'])
  const before = await readFile(join(home, (await sealed())[0]!))
  const asked = service.calls.length
  await cli(['start'])
  assert.equal(await unlocked(), false)
  await assert.rejects(cli(['account', 'sign-in']), /This host is locked/)
  assert.match(await cli(['phone', 'list']), /Jane’s phone/)
  assert.equal(service.relay!.desks.length, 2)
  assert.deepEqual(await readFile(join(home, (await sealed())[0]!)), before)
  assert.equal(service.calls.length, asked, 'a locked host asks the account service for nothing')

  await cli(['stop'])
  await unlock()
  await until(() => service.relay!.desks.length === 3)
  assert.match(await cli(['account', 'sign-out']), /not signed in/)
  assert.equal(service.signedOut, true)
})
