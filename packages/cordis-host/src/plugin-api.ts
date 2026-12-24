/**
 * The plugin API version, and whether a plugin was made for it.
 *
 * A plugin that lives outside this repository is built against one shape of
 * `ctx`, and the host it is installed into may offer another. The manifest
 * says which with `engines.harnessdesk`, a caret range (`^1.2`), and the host
 * refuses a plugin it does not satisfy, at install and at start, with the
 * reason in words — rather than letting it load and fail on a missing service.
 *
 * The version moves with what `ctx` offers, not with the app:
 * - a new service, method or manifest field is a minor step (1.0 → 1.1),
 *   and so is a manifest field that comes to accept more than it did;
 * - removing or changing one is a major step (1 → 2).
 *
 * A manifest with no `engines.harnessdesk` was written before the version
 * existed and is accepted as it always was.
 */
export const PLUGIN_API_VERSION = '1.11.0'

interface Version {
  readonly major: number
  readonly minor: number
  readonly patch: number
}

const VERSION = /^(\d{1,6})(?:\.(\d{1,6}))?(?:\.(\d{1,6}))?$/

const parse = (text: string): Version | null => {
  const match = VERSION.exec(text)
  if (!match) return null
  return { major: Number(match[1]), minor: Number(match[2] ?? 0), patch: Number(match[3] ?? 0) }
}

const HOST = parse(PLUGIN_API_VERSION) as Version

/** Why a range is not one the host reads, or `null` when it is well formed. */
export const pluginApiRangeProblem = (range: string): string | null =>
  range.startsWith('^') && parse(range.slice(1).trim())
    ? null
    : `engines.harnessdesk must be a caret range such as ^${HOST.major}.${HOST.minor}`

/**
 * Whether this host satisfies a plugin's `engines.harnessdesk`.
 *
 * `^1.2` asks for major 1 at 1.2 or later; a host at 2.0 or at 1.1 does not
 * satisfy it. Returns the reason, in words a person can act on — it reads
 * after "this plugin" — or `null` when the plugin may load. A malformed range
 * returns `pluginApiRangeProblem`'s sentence instead.
 */
export const pluginApiMismatch = (range: string, host: string = PLUGIN_API_VERSION): string | null => {
  const problem = pluginApiRangeProblem(range)
  if (problem) return problem
  const wanted = parse(range.slice(1).trim()) as Version
  const have = parse(host)
  if (!have) throw new Error(`the host's plugin API version is not a version: ${host}`)
  const satisfied =
    wanted.major === have.major &&
    (wanted.minor < have.minor || (wanted.minor === have.minor && wanted.patch <= have.patch))
  if (satisfied) return null
  return have.major > wanted.major
    ? `was made for an older HarnessDesk (plugin API ${range}); this HarnessDesk provides ${host}. Install a version of the plugin made for it.`
    : `needs a newer HarnessDesk (plugin API ${range}); this one provides ${host}. Update HarnessDesk, or install an older version of the plugin.`
}
