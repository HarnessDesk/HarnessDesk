import { chmodSync, lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Let everyone read the packed app, before it is signed.
 *
 * electron-builder copies each file with the permissions it has in the
 * package store, and some packages arrive there readable by their owner only.
 * That is harmless until someone else owns the app: after an update macOS's
 * installer leaves it to root, and a package installed on Linux is root's too.
 * The person using the app could then not load those files (#2893).
 * Whatever its owner can run, everyone can. A link is left alone: it has no
 * permissions of its own, and what it names may be outside the app.
 */
export const afterPack = ({ appOutDir }) => {
  const open = (path) => {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) return
    const mode = stat.mode & 0o7777
    const wanted = mode | 0o444 | (stat.isDirectory() || mode & 0o100 ? 0o111 : 0)
    if (wanted !== mode) chmodSync(path, wanted)
    if (stat.isDirectory()) for (const name of readdirSync(path)) open(join(path, name))
  }
  open(appOutDir)
}
