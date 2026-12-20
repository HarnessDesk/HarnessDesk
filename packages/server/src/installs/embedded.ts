import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join } from 'node:path'

import type { ResolvedExecutable } from '@harnessdesk/adapter-acp'

/**
 * The copy of an agent's CLI that its bridge carries: a package in the bridge's own dependencies that ships the CLI
 * once per platform, in a sibling package named `<package>-<os>-<arch>` (with `-musl` on a musl Linux), and records
 * the CLI's version in its own manifest.
 */
export interface EmbeddedCli {
  readonly package: string
  /** The CLI's file name inside the platform package, without `.exe`. */
  readonly binary: string
  /** The field of the package's manifest that holds the CLI's version. */
  readonly versionField?: string
}

export interface EmbeddedOptions {
  readonly platform?: NodeJS.Platform
  readonly arch?: string
  /** Whether this Linux runs on musl rather than glibc. */
  readonly musl?: boolean
}

const runsOnMusl = (): boolean => {
  const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: unknown } } | undefined
  return !report?.header?.glibcVersionRuntime
}

/**
 * The bridge's own copy of the CLI, found from the bridge's entry the way the bridge's SDK finds it when no copy is
 * named, or null when this build does not carry one for this computer (#2700). Its path is the file the bridge would
 * run anyway, so naming it to sign-in, sign-out and status changes nothing but which program answers them.
 */
export const embeddedCopy = (bridgeEntry: string, embedded: EmbeddedCli, options: EmbeddedOptions = {}): ResolvedExecutable | null => {
  if (!isAbsolute(bridgeEntry)) return null
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  try {
    const entry = createRequire(bridgeEntry).resolve(embedded.package)
    const musl = platform === 'linux' && (options.musl ?? runsOnMusl())
    const target = `${embedded.package}-${platform}-${arch}${musl ? '-musl' : ''}`
    const path = createRequire(entry).resolve(`${target}/${embedded.binary}${platform === 'win32' ? '.exe' : ''}`)
    if (!existsSync(path)) return null
    let version: string | null = null
    if (embedded.versionField) {
      const manifest = JSON.parse(readFileSync(join(dirname(entry), 'package.json'), 'utf8')) as Record<string, unknown>
      const field = manifest[embedded.versionField]
      version = typeof field === 'string' ? field : null
    }
    return { path, version }
  } catch {
    return null
  }
}
