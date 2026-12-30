import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

import { APP_INTERFACE, verifyAgentSdk, verifyAppArchive, verifyAppContents, verifyAppInterface, verifyAppReadable, verifyAppVersion, verifyZipReadable } from './verify-app-contents.mjs'

/** An archive's head, which is all the check reads: its file tree, in asar's own framing. */
const writeArchive = (path, files) => {
  const json = Buffer.from(JSON.stringify({ files }))
  const padded = (json.length + 3) & ~3
  const sizes = Buffer.alloc(16)
  for (const [index, value] of [4, padded + 8, padded + 4, json.length].entries()) sizes.writeUInt32LE(value, index * 4)
  writeFileSync(path, Buffer.concat([sizes, json, Buffer.alloc(padded - json.length)]))
}
const file = { size: 1, offset: '0' }
const APP_FILES = { electron: { files: { 'main.mjs': file } }, node_modules: { files: {} }, 'package.json': file }

// Model the installed bundle inside the private temporary folder, even with umask 077.
// Set the starting modes before adding links or making individual entries unreadable.
const setBundleModes = (app) => {
  chmodSync(app, 0o755)
  for (const entry of readdirSync(app, { recursive: true, withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue
    chmodSync(join(entry.parentPath, entry.name), entry.isDirectory() ? 0o755 : 0o644)
  }
}

const bundle = (t, { ui = true, version = '1.2.3' } = {}) => {
  const top = mkdtempSync(join(tmpdir(), 'hd-app-contents-'))
  t.after(() => rmSync(top, { recursive: true, force: true }))
  const app = join(top, 'HarnessDesk.app')
  mkdirSync(join(app, 'Contents/Resources'), { recursive: true })
  if (ui) {
    mkdirSync(join(app, 'Contents/Resources/ui'))
    writeFileSync(join(app, APP_INTERFACE), '<!doctype html>')
  }
  writeArchive(join(app, 'Contents/Resources/app.asar'), APP_FILES)
  writeFileSync(join(app, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>
`)
  return app
}

test('a bundle without the interface fails, naming the file and pnpm build', (t) => {
  const app = bundle(t, { ui: false })
  assert.throws(() => verifyAppInterface(app), /Contents\/Resources\/ui\/index\.html is missing.*pnpm build/)
  assert.throws(() => verifyAppContents(app, '1.2.3', { readVersion: () => '1.2.3' }), /carries no interface/)
})

test('a version that does not match the package fails, naming both', (t) => {
  const app = bundle(t)
  assert.throws(() => verifyAppVersion(app, '1.2.4', { readVersion: () => '1.2.3' }), /version 1\.2\.3, but packages\/desktop\/package\.json says 1\.2\.4/)
})

test('an unreadable Info.plist fails rather than passing', (t) => {
  const app = bundle(t)
  assert.throws(() => verifyAppVersion(app, '1.2.3', { readVersion: () => { throw new Error('no key') } }), /no readable CFBundleShortVersionString/)
})

test('a complete bundle of the right version passes, reading Info.plist with plutil', { skip: spawnSync('plutil', ['-help']).error ? 'plutil is macOS only' : false }, (t) => {
  const app = bundle(t, { version: '1.2.3' })
  setBundleModes(app)
  verifyAppContents(app, '1.2.3')
  assert.throws(() => verifyAppContents(app, '9.9.9'), /version 1\.2\.3/)
})

test('an archive that carries anything beside the app fails, naming it', (t) => {
  const app = bundle(t)
  const archive = join(app, 'Contents/Resources/app.asar')
  verifyAppArchive(archive)
  writeArchive(archive, { ...APP_FILES, '.agent-sdk': { files: {} }, test: { files: {} } })
  assert.throws(() => verifyAppContents(app, '1.2.3', { readVersion: () => '1.2.3' }), /not part of the app: \.agent-sdk, test\./)
  writeArchive(archive, { ...APP_FILES, electron: { files: { 'main.mjs': file, 'main.test.mjs': file } } })
  assert.throws(() => verifyAppArchive(archive), /not part of the app: electron\/main\.test\.mjs\./)
})

test('an archive that is incomplete or unreadable fails', (t) => {
  const archive = join(bundle(t), 'Contents/Resources/app.asar')
  writeArchive(archive, { electron: APP_FILES.electron })
  assert.throws(() => verifyAppArchive(archive), /missing node_modules, package\.json/)
  writeFileSync(archive, 'not an archive')
  assert.throws(() => verifyAppArchive(archive), /could not be read/)
})

test('a file or folder that only its owner can read fails, naming it', { skip: process.platform === 'win32' }, (t) => {
  const app = bundle(t)
  const module = join(app, 'Contents/Resources/app.asar.unpacked/node_modules/one')
  mkdirSync(module, { recursive: true })
  writeFileSync(join(module, 'package.json'), '{}')
  writeFileSync(join(module, 'run'), '')
  setBundleModes(app)
  chmodSync(join(module, 'run'), 0o755)
  symlinkSync('nowhere', join(module, 'link'))
  verifyAppReadable(app)
  chmodSync(join(module, 'package.json'), 0o600)
  assert.throws(() => verifyAppReadable(app), /run 1 of the app's files.*node_modules\/one\/package\.json/)
  assert.throws(() => verifyAppContents(app, '1.2.3', { readVersion: () => '1.2.3' }), /only its owner can read or run/)
  symlinkSync(app, join(app, '../Linked.app'))
  assert.throws(() => verifyAppReadable(join(app, '../Linked.app')), /node_modules\/one\/package\.json/)
  chmodSync(join(module, 'package.json'), 0o604)
  assert.throws(() => verifyAppReadable(app), /node_modules\/one\/package\.json/)
  chmodSync(join(module, 'package.json'), 0o644)
  chmodSync(join(module, 'run'), 0o744)
  assert.throws(() => verifyAppReadable(app), /node_modules\/one\/run/)
  chmodSync(join(module, 'run'), 0o755)
  chmodSync(module, 0o700)
  assert.throws(() => verifyAppReadable(app), /node_modules\/one\b/)
})

test('an update ZIP that records a closed file is refused, and so is one that lists nothing', () => {
  const zip = (...modes) => ({ list: () => ['Archive:  app.zip', `Zip file size: 9 bytes, number of entries: ${modes.length}`,
    ...modes.map((mode, index) => `${mode}  2.1 unx      982 bX defN 26-Dec-13 23:03 HarnessDesk.app/My Helper (GPU).app/${index}`), '1 file, 982 bytes'].join('\n') })
  verifyZipReadable('app.zip', zip('drwxr-xr-x', '-rw-r--r--', '-rwxr-xr-x', '-rwsr-xr-x', 'lrwx------'))
  for (const mode of ['-rw-------', '-rw----r--', '-rwxr--r--', '-rwSr-----', 'drwx------', 'drw-r--r--']) {
    assert.throws(() => verifyZipReadable('app.zip', zip('-rw-r--r--', mode)), /run 1 of the app's files.*My Helper \(GPU\)\.app\/1\b/, mode)
  }
  assert.throws(() => verifyZipReadable('app.zip', zip()), /could not be listed/)
  assert.throws(() => verifyZipReadable('app.zip', zip('-rw-r--r--', 'unreadable row')), /1 of 2 were read/)
})

/** An app whose "binaries" are files that hold the architecture lipo would list. */
const agentApp = (t, packages, { app: appArch = 'x86_64' } = {}) => {
  const app = bundle(t)
  mkdirSync(join(app, 'Contents/MacOS'), { recursive: true })
  writeFileSync(join(app, 'Contents/MacOS/HarnessDesk'), appArch)
  for (const [path, arch] of Object.entries(packages)) {
    const dir = join(app, 'Contents/Resources/app.asar.unpacked/node_modules', path)
    mkdirSync(dir, { recursive: true })
    if (arch) writeFileSync(join(dir, 'claude'), arch)
  }
  return app
}
const archsOf = (path) => readFileSync(path, 'utf8').split(' ').filter(Boolean)

test("an app carrying its own architecture's agent binary passes", (t) => {
  assert.equal(verifyAgentSdk(agentApp(t, { '@anthropic-ai/claude-agent-sdk-darwin-x64': 'x86_64' }), { archsOf }), 'x64')
  assert.equal(verifyAgentSdk(agentApp(t, { '@anthropic-ai/claude-agent-sdk-darwin-arm64': 'arm64' }, { app: 'arm64' }), { archsOf }), 'arm64')
})

test("an x64 app carrying the arm64 package fails, alone or beside the right one, however deeply nested", (t) => {
  const run = (packages) => () => verifyAgentSdk(agentApp(t, packages), { archsOf })
  assert.throws(run({ '@anthropic-ai/claude-agent-sdk-darwin-arm64': 'arm64' }), /x64 app carries another platform's agent binary: claude-agent-sdk-darwin-arm64/)
  assert.throws(run({
    '@anthropic-ai/claude-agent-sdk-darwin-x64': 'x86_64',
    '@harnessdesk/claude-acp/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64': 'arm64',
  }), /another platform's agent binary/)
})

test('a missing package, a missing binary and a binary of the wrong architecture each fail', (t) => {
  const run = (packages) => () => verifyAgentSdk(agentApp(t, packages), { archsOf })
  assert.throws(run({}), /carries no claude-agent-sdk-darwin-x64/)
  assert.throws(run({ '@anthropic-ai/claude-agent-sdk-darwin-x64': null }), /is missing or unreadable/)
  assert.throws(run({ '@anthropic-ai/claude-agent-sdk-darwin-x64': 'arm64' }), /is arm64, and the app is x86_64/)
})
