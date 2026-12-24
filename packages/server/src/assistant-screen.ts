import { realpath } from 'node:fs/promises'
import { relative, resolve } from 'node:path'

import { leadContainsSecret } from './lead/secrets.js'
import { holdsCredentials, withoutSecretHunks } from './phone-thread.js'

/**
 * What a built-in reading tool found, as an assistant may have it.
 *
 * A project folder has the person's own credentials beside the code, and what
 * an assistant reads goes to its provider. So these tools answer an assistant
 * the way a task's changes are shown to one: a file that holds credentials
 * keeps its contents, and so does a line or a hunk with one in it. Its name is
 * still given. A plugin the person installed answers under what they let that
 * plugin do.
 */

const WITHHELD = 'This looks like it holds a password, a key or a token, so HarnessDesk does not pass it on. An agent in a task can work with it.'
const refused = (): never => { throw Object.assign(new Error(WITHHELD), { wireCode: 'refused' }) }

const note = (count: number, one: string, more: string): string =>
  count === 0 ? '' : `\n\n[${count} ${count === 1 ? one : more} left out: ${count === 1 ? 'it looks' : 'they look'} like a password, a key or a token]`

const byLine = (text: string, keeps: (line: string) => boolean): string => {
  const lines = text.split('\n')
  const kept = lines.filter(keeps)
  return kept.join('\n') + note(lines.length - kept.length, 'line', 'lines')
}

/** `./path:line:text`, as ripgrep prints a match. A line that is not one is judged whole. */
const matchKept = (line: string): boolean => {
  const match = /^(.+?):\d+:(.*)$/.exec(line)
  return !(match && holdsCredentials(match[1]!)) && !leadContainsSecret(match ? match[2] : line)
}

/** Every path a file's part of a patch names, before its first hunk. */
const named = (file: string): string[] => [...(file.split(/^@@/m)[0] ?? '').matchAll(/^(?:---|\+\+\+|(?:rename|copy) (?:from|to)|diff --\w+) (.+)$/gm)]
  .flatMap(match => [match[1]!, ...match[1]!.split(' ')].map(path => path.replace(/^"|"$/g, '')))

const patchKept = (text: string): string => {
  let left = 0
  const files = text.split(/^(?=diff --)/m).map(file => {
    const body = file.search(/^@@/m)
    if (body < 0) return file
    // A merge in progress has hunks of three sides (`@@@`), which are kept or left out together.
    const kept = named(file).some(holdsCredentials) || (/^@@@/m.test(file) && leadContainsSecret(file))
      ? file.slice(0, body) : withoutSecretHunks(file, leadContainsSecret)
    if (kept.length < file.length) left++
    return kept
  })
  return files.join('') + (left > 0 ? `\n\n[Changes in ${left} ${left === 1 ? 'file' : 'files'} left out: they look like a password, a key or a token]` : '')
}

/** The answer of a built-in tool, without what holds a credential; refused when that is all of it. */
export async function screenBuiltInAnswer(tool: string, args: Readonly<Record<string, unknown>>, project: string | null, text: string): Promise<string> {
  switch (tool) {
    case 'read_file': case 'list_directory': {
      const path = typeof args['path'] === 'string' ? args['path'] : '.'
      const root = project ?? '/'
      const full = resolve(root, path)
      // By the name asked for, and by where a link of that name leads.
      const real = await realpath(full).catch(() => full)
      if ([path, relative(root, full), relative(root, real)].some(holdsCredentials)) return refused()
      return tool === 'read_file' && leadContainsSecret(text) ? refused() : text
    }
    case 'search_text': return byLine(text, matchKept)
    case 'git_log': return byLine(text, line => !leadContainsSecret(line))
    case 'git_diff': return patchKept(text)
    default: return text
  }
}
