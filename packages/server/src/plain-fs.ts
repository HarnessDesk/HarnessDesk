import { createRequire } from 'node:module'
import * as fs from 'node:fs'

/**
 * A person's files as they are on the disk.
 *
 * Under Electron `node:fs` shows an `.asar` file as a folder: `lstat` calls it
 * one and gives it another inode each time, and `readdir` lists what is packed
 * in it. An app's build and an installed Electron both leave such files in a
 * worktree, so one read twice had always changed. What reads or removes a
 * worktree's files takes these.
 */
const disk = process.versions['electron'] ? createRequire(import.meta.url)('original-fs') as typeof fs : fs

export const { lstat, readdir, realpath, rm } = disk.promises
