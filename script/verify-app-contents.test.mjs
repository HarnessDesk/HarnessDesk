import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

import { APP_INTERFACE, verifyAgentSdk, verifyAppContents, verifyAppInterface, verifyAppVersion } from './verify-app-contents.mjs'

const bundle = (t, { ui = true, version = '1.2.3' } = {}) => {
  const top = mkdtempSync(join(tmpdir(), 'hd-app-contents-'))
  t.after(() => rmSync(top, { recursive: true, force: true }))
  const app = join(top, 'HarnessDesk.app')
  mkdirSync(join(app, 'Contents/Resources'), { recursive: true })
  if (ui) {
    mkdirSync(join(app, 'Contents/Resources/ui'))
    writeFileSync(join(app, APP_INTERFACE), '<!doctype html>')
  }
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
  verifyAppContents(app, '1.2.3')
  assert.throws(() => verifyAppContents(app, '9.9.9'), /version 1\.2\.3/)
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
