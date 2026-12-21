import { createHash } from 'node:crypto'
import { readFile, readdir, readlink } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * A plugin package's digest: what an index entry names, what an install from
 * the index is held to, and what a project pin compares with.
 *
 * Every file and link in the folder, by its path, and nothing about the
 * computer that holds it: no times, owners or modes, so the same package has
 * the same digest wherever it was unpacked. Directories count only through
 * what is in them. Left out: the folder's `.git` and the two records an
 * install writes beside the plugin (`.harnessdesk-source.json` and
 * `.harnessdesk-install.json`), all at its root.
 *
 * Written out, for an index's author: walk the folder; for each file write
 * `F`, a space, its path from the folder with `/` between names, a NUL byte,
 * the SHA-256 of its bytes in hex, and a newline; for each symbolic link write
 * `L`, a space, its path, a NUL byte, the link's target as written, and a
 * newline. Sort those lines by path, byte by byte, and the digest is
 * `sha256:` and the SHA-256 of all of them together, in hex.
 */
export const LEFT_OUT = new Set(['.git', '.harnessdesk-source.json', '.harnessdesk-install.json'])

export const packageDigest = async (directory: string): Promise<string> => {
  const lines: { readonly path: string; readonly line: string }[] = []
  const walk = async (at: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(at, { withFileTypes: true })) {
      if (prefix === '' && LEFT_OUT.has(entry.name)) continue
      const path = `${prefix}${entry.name}`
      const full = join(at, entry.name)
      if (entry.isSymbolicLink()) {
        lines.push({ path, line: `L ${path}\0${await readlink(full)}\n` })
      } else if (entry.isDirectory()) {
        await walk(full, `${path}/`)
      } else if (entry.isFile()) {
        const hash = createHash('sha256').update(await readFile(full)).digest('hex')
        lines.push({ path, line: `F ${path}\0${hash}\n` })
      }
    }
  }
  await walk(directory, '')
  lines.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
  const hash = createHash('sha256')
  for (const { line } of lines) hash.update(line)
  return `sha256:${hash.digest('hex')}`
}
