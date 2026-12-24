import { execFileSync } from 'node:child_process'
import { closeSync, existsSync, lstatSync, openSync, readSync, readdirSync, realpathSync } from 'node:fs'
import { basename, join, relative } from 'node:path'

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

/** Everything `app.asar` may hold at its top level; what else the app needs is a resource beside it. */
const ARCHIVE_ENTRIES = new Set(['electron', 'node_modules', 'package.json'])

/** The file tree at the head of an asar: three length words, the JSON's own length, then the JSON. */
const archiveTree = (archive) => {
  const file = openSync(archive, 'r')
  try {
    const sizes = Buffer.alloc(16)
    readSync(file, sizes, 0, 16, 0)
    const header = Buffer.alloc(sizes.readUInt32LE(12))
    readSync(file, header, 0, header.length, 16)
    return JSON.parse(header.toString('utf8')).files
  } finally { closeSync(file) }
}

/**
 * The archive holds the app and nothing from the folder it was built in.
 *
 * electron-builder packs the whole folder when a platform's own `files` holds
 * only exclusions, whatever `build.files` lists. The first 0.8.0-beta.1 build
 * carried the staged agent binaries of both architectures that way, along with
 * the tests: 250 MB more in the x64 download, and nothing else noticed.
 */
export function verifyAppArchive(archive) {
  let files
  try { files = archiveTree(archive) }
  catch (error) { throw new Error(`the app's archive could not be read: ${archive}`, { cause: error }) }
  const missing = [...ARCHIVE_ENTRIES].filter((name) => !(name in files))
  if (missing.length > 0) throw new Error(`the app's archive is missing ${missing.join(', ')}.`)
  const tests = Object.keys(files.electron.files ?? {}).filter((name) => name.endsWith('.test.mjs')).map((name) => `electron/${name}`)
  const extra = [...Object.keys(files).filter((name) => !ARCHIVE_ENTRIES.has(name)), ...tests]
  if (extra.length > 0) {
    const shown = extra.length > 6 ? [...extra.slice(0, 6), `${extra.length - 6} more`] : extra
    throw new Error(`the app's archive carries files that are not part of the app: ${shown.join(', ')}. Check each platform's \`files\` in packages/desktop/package.json.`)
  }
}

/** Whether someone other than the owner is refused what the owner may read or run. */
const closedToOthers = (mode, directory) =>
  (mode & 0o044) !== 0o044 || ((directory || (mode & 0o100) !== 0) && (mode & 0o011) !== 0o011)

const refuseClosed = (closed) => {
  if (closed.length === 0) return
  const shown = closed.length > 6 ? [...closed.slice(0, 6), `${closed.length - 6} more`] : closed
  throw new Error(`only its owner can read or run ${closed.length} of the app's files and folders: ${shown.join(', ')}. After an update the app belongs to root, and nobody else could load them.`)
}

/**
 * Everyone can read the app, and run what its owner can.
 *
 * An update leaves the app to root, so a file only its owner can read is lost
 * to the person using it. Both 0.8.0 betas carried ten (#2893);
 * `packages/desktop/script/after-pack.mjs` opens them before signing.
 */
export function verifyAppReadable(app) {
  const top = realpathSync(app)
  const closed = []
  const walk = (path) => {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) return
    if (closedToOthers(stat.mode, stat.isDirectory())) closed.push(relative(top, path) || '.')
    if (stat.isDirectory()) for (const name of readdirSync(path)) walk(join(path, name))
  }
  walk(top)
  refuseClosed(closed)
}

// ZIPINFO and ZIPINFOOPT add options of the person's own, which change the columns.
const listZip = (zip) => execFileSync('zipinfo', ['-s', '-h', '-t', zip], {
  encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ZIPINFO: '', ZIPINFOOPT: '' },
})
const ZIP_ENTRY = /^([-dl])([-rwxsStT]{9})\s+\S+\s+\S+\s+\d+\s+\S+\s+\S+\s+\S+\s+\S+ (.+)$/

/** The same promise for the ZIP, which is what an update installs: read from the permissions it records. */
export function verifyZipReadable(zip, { list = listZip } = {}) {
  const closed = []
  let entries = 0
  const listing = list(zip)
  for (const line of listing.split('\n')) {
    const [, kind, text, name] = ZIP_ENTRY.exec(line) ?? []
    if (!kind) continue
    entries += 1
    if (kind === 'l') continue
    const mode = [...text].reduce((bits, letter) => bits * 2 + (/[-ST]/.test(letter) ? 0 : 1), 0)
    if (closedToOthers(mode, kind === 'd')) closed.push(name)
  }
  const said = Number(/number of entries: (\d+)/.exec(listing)?.[1] ?? 0)
  if (entries === 0 || entries !== said) throw new Error(`its files could not be listed: ${entries} of ${said} were read.`)
  refuseClosed(closed)
}

/** The release check: the interface is there, nothing extra is, everyone can read it, and the bundle is the version being published. */
export function verifyAppContents(app, expected, options = {}) {
  verifyAppInterface(app, options)
  verifyAppArchive(join(app, 'Contents/Resources/app.asar'))
  verifyAppReadable(app)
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
