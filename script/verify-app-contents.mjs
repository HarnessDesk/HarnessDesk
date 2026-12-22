import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'

/**
 * What a signature cannot prove: that the bundle holds the app.
 *
 * 0.7.1 was signed, notarized, stapled and accepted by `spctl`, and opened to
 * "HarnessDesk is incomplete" — packaged without `pnpm build`, so it carried
 * no interface. These checks read the bundle itself.
 */
export const APP_INTERFACE = 'Contents/Resources/ui/index.html'

/** Shared with the packaged smoke: no binary execution, no signature inspection. */
export function verifyAppInterface(app, { exists = existsSync } = {}) {
  if (!exists(join(app, APP_INTERFACE))) {
    throw new Error(`the app carries no interface: ${APP_INTERFACE} is missing — it was packaged without \`pnpm build\`.`)
  }
}

const plistVersion = (plist) =>
  execFileSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', plist], { encoding: 'utf8' }).trim()

export function verifyAppVersion(app, expected, { readVersion = plistVersion } = {}) {
  let actual
  try { actual = readVersion(join(app, 'Contents/Info.plist')) }
  catch (error) { throw new Error('the app\'s Info.plist has no readable CFBundleShortVersionString.', { cause: error }) }
  if (actual !== expected) {
    throw new Error(`the app says it is version ${actual}, but packages/desktop/package.json says ${expected}.`)
  }
}

/** The release check: the interface is there and the bundle is the version being published. */
export function verifyAppContents(app, expected, options = {}) {
  verifyAppInterface(app, options)
  verifyAppVersion(app, expected, options)
}

const UNPACKED_MODULES = 'Contents/Resources/app.asar.unpacked/node_modules'

/** Every agent SDK platform package in the app, wherever it is nested. */
const agentSdkPackages = (modules) => {
  const found = []
  const list = (path) => existsSync(path) ? readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()) : []
  const walk = (folder) => {
    for (const { name } of list(folder)) {
      const path = join(folder, name)
      if (!name.startsWith('@')) { walk(join(path, 'node_modules')); continue }
      for (const inner of list(path)) {
        if (name === '@anthropic-ai' && /^claude-agent-sdk-(darwin|linux|win32)-/.test(inner.name)) found.push(join(path, inner.name))
        walk(join(path, inner.name, 'node_modules'))
      }
    }
  }
  walk(modules)
  return found
}

/**
 * The app carries its own architecture's agent SDK binary and no other.
 *
 * pnpm installs only the build machine's copy, so an x64 app packed on an
 * Apple silicon Mac once carried the arm64 one, and on an Intel Mac without
 * its own Claude Code the bridge could not start. `archsOf` reads a Mach-O's
 * architectures; the app's own executable says which one it was packed for.
 */
export function verifyAgentSdk(app, { archsOf }) {
  const appArchs = archsOf(join(app, 'Contents/MacOS/HarnessDesk'))
  const arch = appArchs.length === 1 ? { arm64: 'arm64', x86_64: 'x64' }[appArchs[0]] : undefined
  if (!arch) throw new Error(`could not tell which architecture the app is (${appArchs.join(', ') || 'lipo read none'}).`)
  const wanted = `claude-agent-sdk-darwin-${arch}`
  const packages = agentSdkPackages(join(app, UNPACKED_MODULES))
  const others = packages.filter((path) => basename(path) !== wanted).map((path) => basename(path))
  if (others.length > 0) throw new Error(`the ${arch} app carries another platform's agent binary: ${others.join(', ')}.`)
  if (packages.length === 0) throw new Error(`the ${arch} app carries no ${wanted}.`)
  for (const path of packages) {
    const binary = join(path, 'claude')
    const archs = existsSync(binary) ? archsOf(binary) : []
    if (!archs.includes(appArchs[0])) {
      throw new Error(`the agent binary in ${wanted} is ${archs.join(', ') || 'missing or unreadable'}, and the app is ${appArchs[0]}.`)
    }
  }
  return arch
}
