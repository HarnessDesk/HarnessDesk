import { lstat, readFile, readdir } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import type { FoundRepository, ProjectRepositories, ProjectRepository } from '@harnessdesk/protocol'
import type { StateStore } from './state.js'

export const MAX_MEMBERS = 64
const KEY = 'projectRepositories'
const SKIP = new Set(['node_modules'])

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

/** A repository here is a folder with a `.git` directory; a `.git` file (a linked worktree or a submodule) is not one. */
const isRepository = async (path: string): Promise<boolean> => {
  try { return (await lstat(join(path, '.git'))).isDirectory() } catch { return false }
}

const branchOf = async (path: string): Promise<string | null> => {
  try {
    const head = (await readFile(join(path, '.git', 'HEAD'), 'utf8')).trim()
    return head.startsWith('ref: refs/heads/') ? head.slice('ref: refs/heads/'.length) : null
  } catch { return null }
}

const folderName = (anchor: string, path: string): string => {
  const inside = relative(anchor, path)
  return inside && !inside.startsWith('..') && !isAbsolute(inside) ? inside.split(sep).join('/') : basename(path)
}

const children = async (path: string): Promise<string[]> => {
  try {
    return (await readdir(path, { withFileTypes: true }))
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('.') && !SKIP.has(entry.name))
      .map(entry => join(path, entry.name))
  } catch { return [] }
}

/** Direct children that are repositories, and one level further inside children that are not. Filesystem only; never runs git. */
export const discoverRepositories = async (anchor: string): Promise<FoundRepository[]> => {
  const found: FoundRepository[] = []
  for (const child of await children(anchor)) {
    if (found.length >= MAX_MEMBERS) break
    const candidates = await isRepository(child) ? [child] : await children(child)
    for (const path of candidates) {
      if (found.length >= MAX_MEMBERS) break
      if (path !== child && !await isRepository(path)) continue
      found.push({ path, folder: folderName(anchor, path), branch: await branchOf(path) })
    }
  }
  return found.sort((a, b) => a.folder.localeCompare(b.folder))
}

const savedMembers = (state: StateStore, anchor: string): { decided: boolean; members: ProjectRepository[] } => {
  const saved = record(record(state.state.preferences[KEY])[anchor])
  if (!Array.isArray(saved['members'])) return { decided: false, members: [] }
  const members = saved['members'].flatMap(entry => {
    const item = record(entry)
    // Stored links can arrive from a backup: only an absolute path is ever read back, as at save.
    return typeof item['path'] === 'string' && isAbsolute(item['path']) && typeof item['folder'] === 'string' ? [{ path: item['path'], folder: item['folder'] }] : []
  })
  return { decided: true, members: members.slice(0, MAX_MEMBERS) }
}

export const readProjectRepositories = async (state: StateStore, anchor: string): Promise<ProjectRepositories> => {
  if (await isRepository(anchor)) return { anchor, kind: 'repository', members: [], found: [], decided: true }
  const { decided, members } = savedMembers(state, anchor)
  return { anchor, kind: 'folder', members, found: await discoverRepositories(anchor), decided }
}

export const saveProjectRepositories = async (state: StateStore, anchor: string, paths: readonly string[]): Promise<ProjectRepositories> => {
  if (paths.length > MAX_MEMBERS) throw new Error(`A project links at most ${MAX_MEMBERS} repositories.`)
  const members: ProjectRepository[] = []
  for (const path of paths) {
    if (!isAbsolute(path)) throw new Error(`The repository path must be absolute: ${path}`)
    if (!await isRepository(path)) throw new Error(`This folder is not a git repository: ${path}`)
    const folder = folderName(anchor, path)
    if (members.some(member => member.folder === folder)) throw new Error(`Two repositories have the same name: ${folder}`)
    members.push({ path, folder })
  }
  await state.setPreferences({ [KEY]: { ...record(state.state.preferences[KEY]), [anchor]: { members } } })
  return readProjectRepositories(state, anchor)
}

/** Every linked member of every remembered anchor; the host admits these as open roots. */
export const linkedMembers = (state: StateStore): { anchor: string; path: string }[] =>
  Object.keys(record(state.state.preferences[KEY])).flatMap(anchor => savedMembers(state, anchor).members.map(member => ({ anchor, path: member.path })))
