import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { AcpConnection } from '../src/index.js'

/**
 * An agent starts from the base environment the host gives it, read at every
 * spawn, and never from the rest of `process.env`: that is where every other
 * vendor's key is on a desk launched from a terminal.
 */
test('the agent starts from baseEnv, re-read at every start, with env and withEnv on top', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-base-env-'))
  const agent = join(dir, 'agent.mjs')
  const dump = join(dir, 'env.json')
  // Writes what it was started with to the file named in its arguments, then waits to be stopped.
  await writeFile(
    agent,
    [
      "import { writeFileSync } from 'node:fs'",
      'writeFileSync(process.argv[2], JSON.stringify(process.env))',
      'setInterval(() => {}, 1000)',
    ].join('\n'),
  )
  process.env['HD_TEST_OTHER_VENDOR_KEY'] = 'placeholder-other-vendor'
  let generation = 0
  const connection = new AcpConnection({
    command: process.execPath,
    args: [agent, dump],
    baseEnv: () => ({ PATH: process.env['PATH'], HD_TEST_GENERATION: String(++generation) }),
    env: () => ({ HD_TEST_OWN: 'own' }),
  })
  connection.withEnv({ HD_TEST_EXTRA: 'extra' })
  const read = async (): Promise<Record<string, string>> => {
    for (let i = 0; i < 500; i += 1) {
      try {
        return JSON.parse(await readFile(dump, 'utf8')) as Record<string, string>
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }
    throw new Error('the agent never wrote its environment')
  }
  try {
    assert.equal(await connection.start(), true)
    const first = await read()
    assert.equal(first['HD_TEST_OTHER_VENDOR_KEY'], undefined, 'nothing outside the base')
    assert.equal(first['PATH'], process.env['PATH'])
    assert.equal(first['HD_TEST_OWN'], 'own')
    assert.equal(first['HD_TEST_EXTRA'], 'extra')
    assert.equal(first['HD_TEST_GENERATION'], '1')
    await connection.stop()
    await rm(dump, { force: true })
    assert.equal(await connection.start(), true)
    assert.equal((await read())['HD_TEST_GENERATION'], '2', 'read again for the next process')
  } finally {
    delete process.env['HD_TEST_OTHER_VENDOR_KEY']
    await connection.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test('without baseEnv the agent still inherits the host environment, as before', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-base-env-'))
  const agent = join(dir, 'agent.mjs')
  const dump = join(dir, 'env.json')
  await writeFile(agent, ["import { writeFileSync } from 'node:fs'", 'writeFileSync(process.argv[2], JSON.stringify(process.env))', 'setInterval(() => {}, 1000)'].join('\n'))
  process.env['HD_TEST_INHERITED'] = 'inherited'
  const connection = new AcpConnection({ command: process.execPath, args: [agent, dump] })
  try {
    await connection.start()
    let env: Record<string, string> | undefined
    for (let i = 0; i < 500 && !env; i += 1) {
      try { env = JSON.parse(await readFile(dump, 'utf8')) as Record<string, string> } catch { await new Promise((resolve) => setTimeout(resolve, 20)) }
    }
    assert.equal(env?.['HD_TEST_INHERITED'], 'inherited')
  } finally {
    delete process.env['HD_TEST_INHERITED']
    await connection.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
