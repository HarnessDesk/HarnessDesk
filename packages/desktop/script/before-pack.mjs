import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fetchAgentSdk } from './fetch-agent-sdk.mjs'
import { beforePack as prepareLead, leadNodeCache, leadNodeVerified } from './fetch-lead-node.mjs'
import { buildIosControl } from '../../../script/build-ios-control.mjs'
import { buildMacControl } from '../../../script/build-mac-control.mjs'

const DESKTOP_DIR = fileURLToPath(new URL('..', import.meta.url))

/**
 * Refuse to pack when an `extraResources` source is missing or empty.
 *
 * electron-builder skips a missing `from` without a word, which is how 0.7.1
 * was signed, notarized and published without `Contents/Resources/ui`: the
 * build ran `pnpm install` but not `pnpm build`, so `packages/ui/dist` did not
 * exist, and the app opened to "HarnessDesk is incomplete". The interface is
 * held to more than a non-empty folder, its `index.html`, because that is the
 * file the app serves first; an entry with a `filter` must hold at least one
 * of the literal paths that filter names.
 *
 * Returns the resolved sources it checked; throws one error naming every
 * entry at fault.
 */
export const checkExtraResources = ({ entries, arch, base = DESKTOP_DIR, fs = { existsSync, readdirSync, statSync } }) => {
  const problems = [], checked = []
  for (const entry of entries ?? []) {
    const from = typeof entry === 'string' ? entry : entry?.from
    if (typeof from !== 'string' || from === '') { problems.push(`an extraResources entry has no "from": ${JSON.stringify(entry)}`); continue }
    const source = resolve(base, from.replaceAll('${arch}', arch))
    checked.push(source)
    if (!fs.existsSync(source)) { problems.push(`"${from}" (${source}) does not exist`); continue }
    if (!fs.statSync(source).isDirectory()) continue
    if (fs.readdirSync(source).length === 0) { problems.push(`"${from}" (${source}) is an empty directory`); continue }
    // A filter can match nothing in a folder that is not empty, and that too is
    // skipped without a word. Its literal paths are what the entry exists to
    // ship, so at least one of them must be there; glob and negated patterns
    // cannot be checked without electron-builder's matcher and are left to it.
    const literal = (Array.isArray(entry?.filter) ? entry.filter : typeof entry?.filter === 'string' ? [entry.filter] : [])
      .filter((pattern) => typeof pattern === 'string' && pattern !== '' && !pattern.startsWith('!') && !/[*?[\]{}]/.test(pattern))
    if (literal.length > 0 && !literal.some((path) => fs.existsSync(join(source, path)))) {
      problems.push(`"${from}" (${source}) holds none of its filter's files: ${literal.join(', ')}`)
    }
  }
  const ui = resolve(base, '../ui/dist/index.html')
  if (!fs.existsSync(ui)) {
    problems.push(`the interface is not built: ${ui} is missing — run \`pnpm build\` from the repository root (\`build:node\` alone does not build the UI)`)
  }
  if (problems.length > 0) {
    throw new Error(`Refusing to pack ${arch}: electron-builder would silently leave these resources out of the app.\n  - ${problems.join('\n  - ')}`)
  }
  return checked
}

/**
 * The resources one platform's app carries: the shared `build.extraResources`
 * and then its own `build.mac`, `build.win` or `build.linux` list, the two
 * electron-builder merges. The Swift helpers and the macOS Node live in
 * `build.mac`; the Windows Node in `build.win`; the Linux Node in `build.linux`.
 */
export const extraResourcesFor = (build, platform) => [
  ...(build?.extraResources ?? []),
  ...(build?.[{ darwin: 'mac', win32: 'win', linux: 'linux' }[platform]]?.extraResources ?? []),
]

/** The platforms the app is packed for, and the architectures each ships. */
const PACKED = { darwin: new Set(['arm64', 'x64']), win32: new Set(['x64']), linux: new Set(['x64']) }

/** All nested executables must exist before electron-builder copies and signs resources. */
export const beforePack = async (context) => {
  const arch = { 1: 'x64', 3: 'arm64' }[context.arch]
  const platform = context.electronPlatformName
  if (!PACKED[platform]?.has(arch)) throw new Error(`HarnessDesk is packed for macOS (arm64, x64), Windows (x64) and Linux (x64), not ${platform} ${arch ?? context.arch}.`)
  // The iOS and Mac helpers are Swift built against macOS frameworks: a Windows or Linux app has neither.
  if (platform === 'darwin') {
    await buildIosControl({ arch, required: true })
    await buildMacControl({ arch, required: true })
    // pnpm installed the build machine's agent SDK binary, which is not always the target's.
    await fetchAgentSdk({ arch })
  }
  // Offline verification runs must never cause the existing Lead fetch hook to download a binary.
  if (process.env['HARNESSDESK_NO_DOWNLOADS'] === '1' && !leadNodeVerified(leadNodeCache({ platform, arch }))) {
    throw new Error('Offline packaging requires the already verified Lead runtime cache; downloads are disabled.')
  }
  await prepareLead(context)
  // Last, so the Lead runtime and the native helpers prepared above count as present.
  const manifest = JSON.parse(readFileSync(join(DESKTOP_DIR, 'package.json'), 'utf8'))
  checkExtraResources({ entries: extraResourcesFor(manifest.build, platform), arch })
}
