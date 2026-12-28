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
const disk = (process.versions['electron'] ? createRequire(import.meta.url)('original-fs') as typeof fs : fs).promises

type Name = 'access' | 'lstat' | 'opendir' | 'readdir' | 'realpath' | 'rm' | 'rmdir' | 'stat'
/** Looked up at each call, as an import of `node:fs/promises` is: a test that replaces one is seen here too. */
const plain = <N extends Name>(name: N): (typeof disk)[N] =>
  ((...args: unknown[]) => (disk[name] as (...args: unknown[]) => unknown)(...args)) as (typeof disk)[N]

export const access = plain('access')
export const lstat = plain('lstat')
export const opendir = plain('opendir')
export const readdir = plain('readdir')
export const realpath = plain('realpath')
export const rm = plain('rm')
export const rmdir = plain('rmdir')
export const stat = plain('stat')
