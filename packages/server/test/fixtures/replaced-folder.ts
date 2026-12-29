import { execFileSync } from 'node:child_process'
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import type { Session, SessionSummary } from '@harnessdesk/protocol'

import type { HostOptions } from '../../src/index.js'

import { tempDir } from '../scratch.js'
import { evidenceDesk, until } from './evidence-desk.js'

/**
 * A desk with one chat in a project folder of its own, and the ways another folder comes to stand at its path: what a
 * restore, a move to a new computer or a fresh clone leaves behind.
 */

export const CHANGED = /project folder changed or is no longer available/

export const gitIn = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=dev@example.com', '-c', 'user.name=Jane Doe', ...args], { encoding: 'utf8' }).trim()

/** A repository with one commit holding one file. */
export const makeProject = async (path: string, file: string, text: string): Promise<void> => {
  await mkdir(path, { recursive: true })
  gitIn(path, 'init', '-q', '-b', 'main')
  await writeFile(join(path, file), text)
  gitIn(path, 'add', '.')
  gitIn(path, 'commit', '-q', '-m', `add ${file}`)
}

export const replacedChat = async (t: TestContext, options: Partial<HostOptions> = {}) => {
  const desk = await evidenceDesk(t, options)
  const home = await realpath(tempDir('hd-replaced-'))
  const path = join(home, 'storefront')
  await makeProject(path, 'notes.txt', 'the first folder\n')
  await desk.host.call('workspace/open', { path })
  const made = await desk.host.call('session/create', { runtime: desk.runtime.info.id, options: { cwd: path } }) as Session
  const at = { runtime: desk.runtime.info.id, sessionId: made.id }
  const live = () => desk.runtime.sessions.get(made.id)!
  const heard: string[] = []
  desk.runtime.onSend = (_session, text) => { heard.push(text) }
  const say = (text: string) => desk.host.call('turn/send', { ...at, input: [{ type: 'text', text }] })
  // A first reply, finished, so that the conversation is listed like any other.
  await say('first')
  live().finish()
  /** Another repository at the same path: never the first folder's inode, which stands until this one is made. */
  const replace = async (): Promise<void> => {
    await rm(path, { recursive: true, force: true })
    await makeProject(path, 'other.txt', 'another folder\n')
  }
  const row = async (): Promise<SessionSummary | undefined> =>
    ((await desk.host.call('session/index', {})) as { data: SessionSummary[] }).data.find(one => one.id === made.id)
  const rowWhen = (test: (row: SessionSummary) => boolean, what: string): Promise<SessionSummary> =>
    until(async () => { const found = await row(); return found && test(found) ? found : null }, what, 15_000)
  return { ...desk, home, path, made, at, live, heard, say, replace, row, rowWhen }
}
