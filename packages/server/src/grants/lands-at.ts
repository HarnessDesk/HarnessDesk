import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

const isLink = (path: string): boolean => {
  try { return lstatSync(path).isSymbolicLink() } catch { return false }
}

/**
 * Where a file named `path` lands, every link on the way followed: the real path of its deepest parent that exists, then the rest of
 * its name. A name is read as the file system reads it, so a `..` after a link goes up from where the link leads, which a string does
 * not do. Null where that cannot be said: a link on the way that leads nowhere (or round in a circle) is not a place, and a file made
 * through it lands wherever the link comes to point. A folder a conversation is limited to is stored by its real path, so a file is
 * read against it by the same.
 */
export const landsAt = (path: string): string | null => {
  let head = path
  const tail: string[] = []
  while (!existsSync(head) && dirname(head) !== head) {
    if (isLink(head)) return null
    tail.unshift(basename(head))
    head = dirname(head)
  }
  try {
    return join(realpathSync(head), ...tail)
  } catch {
    return null
  }
}
