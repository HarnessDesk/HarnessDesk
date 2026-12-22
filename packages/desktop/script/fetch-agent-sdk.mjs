/**
 * The agent SDK's native binary for the architecture being packed.
 *
 * The SDK publishes its Claude Code as one optional package per platform, and
 * pnpm installs only the copy for the machine doing the build. An x64 app
 * packed on an Apple silicon Mac would otherwise carry the arm64 binary. So
 * macOS packing stages the target's package under `.agent-sdk/darwin-<arch>`,
 * which `build.mac.files` and `build.mac.extraResources` put in the app in
 * place of whatever is installed.
 *
 * The installed copy is used when it is the target's. Otherwise the package is
 * downloaded from the npm registry and checked against the integrity
 * `pnpm-lock.yaml` records for it. This happens at pack time only.
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const AGENT_SDK_DIR = fileURLToPath(new URL('../.agent-sdk/', import.meta.url))
const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const SCOPE = '@anthropic-ai'

/** The package, its pinned version and the integrity the lockfile records for one macOS architecture. */
export const agentSdkPin = ({ arch, root = ROOT }) => {
  const manifest = JSON.parse(readFileSync(join(root, 'packages/claude-acp/package.json'), 'utf8'))
  const version = manifest.dependencies?.[`${SCOPE}/claude-agent-sdk`]
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error(`fetch-agent-sdk: @harnessdesk/claude-acp must pin one exact ${SCOPE}/claude-agent-sdk version, not ${version}`)
  const name = `claude-agent-sdk-darwin-${arch}`
  const lock = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')
  const key = `'${SCOPE}/${name}@${version}':\n`
  const at = lock.indexOf(key)
  const integrity = at < 0 ? undefined : /^ +resolution: \{integrity: (sha512-[A-Za-z0-9+/=]+)\}/.exec(lock.slice(at + key.length))?.[1]
  if (!integrity) throw new Error(`fetch-agent-sdk: pnpm-lock.yaml records no integrity for ${SCOPE}/${name}@${version}`)
  return { name, full: `${SCOPE}/${name}`, version, integrity }
}

/** Where pnpm put the package, when this machine installed it. */
export const installedAgentSdk = (pin, root = ROOT) => {
  const dir = join(root, 'node_modules/.pnpm', `${SCOPE}+${pin.name}@${pin.version}`, 'node_modules', SCOPE, pin.name)
  return existsSync(join(dir, 'claude')) && existsSync(join(dir, 'package.json')) ? dir : null
}

/** Puts the target's package in `<into>/darwin-<arch>`; a copy already staged for this pin is kept. */
export const fetchAgentSdk = async ({ arch, into = AGENT_SDK_DIR, root = ROOT, downloads = process.env['HARNESSDESK_NO_DOWNLOADS'] !== '1', registry = process.env['npm_config_registry'] || 'https://registry.npmjs.org/', fetch = globalThis.fetch, log = console.log }) => {
  const pin = agentSdkPin({ arch, root })
  const dest = join(into, `darwin-${arch}`)
  // Beside the folder, not in it: the whole folder is copied into the app.
  const stamp = `${dest}.verified`
  const expected = `${pin.version} ${pin.integrity}\n`
  if (existsSync(join(dest, 'claude')) && existsSync(stamp) && readFileSync(stamp, 'utf8') === expected) return dest
  rmSync(stamp, { force: true })
  rmSync(dest, { recursive: true, force: true })
  mkdirSync(into, { recursive: true })
  const installed = installedAgentSdk(pin, root)
  if (installed) {
    cpSync(installed, dest, { recursive: true, dereference: true })
  } else {
    if (!downloads) throw new Error(`fetch-agent-sdk: ${pin.full}@${pin.version} is not installed and downloads are disabled (HARNESSDESK_NO_DOWNLOADS)`)
    const url = `${registry.replace(/\/*$/, '/')}${pin.full}/-/${pin.name}-${pin.version}.tgz`
    log(`fetch-agent-sdk: downloading ${url}`)
    const response = await fetch(url)
    if (!response.ok) throw new Error(`fetch-agent-sdk: ${url} answered ${response.status}`)
    const archive = Buffer.from(await response.arrayBuffer())
    const actual = `sha512-${createHash('sha512').update(archive).digest('base64')}`
    if (actual !== pin.integrity) throw new Error(`fetch-agent-sdk: integrity mismatch for ${url}: expected ${pin.integrity}, got ${actual}`)
    const work = mkdtempSync(join(tmpdir(), 'hd-agent-sdk-'))
    try {
      const file = join(work, 'package.tgz')
      writeFileSync(file, archive)
      const tar = spawnSync('tar', ['-xzf', file, '-C', work], { encoding: 'utf8' })
      if (tar.status !== 0) throw new Error(`fetch-agent-sdk: could not unpack ${url}: ${tar.stderr ?? tar.error?.message ?? ''}`)
      // An npm tarball holds everything under `package/`.
      const unpacked = join(work, 'package')
      if (!existsSync(join(unpacked, 'claude'))) throw new Error(`fetch-agent-sdk: ${url} holds no claude binary`)
      // The work folder may be on another volume than the checkout.
      cpSync(unpacked, `${dest}.partial`, { recursive: true })
      renameSync(`${dest}.partial`, dest)
    } finally {
      rmSync(work, { recursive: true, force: true })
      rmSync(`${dest}.partial`, { recursive: true, force: true })
    }
  }
  writeFileSync(stamp, expected)
  log(`fetch-agent-sdk: ${pin.full}@${pin.version} is ready for darwin-${arch}`)
  return dest
}
