import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * The Node the app carries for the Lead's child, and nothing else.
 *
 * The child needs a permission model that blocks its network (`--no-allow-net`).
 * Electron 42's own Node 24 rejects that flag, so the packaged app bundles a
 * Node 26 LTS beside itself. `script/fetch-lead-node.mjs` downloads exactly this
 * version at pack time and source startup and refuses any archive whose SHA-256 differs from these.
 *
 * The bundled copy is only a fallback: when this app's own runtime passes the
 * Lead's capability probe it is used instead. Delete this file, the fetch hook
 * and the `lead-node` resource once the minimum supported Electron passes.
 */
export const LEAD_NODE = Object.freeze({
  version: '26.12.1',
  /** The macOS archives (`node-v…-darwin-<arch>.tar.gz`), by architecture. */
  sha256: Object.freeze({
    arm64: '1901d539912c02afa10d1cc126943a8855a7eedebe830119463470db5e6c59e8',
    x64: 'b85c2ea4420ad0bc4abf2dc6cf1f55130ed681f1cabf60cf3f526e4c9e2712ff',
  }),
  /** The Windows archives (`node-v…-win-<arch>.zip`), by architecture. */
  win32: Object.freeze({
    x64: 'b3efd5c70cba3308ed46e7e699a9b8aac075bbc6b027fcb39c84c31acc25e2b4',
  }),
  /** The Linux archives (`node-v…-linux-<arch>.tar.gz`), by architecture. */
  linux: Object.freeze({
    x64: '0fd1eb7770598f52a21995edf6ed35fc690400fa437c2386af329519e9143132',
  }),
})

/** Where the bundled binary sits under a macOS or Linux app's resources folder. */
export const LEAD_NODE_RESOURCE = 'lead-node/bin/node'

/**
 * Where the pinned Node is for one platform: the archive's SHA-256, the folder
 * the fetch keeps it in under `.lead-node/`, the binary inside that folder, and
 * the path under the app's resources that `build.<platform>.extraResources`
 * copies it to. A Windows archive is a zip whose `node.exe` sits at its top; a
 * macOS or Linux one is a tarball with `bin/node`. The macOS folder stays the bare
 * architecture, so a cache fetched before Windows existed is still the cache.
 * Null for a platform or architecture the app bundles no Node for. `pin` is
 * a parameter so a test can stand in its own archive.
 */
export const leadNodeLayout = (platform, arch, pin = LEAD_NODE) => {
  if (platform === 'win32') {
    const sha256 = pin.win32?.[arch]
    return sha256 ? { sha256, folder: `win32-${arch}`, binary: 'node.exe', resource: 'lead-node/node.exe', archive: `node-v${pin.version}-win-${arch}`, extension: 'zip' } : null
  }
  if (platform === 'darwin') {
    const sha256 = pin.sha256?.[arch]
    return sha256 ? { sha256, folder: arch, binary: 'bin/node', resource: LEAD_NODE_RESOURCE, archive: `node-v${pin.version}-darwin-${arch}`, extension: 'tar.gz' } : null
  }
  if (platform === 'linux') {
    const sha256 = pin.linux?.[arch]
    return sha256 ? { sha256, folder: `linux-${arch}`, binary: 'bin/node', resource: LEAD_NODE_RESOURCE, archive: `node-v${pin.version}-linux-${arch}`, extension: 'tar.gz' } : null
  }
  return null
}

/** The app's runtime first; the packaged or fetched fallback still has to pass the host's probe. */
export const leadRuntimes = ({ execPath, versions, resourcesPath, packaged, platform = process.platform, arch = process.arch, desktopPath = fileURLToPath(new URL('../', import.meta.url)) }) => {
  const layout = leadNodeLayout(platform, arch)
  const fetched = layout ? join(desktopPath, '.lead-node', layout.folder, layout.binary) : null
  return [
    { binary: execPath, version: versions.node, electron: Boolean(versions.electron), label: "this app's runtime" },
    ...(!layout ? []
      : packaged
        ? [{ binary: join(resourcesPath, layout.resource), version: LEAD_NODE.version, electron: false, label: 'the bundled runtime' }]
        : fetched && existsSync(fetched) ? [{ binary: fetched, version: LEAD_NODE.version, electron: false, label: 'the fetched runtime' }] : []),
  ]
}
