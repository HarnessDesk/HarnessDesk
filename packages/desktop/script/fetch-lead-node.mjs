#!/usr/bin/env node
/**
 * Pack-time and source-startup fetch of the Node the app bundles for the Lead's child.
 *
 * electron-builder calls `beforePack` once per architecture, before it copies
 * `extraResources`; this downloads the pinned build for the platform being
 * packed from nodejs.org, checks its SHA-256 against `electron/lead-runtime.mjs`,
 * and fails the build on any mismatch. Only the `node` binary and its LICENSE
 * are kept, under `.lead-node/<folder>/` (`leadNodeLayout`), which
 * `build.mac.extraResources` copies to `Contents/Resources/lead-node` (signed
 * with the app through `build.mac.binaries`), `build.win.extraResources` to
 * `resources\lead-node` and `build.linux.extraResources` to
 * `resources/lead-node`.
 *
 *   node script/fetch-lead-node.mjs arm64|x64 [darwin|win32|linux]
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'

import { LEAD_NODE, leadNodeLayout } from '../electron/lead-runtime.mjs'

export const LEAD_NODE_DIR = fileURLToPath(new URL('../.lead-node/', import.meta.url))
/** electron-builder's `Arch` enum, for the two architectures the app ships. */
const ARCH = { 1: 'x64', 3: 'arm64' }
/** The platforms the app bundles a Node for, as electron-builder names them. */
const PLATFORMS = new Set(['darwin', 'win32', 'linux'])

/** The nodejs.org archive for one platform; macOS unless told otherwise. */
export const leadNodeUrl = (version, arch, platform = 'darwin') =>
  platform === 'win32'
    ? `https://nodejs.org/dist/v${version}/node-v${version}-win-${arch}.zip`
    : `https://nodejs.org/dist/v${version}/node-v${version}-${platform === 'linux' ? 'linux' : 'darwin'}-${arch}.tar.gz`

/**
 * The named files of a zip archive, as `name → bytes`. The Windows build of
 * Node ships as a zip, and GNU tar cannot read one, so this reads it here
 * rather than depending on which `tar` a build machine has. It handles what
 * nodejs.org publishes — stored and deflated entries, no zip64 — and refuses
 * the rest; the archive's SHA-256 was checked before it gets here.
 */
export const unzipEntries = (archive, names) => {
  const wanted = new Set(names), found = new Map()
  let end = archive.length - 22
  while (end >= 0 && archive.readUInt32LE(end) !== 0x06054b50) end--
  if (end < 0) throw new Error('fetch-lead-node: not a zip archive')
  const count = archive.readUInt16LE(end + 10)
  let at = archive.readUInt32LE(end + 16)
  for (let index = 0; index < count; index++) {
    if (archive.readUInt32LE(at) !== 0x02014b50) throw new Error('fetch-lead-node: a damaged zip directory')
    const method = archive.readUInt16LE(at + 10), size = archive.readUInt32LE(at + 20)
    const nameLength = archive.readUInt16LE(at + 28), extra = archive.readUInt16LE(at + 30), comment = archive.readUInt16LE(at + 32)
    const local = archive.readUInt32LE(at + 42), name = archive.toString('utf8', at + 46, at + 46 + nameLength)
    at += 46 + nameLength + extra + comment
    if (!wanted.has(name)) continue
    if (size === 0xffffffff || local === 0xffffffff) throw new Error(`fetch-lead-node: ${name} needs zip64, which this reader does not handle`)
    if (archive.readUInt32LE(local) !== 0x04034b50) throw new Error(`fetch-lead-node: a damaged zip entry for ${name}`)
    const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28)
    const bytes = archive.subarray(start, start + size)
    if (method === 0) found.set(name, Buffer.from(bytes))
    else if (method === 8) found.set(name, inflateRawSync(bytes))
    else throw new Error(`fetch-lead-node: ${name} uses zip method ${method}, which this reader does not handle`)
  }
  for (const name of wanted) if (!found.has(name)) throw new Error(`fetch-lead-node: the archive has no ${name}`)
  return found
}

