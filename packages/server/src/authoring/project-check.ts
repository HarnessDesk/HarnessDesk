import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'

const MANIFEST_LIMIT = 1024 * 1024
type Manager = 'npm' | 'pnpm' | 'yarn' | 'bun'

const fileHere = async (root: string, name: string): Promise<boolean> => {
  try { return (await lstat(join(root, name))).isFile() } catch { return false }
}

/** The project's package.json as an object, or null when it is missing, too large or not an object. */
export async function readManifest(root: string): Promise<Record<string, unknown> | null> {
  try {
    const path = join(root, 'package.json')
    const stat = await lstat(path)
    if (!stat.isFile() || stat.size > MANIFEST_LIMIT) return null
    const text = await readFile(path, 'utf8')
    if (Buffer.byteLength(text) > MANIFEST_LIMIT) return null
    const value: unknown = JSON.parse(text)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    return value as Record<string, unknown>
  } catch { return null }
}

/**
 * The package manager a project declares — its `packageManager` field, else
 * its one lockfile, else npm — with whether a lockfile pins it. Null when the
 * declaration is unreadable or two lockfiles disagree: no guess is offered.
 */
export async function packageManagerOf(root: string, manifest: Record<string, unknown>): Promise<{ readonly manager: Manager; readonly locked: boolean } | null> {
  const locks = await Promise.all([
    fileHere(root, 'pnpm-lock.yaml'), fileHere(root, 'yarn.lock'),
    fileHere(root, 'bun.lock'), fileHere(root, 'bun.lockb'),
    fileHere(root, 'package-lock.json'), fileHere(root, 'npm-shrinkwrap.json'),
  ])
  const found = [...new Set(locks.flatMap((one, index) => one ? [(['pnpm', 'yarn', 'bun', 'bun', 'npm', 'npm'] as const)[index]!] : []))]
  if (typeof manifest['packageManager'] === 'string') {
    const declared = /^(npm|pnpm|yarn|bun)@\S+$/.exec(manifest['packageManager'])?.[1] as Manager | undefined
    return declared ? { manager: declared, locked: found.includes(declared) } : null
  }
  if (found.length > 1) return null
  return { manager: found[0] ?? 'npm', locked: found.length === 1 }
}

/** Read a declared test, never execute it. An unreadable or undeclared test earns no suggestion. */
export async function projectCheckCommand(root: string): Promise<string | null> {
  const manifest = await readManifest(root)
  if (!manifest) return null
  const scripts = manifest['scripts']
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return null
  const test = (scripts as Record<string, unknown>)['test']
  if (typeof test !== 'string' || !test.trim()) return null
  const manager = (await packageManagerOf(root, manifest))?.manager
  if (!manager) return null
  return manager === 'bun' ? 'bun run test' : `${manager} test`
}
