import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { flushesFolders, syncDirectory, syncDirectorySync } from '../src/directory-sync.js'

const checkout = (): string => {
  let root = dirname(fileURLToPath(import.meta.url))
  while (!existsSync(join(root, 'pnpm-workspace.yaml'))) {
    const up = dirname(root)
    assert.notEqual(up, root, 'ran outside the checkout')
    root = up
  }
  return root
}

test('Windows leaves the folder flush out; macOS and Linux keep it', () => {
  assert.equal(flushesFolders('win32'), false)
  assert.equal(flushesFolders('darwin'), true)
  assert.equal(flushesFolders('linux'), true)
})

test('on Windows a save does not open its folder to flush it', async () => {
  const missing = join(tmpdir(), `hd-no-such-folder-${process.pid}-${Date.now()}`)
  await syncDirectory(missing, 'win32')
  syncDirectorySync(missing, 'win32')
})

test('elsewhere the folder is opened and flushed, and a missing one is an error', async () => {
  if (!flushesFolders()) return
  const folder = mkdtempSync(join(tmpdir(), 'hd-directory-sync-'))
  try {
    await syncDirectory(folder)
    syncDirectorySync(folder)
    const missing = join(folder, 'gone')
    await assert.rejects(syncDirectory(missing, 'linux'), { code: 'ENOENT' })
    assert.throws(() => syncDirectorySync(missing, 'linux'), { code: 'ENOENT' })
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test('no store flushes a folder by hand: every one goes through syncDirectory', () => {
  const src = join(checkout(), 'packages/server/src')
  const byHand = /\bopen(?:Sync)?\(\s*(?:this\.(?:options\.)?)?(?:dir|folder|directory|stateDirectory|parent|dirname\([^)]*\))\s*,\s*'r'\s*\)/
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => entry.isDirectory() ? walk(join(dir, entry.name)) : entry.name.endsWith('.ts') ? [join(dir, entry.name)] : [])
  const found = walk(src)
    .filter((file) => !file.endsWith('directory-sync.ts'))
    .flatMap((file) => readFileSync(file, 'utf8').split('\n').flatMap((line, index) => byHand.test(line) ? [`${relative(src, file)}:${index + 1}`] : []))
  assert.deepEqual(found, [], `a folder flushed by hand fails on Windows (EPERM); call syncDirectory from src/directory-sync.ts instead: ${found.join(', ')}`)
})
