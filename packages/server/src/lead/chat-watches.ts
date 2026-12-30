import { realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { keepFileAside } from '../home-file.js'
import { readSavedJson, writeAtomicJson, writeSavedJson } from './bounded-json.js'

/** What is read back is more than every project's list at every limit takes, so a list that was written is never too long to read. */
const MAX_IDS = 64, MAX_PROJECTS = 256, MAX_BYTES = 48 * 1024 * 1024
const validId = (id: unknown): id is string => typeof id === 'string' && id.length <= 300 && id.indexOf(':') > 0 && !id.endsWith(':')
const validIds = (ids: unknown): ids is readonly string[] => Array.isArray(ids) && ids.length <= MAX_IDS && ids.every(validId) && new Set(ids).size === ids.length

/** Each project's bounded wake targets. These ids confer no authority:
 * every event still rechecks the ordinary session's current project and policy. */
export class LeadChatWatches {
  #tail: Promise<unknown> = Promise.resolve()
  constructor(private readonly file: string, private readonly noted: (text: string) => void = () => {}) {}

  /**
   * Every project's list, the one used last at the end. An earlier desk's file holds one project. A list that cannot be
   * read is left out and said in the desk's log; the others stand, and `damaged` says that there was one. A file that
   * could not be read just now throws, so nothing is written over it.
   */
  async #all(): Promise<{ readonly all: Map<string, readonly string[]>; readonly damaged: boolean }> {
    const read = await readSavedJson(this.file, MAX_BYTES, 2), all = new Map<string, readonly string[]>()
    if (read.kind === 'missing') return { all, damaged: false }
    if (read.kind === 'io') throw new Error(`The Lead's list of followed chats could not be read just now (${read.code}).`)
    const value = (read.kind === 'value' ? read.value : null) as Record<string, unknown> | null
    const entries: unknown = value?.['version'] === 1 ? [{ project: value['project'], ids: value['ids'] }] : value?.['version'] === 2 ? value['projects'] : null
    let damaged = !Array.isArray(entries)
    for (const entry of (Array.isArray(entries) ? entries : []) as unknown[]) {
      const { project, ids } = (entry && typeof entry === 'object' ? entry : {}) as { project?: unknown; ids?: unknown }
      if (typeof project !== 'string' || project.length > 4096 || !isAbsolute(project) || all.has(project) || !validIds(ids)) damaged = true
      else all.set(project, ids)
    }
    if (damaged) this.noted('Part of the Lead\'s list of followed chats could not be read and was left out.')
    return { all, damaged }
  }
  async #read(project: string): Promise<readonly string[]> {
    try {
      if (await realpath(project) !== project) return []
      return (await this.#all()).all.get(project) ?? []
    } catch { return [] }
  }

  async read(project: string): Promise<readonly string[]> {
    await this.#tail
    return this.#read(project)
  }
  /** The projects with a followed chat, as they were written. */
  async projects(): Promise<readonly string[]> {
    await this.#tail
    return [...(await this.#all().then(({ all }) => all, () => new Map<string, readonly string[]>()))].filter(([, ids]) => ids.length > 0).map(([project]) => project)
  }

  watch(project: string, id: string): Promise<void> {
    const write = this.#tail.then(async () => {
      if (!validId(id) || project.length > 4096 || await realpath(project) !== project) throw new Error('Invalid Lead chat watch target.')
      const { all, damaged } = await this.#all(), previous = all.get(project) ?? []
      const ids = [...previous.filter(value => value !== id), id].slice(-MAX_IDS)
      if (!damaged && JSON.stringify(previous) === JSON.stringify(ids)) return
      all.delete(project); all.set(project, ids)
      while (all.size > MAX_PROJECTS) {
        all.delete(all.keys().next().value!)
        this.noted(`The Lead follows chats in ${MAX_PROJECTS} projects at most, so the one used longest ago is not followed any more.`)
      }
      // A damaged file goes aside, whole, only as the new one takes its place: until then its good lists are read from it,
      // and a save that fails leaves it there. A link goes aside itself, so the file it leads to is not written over.
      await (damaged ? writeAtomicJson : writeSavedJson)(this.file, { version: 2, projects: [...all].map(([project, ids]) => ({ project, ids })) }, async () => {
        if (await realpath(project) !== project) throw new Error('Lead chat project changed.')
        if (damaged) keepFileAside(this.file)
      })
    })
    this.#tail = write.catch(() => {})
    return write
  }
}
