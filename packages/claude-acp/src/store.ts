import { lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'

/**
 * Claude Code's own conversation store, and the one thing this bridge writes
 * to it: removing a conversation the user asked to delete.
 *
 * The layout, as the base bridge spells it:
 *
 * ```
 * ~/.claude/projects/<cwd with every non-alphanumeric turned into ->/
 *   <session id>.jsonl     the transcript
 *   <session id>/          sidecar files, when the session has any
 * ```
 *
 * Two rules, and they are the whole module. **Nothing is edited** — a bridge
 * that rewrote another application's records would break the moment that
 * application changed them; a whole conversation moved out of the way breaks
 * nothing, because the only thing that reads it is the entry it was named by.
 * And **nothing is erased**: what is removed goes to the user's Trash, so a
 * confirmation misread at midnight costs a drag back out rather than the
 * work. That is also the honest reading of "delete" on a desktop — the
 * Finder's delete has meant this since 1984.
 *
 * The session id alone is enough to find it. Claude Code keys transcripts by
 * project directory, and a delete request carries no cwd, so the projects
 * tree is scanned; the ids are UUIDs and every match is the same conversation.
 */

/**
 * Where Claude Code keeps everything, read at call time rather than at import
 * — the bridge is started with `CLAUDE_CONFIG_DIR` set by whoever ran it.
 */
export const claudeConfigDir = (): string =>
  process.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude')

/** A session id shaped like the ones Claude Code mints, and nothing else. */
const SESSION_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/

/**
 * Everything Claude Code holds for one session: the transcript, and the
 * sidecar directory beside it when the session has one. Empty when the agent
 * never wrote anything for that id, which is the ordinary case for a session
 * opened and closed without a turn.
 */
export const sessionFiles = (
  sessionId: string,
  configDir = claudeConfigDir(),
  bestEffort = false,
): readonly string[] => {
  // A traversal dressed as a session id must not reach outside the tree.
  if (!SESSION_ID.test(sessionId)) return []
  const root = join(configDir, 'projects')
  let projects: readonly string[]
  try {
    projects = readdirSync(root)
  } catch (error) {
    if (bestEffort) return []
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && absent(root)) {
      // The default home is created lazily. A missing custom location may
      // be on a disconnected disk, even without a symlink to give it away.
      if (resolve(configDir) !== join(homedir(), '.claude') && absent(configDir)) {
        throw new Error('The configured conversation home is unavailable. Reconnect its disk or restore the folder, then retry.', { cause: error })
      }
      return []
    }
    throw error
  }
  const sidecars: string[] = []
  const transcripts: string[] = []
  for (const name of projects) {
    const project = join(root, name)
    try {
      if (!statSync(project, { throwIfNoEntry: false })?.isDirectory()) {
        if (!bestEffort) absent(project)
        continue
      }
      const transcript = join(project, `${sessionId}.jsonl`)
      if (bestEffort ? taken(transcript) : !absent(transcript)) transcripts.push(transcript)
      if (bestEffort) continue
      const sidecar = join(project, sessionId)
      if (!absent(sidecar)) sidecars.push(sidecar)
    } catch (error) {
      if (!bestEffort) throw error
    }
  }
  // Keep the transcript in its project until all sidecars are in the Trash.
  return [...sidecars, ...transcripts]
}

/** A missing entry through a broken link is evidence of an unavailable store. */
const absent = (path: string): boolean => {
  for (let current = path; ; current = dirname(current)) {
    const entry = lstatSync(current, { throwIfNoEntry: false })
    if (entry?.isSymbolicLink()) {
      try { realpathSync(current) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        throw new Error(`The conversation store link at ${current} is unavailable. Restore the link or reconnect its disk, then retry.`, { cause: error })
      }
    }
    if (entry || dirname(current) === current) return current !== path || entry === undefined
  }
}

/**
 * Moves paths into the user's Trash and answers with the ones that moved.
 *
 * A rename within the same volume, which is what the Trash is for anything
 * under the home directory. A name already taken there gets a numbered
 * suffix rather than overwriting whatever is sitting in the Trash — the whole
 * point of this function is that nothing is destroyed.
 */
export const trash = (paths: readonly string[], home = homedir()): readonly string[] => {
  if (paths.length === 0) return []
  const dir = join(home, '.Trash')
  mkdirSync(dir, { recursive: true })
  const moved: { source: string; destination: string }[] = []
  try {
    for (const source of paths) {
      const destination = freeName(dir, basename(source))
      try {
        renameSync(source, destination)
      } catch (error) {
        // ENOENT can also mean the Trash directory disappeared.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' && absent(source)) continue
        throw error
      }
      moved.push({ source, destination })
    }
  } catch (error) {
    const stillInTrash: string[] = []
    for (const { source, destination } of moved.reverse()) {
      try {
        if (taken(source)) throw new Error('The original path is occupied.')
        renameSync(destination, source)
      } catch {
        stillInTrash.push(destination)
      }
    }
    if (stillInTrash.length) {
      throw new Error(`Some files stayed in the Trash: ${stillInTrash.join(', ')}. Retry to move the remaining files. ${String(error)}`, { cause: error })
    }
    throw error
  }
  return moved.map(({ source }) => source)
}

const freeName = (dir: string, name: string): string => {
  let candidate = join(dir, name)
  if (!taken(candidate)) return candidate
  const extension = extname(name)
  const stem = extension ? name.slice(0, -extension.length) : name
  for (let n = 2; n < 1000; n += 1) {
    candidate = join(dir, `${stem} ${n}${extension}`)
    if (!taken(candidate)) return candidate
  }
  return join(dir, `${stem} ${Date.now()}${extension}`)
}

const taken = (path: string): boolean => {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined
}

/** Metadata only; sidecar directories are not conversation bodies. */
export const sourceOf = (id: string, configDir = claudeConfigDir()) => {
  const path = sessionFiles(id, configDir, true)[0]
  if (!path) return null
  try { const facts = statSync(path); return { path, mtimeMs: facts.mtimeMs, size: facts.size } }
  catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null
    throw error
  }
}
