import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Comparison, PictureEngine } from '@harnessdesk/cordis-host'
import type { PlayInput, ScopeQuery } from '@harnessdesk/protocol'
import type { EvidenceStore } from './evidence/store.js'
import { tipOf } from './evidence/revision.js'
import { errnoOf } from './errno.js'
import type { FindingsPlane } from './findings/plane.js'
import { playInput } from './findings/play.js'
import { dimensions, sheet } from './picture-sheet.js'

interface Caller {
  goal: string | null | undefined
  binding(): { run: string; seat: string; goal: string; project: string }
  cwd: string
  pin: string | undefined
  turn: string
}

function owner(scope: ScopeQuery) {
  if (!scope.runtime || !scope.sessionId) throw new Error('Choose a conversation.')
  return createHash('sha256').update(JSON.stringify([scope.runtime, scope.sessionId])).digest('hex')
}
const key = (hash: string) => 'conversation:' + hash
const idPattern = /^([0-9a-f]{64})-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/
const filePattern = /^([0-9a-f-]{36})-([A-Za-z0-9_-]{1,64})\.png$/
const prefix = 'data:image/png;base64,'

/** Only a host-minted digest addresses a folder. Even a name lookup selects an existing directory entry. */
export class Pictures implements PictureEngine {
  constructor(private store: EvidenceStore, private plane: FindingsPlane, private caller: (scope: ScopeQuery) => Caller) {}
  private tails = new Map<string, Promise<unknown>>()

  private async serial<T>(hash: string, work: () => Promise<T>) {
    const result = (this.tails.get(hash) ?? Promise.resolve()).then(work, work)
    this.tails.set(hash, result)
    try { return await result } finally { if (this.tails.get(hash) === result) this.tails.delete(hash) }
  }

  async forget(scope: ScopeQuery) {
    const hash = owner(scope)
    await this.serial(hash, () => rm(this.store.folderOf(key(hash)), { recursive: true, force: true }))
  }

  private async resolve(hash: string, refs: readonly string[]) {
    if (!refs.length) return []
    const folder = this.store.folderOf(key(hash))
    const entries = await readdir(folder, { withFileTypes: true }).catch((error: unknown) => {
      if (errnoOf(error) === 'ENOENT') return []
      throw error
    })
    const saved = entries.flatMap(entry => {
      const match = entry.isFile() && filePattern.exec(entry.name)
      if (!match) return []
      return [{ id: hash + '-' + match[1], name: match[2]!, path: join(folder, entry.name) }]
    })
    return refs.map(ref => {
      if (typeof ref !== 'string') throw new Error('Give saved picture ids or names.')
      const matches = saved.filter(picture => picture.id === ref || picture.name === ref)
      if (matches.length === 1) return matches[0]!
      const names = [...new Set(saved.map(picture => picture.name))].sort()
      const reason = matches.length ? `Ambiguous picture name ${JSON.stringify(ref)}. Use a picture id.`
        : `Unknown picture ${JSON.stringify(ref)}.`
      throw new Error(reason + (names.length ? ` Saved names: ${names.join(', ')}.` : ' No saved pictures in this conversation.'))
    })
  }

  async read(id: string, reveal = false) {
    const match = idPattern.exec(id)
    if (!match) throw new Error('Choose a saved picture.')
    const picture = (await this.resolve(match[1]!, [id]))[0]!
    return { ...picture, url: reveal ? '' : prefix + (await readFile(picture.path)).toString('base64') }
  }

  private async write(hash: string, bytes: Buffer, value: string) {
    if (typeof value !== 'string' || !value.trim() || value.length > 128) throw new Error('Give the picture a short name.')
    const name = value.replace(/\.png$/i, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'picture'
    dimensions(bytes)
    const folder = this.store.folderOf(key(hash))
    await mkdir(folder, { recursive: true, mode: 0o700 })
    if (!(await lstat(folder)).isDirectory()) throw new Error('Invalid picture folder.')
    const uuid = randomUUID(), path = join(folder, uuid + '-' + name + '.png')
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
    return { id: hash + '-' + uuid, name, path }
  }

  async save(url: string, name: string, scope: ScopeQuery) {
    const hash = owner(scope)
    return this.serial(hash, () => {
      this.caller(scope)
      if (typeof url !== 'string' || !url.startsWith(prefix) || url.length > 48_000_000) throw new Error('Expected a PNG screenshot up to 36 MB.')
      return this.write(hash, Buffer.from(url.slice(prefix.length), 'base64'), name)
    })
  }

  async compare(input: Comparison, scope: ScopeQuery) {
    const hash = owner(scope)
    return this.serial(hash, async () => {
      this.caller(scope)
      const { pictures, labels, markChanges, saveAs = 'comparison' } = input
      if (!Array.isArray(pictures) || pictures.length < 2 || pictures.length > 9 || !Array.isArray(labels) || labels.length !== pictures.length)
        throw new Error('Give 2–9 saved pictures and one label for each.')
      const buffers: Buffer[] = []
      let bytes = 0
      for (const picture of await this.resolve(hash, pictures)) {
        const buffer = await readFile(picture.path)
        if ((bytes += buffer.length) > 72_000_000) throw new Error('Choose smaller pictures.')
        buffers.push(buffer)
      }
      const { png, ...diff } = sheet(buffers, labels, markChanges)
      return { ...await this.write(hash, png, saveAs), ...diff, url: prefix + png.toString('base64') }
    })
  }

  findings(scope: ScopeQuery, turn?: string) {
    return this.plane.conversationPlay(key(owner(scope)), turn)
  }

  async report(input: PlayInput, errors: string[], scope: ScopeQuery) {
    const hash = owner(scope)
    return this.serial(hash, async () => {
      const data = playInput(input)
      const { goal, binding, pin, cwd, turn } = this.caller(scope)
      const held = goal ? binding() : undefined
      const pictures = (await this.resolve(hash, data.pictures)).map(picture => picture.id)
      const commit = pin ?? await tipOf(cwd, null)
      const consoleErrors = errors.slice(-10).map(error => error.slice(0, 512))
      return this.plane.raisePlay(held?.project ?? key(hash), held?.run ?? key(hash), {
        ...data, pictures, commit, turn, consoleErrors, tester: held?.seat ?? 'Tester',
      }, () => {
        const live = this.caller(scope)
        if (live.goal !== goal || (held && live.binding().run !== held.run)) throw new Error('The active run changed.')
      })
    })
  }
}