/** Where a verified copy for this pin sits, and the stamp that says it was verified. */
export const leadNodeCache = ({ platform = 'darwin', arch, into = LEAD_NODE_DIR, pin = LEAD_NODE }) => {
  const layout = leadNodeLayout(platform, arch, pin)
  if (!layout) return null
  const dest = join(into, layout.folder)
  return { ...layout, dest, inside: layout.binary, binary: join(dest, layout.binary), stamp: join(dest, '.verified'), expected: `${pin.version} ${layout.sha256}\n` }
}

/** Whether `<cache>` already holds a copy verified for exactly this pin. */
export const leadNodeVerified = (cache) =>
  cache !== null && existsSync(cache.binary) && existsSync(cache.stamp) && readFileSync(cache.stamp, 'utf8') === cache.expected

/** Downloads, verifies and unpacks the pinned binary into `<into>/<folder>`; a verified copy already there is kept. */
export const fetchLeadNode = async ({ platform = 'darwin', arch, into = LEAD_NODE_DIR, pin = LEAD_NODE, fetch = globalThis.fetch, log = console.log }) => {
  const cache = leadNodeCache({ platform, arch, into, pin })
  if (!cache) throw new Error(`fetch-lead-node: no pinned SHA-256 for ${platform}-${arch}`)
  if (leadNodeVerified(cache)) return cache.binary
  const url = leadNodeUrl(pin.version, arch, platform)
  log(`fetch-lead-node: downloading ${url}`)
  const response = await fetch(url)
  if (!response.ok) throw new Error(`fetch-lead-node: ${url} answered ${response.status}`)
  const archive = Buffer.from(await response.arrayBuffer())
  const actual = createHash('sha256').update(archive).digest('hex')
  if (actual !== cache.sha256) throw new Error(`fetch-lead-node: SHA-256 mismatch for ${url}: expected ${cache.sha256}, got ${actual}`)
  const work = mkdtempSync(join(tmpdir(), 'hd-lead-node-'))
  try {
    const top = cache.archive
    if (cache.extension === 'zip') {
      const entries = unzipEntries(archive, [`${top}/${cache.inside}`, `${top}/LICENSE`])
      for (const [name, bytes] of entries) {
        mkdirSync(dirname(join(work, name)), { recursive: true })
        writeFileSync(join(work, name), bytes)
      }
    } else {
      const file = join(work, `node.${cache.extension}`)
      writeFileSync(file, archive)
      const tar = spawnSync('tar', ['-xf', file, '-C', work, `${top}/${cache.inside}`, `${top}/LICENSE`], { encoding: 'utf8' })
      if (tar.status !== 0) throw new Error(`fetch-lead-node: could not unpack ${url}: ${tar.stderr ?? tar.error?.message ?? ''}`)
    }
    rmSync(cache.dest, { recursive: true, force: true })
    mkdirSync(dirname(cache.binary), { recursive: true })
    copyFileSync(join(work, top, cache.inside), cache.binary)
    chmodSync(cache.binary, 0o755)
    copyFileSync(join(work, top, 'LICENSE'), join(cache.dest, 'LICENSE'))
    writeFileSync(cache.stamp, cache.expected)
  } finally { rmSync(work, { recursive: true, force: true }) }
  log(`fetch-lead-node: verified Node ${pin.version} for ${platform}-${arch}`)
  return cache.binary
}

/** electron-builder hook (`build.beforePack`). */
export const beforePack = async (context) => {
  const platform = context.electronPlatformName
  if (!PLATFORMS.has(platform)) throw new Error(`fetch-lead-node: the app bundles Node for macOS, Windows and Linux only, not ${platform}`)
  const arch = ARCH[context.arch]
  if (!arch || !leadNodeLayout(platform, arch)) throw new Error(`fetch-lead-node: no pinned Node for ${platform} and electron-builder arch ${context.arch}`)
  await fetchLeadNode({ platform, arch })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [arch, platform = 'darwin'] = process.argv.slice(2)
  if (!['arm64', 'x64'].includes(arch) || !PLATFORMS.has(platform)) {
    console.error('usage: node script/fetch-lead-node.mjs arm64|x64 [darwin|win32|linux]')
    process.exit(2)
  }
  await fetchLeadNode({ platform, arch })
}
