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

// Looked up at each call, as the names of `node:fs/promises` are, so that a test can stand in for one.
const files = disk.promises
export const access: typeof files.access = (...args) => files.access(...args)
export const lstat = ((...args: Parameters<typeof files.lstat>) => files.lstat(...args)) as typeof files.lstat
export const open: typeof files.open = (...args) => files.open(...args)
export const opendir: typeof files.opendir = (...args) => files.opendir(...args)
export const readdir = ((...args: Parameters<typeof files.readdir>) => files.readdir(...args)) as typeof files.readdir
export const readFile = ((...args: Parameters<typeof files.readFile>) => files.readFile(...args)) as typeof files.readFile
export const readlink = ((...args: Parameters<typeof files.readlink>) => files.readlink(...args)) as typeof files.readlink
export const realpath = ((...args: Parameters<typeof files.realpath>) => files.realpath(...args)) as typeof files.realpath
export const rename: typeof files.rename = (...args) => files.rename(...args)
export const rm: typeof files.rm = (...args) => files.rm(...args)
export const rmdir: typeof files.rmdir = (...args) => files.rmdir(...args)
export const stat = ((...args: Parameters<typeof files.stat>) => files.stat(...args)) as typeof files.stat
export const unlink: typeof files.unlink = (...args) => files.unlink(...args)

// For a check with nothing between it and the removal it guards.
export const existsSync: typeof fs.existsSync = path => disk.existsSync(path)
export const lstatSync = ((...args: Parameters<typeof fs.lstatSync>) => disk.lstatSync(...args)) as typeof fs.lstatSync
export const readFileSync = ((...args: Parameters<typeof fs.readFileSync>) => disk.readFileSync(...args)) as typeof fs.readFileSync
export const renameSync: typeof fs.renameSync = (...args) => disk.renameSync(...args)
export const rmSync: typeof fs.rmSync = (...args) => disk.rmSync(...args)
export const writeFileSync: typeof fs.writeFileSync = (...args) => disk.writeFileSync(...args)
export const realpathNativeSync = (path: string): string => disk.realpathSync.native(path)
