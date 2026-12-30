import { relativeTo, reportedAbsolutePath } from './paths'

/**
 * A local file reference, with the line it starts at when it names one.
 *
 * Agents write file links three ways: `path:12`, `path:12:4` or `path#L12`
 * for a line, `path:12-20` or `path#L12-L20` for a range, and a bare `path`
 * for the whole file. Only the first used to count, so a range or a bare
 * file link was stripped of its href and did nothing when clicked. A range
 * opens at its first line; a column is dropped, since the editor opens at a
 * line.
 */
export interface FileLink { readonly path: string; readonly line?: number }

const POSITION = /^(.*?)(?::([1-9]\d*)(?::[1-9]\d*)?(?:-[1-9]\d*(?::[1-9]\d*)?)?|#L([1-9]\d*)(?:C[1-9]\d*)?(?:-L?[1-9]\d*(?:C[1-9]\d*)?)?)$/
/** Single-segment names that are files without an extension: build files and dotfiles. */
const BARE_NAMES = /^(?:Makefile|GNUmakefile|Dockerfile|Containerfile|BUILD|WORKSPACE|Gemfile|Rakefile|Podfile|Brewfile|Procfile|Justfile|Jenkinsfile|Vagrantfile|CODEOWNERS|README|LICENSE|NOTICE|AGENTS|\.[A-Za-z0-9_][\w.-]*)$/i
/**
 * Extensions a bare, line-less, single-segment name must carry to count as a
 * file. Without a line or a directory, `example.com` and `README.md` look
 * alike, and a link to a host written without its scheme must not open as a
 * missing file in the editor. A line (`zoom.us:3`) or a directory
 * (`docs/zoom.us`) already says it is a path.
 */
const FILE_EXTENSIONS = /\.(?:md|mdx|markdown|txt|rst|adoc|json|jsonc|ya?ml|toml|ini|cfg|conf|env|lock|[cm]?[jt]sx?|py|pyi|rb|rs|go|java|kt|kts|swift|m|mm|c|cc|cpp|cxx|h|hh|hpp|cs|fs|php|lua|dart|scala|sh|bash|zsh|fish|ps1|sql|graphql|gql|proto|css|scss|sass|less|html?|vue|svelte|astro|xml|svg|csv|tsv|patch|diff|mod|sum|bazel|bzl|gradle|cmake|nix|hcl|tfvars|plist|xcconfig|gemspec|podspec|cabal)$/i
/**
 * Extensions that are also top-level domains: `example.rs`, `example.sh`
 * and `example.md` are sites as often as files. A host is written in lower
 * case, so a bare name with one of these counts as a file only when its own
 * spelling rules a host out — an uppercase letter or an underscore, as in
 * `README.md` or `run_tests.sh`. `./main.rs` or `main.rs:1` still opens.
 */
const DOMAIN_EXTENSIONS = /\.(?:md|rs|py|sh|cc|mm|fish)$/i
const DRIVE_ABSOLUTE = /^[a-z]:[\\/]/i

export const fileLink = (href: string): FileLink | null => {
  const isFileUrl = /^file:/i.test(href)
  let value: string
  try {
    if (isFileUrl) {
      const url = new URL(href)
      if (url.host && url.host !== 'localhost') return null
      value = decodeURIComponent(url.pathname).replace(/^\/(?=[a-z]:\/)/i, '') + decodeURIComponent(url.hash)
    } else value = decodeURIComponent(href)
  } catch { return null }
  const match = POSITION.exec(value)
  const path = match ? match[1]! : value
  const line = match ? Number(match[2] ?? match[3]) : undefined
  if (line !== undefined && !Number.isSafeInteger(line)) return null
  const name = isFileUrl && DRIVE_ABSOLUTE.test(path) ? path.slice(2) : path
  if (!path || /[\u0000-\u001f<>\\?#:]/.test(name) || path.startsWith('//') || path.endsWith('/')) return null
  const named = /[/.]/.test(path) || BARE_NAMES.test(path)
  if (!named) return null
  // A line-less name with no directory is a file only when its extension says so.
  if (line === undefined && !path.includes('/') && !BARE_NAMES.test(path)) {
    if (!FILE_EXTENSIONS.test(path)) return null
    if (DOMAIN_EXTENSIONS.test(path) && !/[A-Z_]/.test(path)) return null
  }
  return line === undefined ? { path } : { path, line }
}
/** A drive letter and one slash or backslash, as `C:/…`, `C:\…` or `/C:/…`. Not `c:name`, and not `c://host`. */
const WRITTEN_DRIVE = /^\/?([a-z]:)[\\/](?![\\/])/i

/**
 * The spellings of a file that only a Windows folder gives a meaning: a path
 * with its drive letter, or a relative path with backslashes. Returns the same
 * reference said the way every link is read — a local `file:` URL, or a
 * relative path with slashes — so no drive letter is ever left in a page as a
 * scheme. Null for anything else, and for every folder that is not on a drive.
 */
export const windowsFileHref = (href: string, folder: string | undefined): string | null => {
  if (!folder || !DRIVE_ABSOLUTE.test(folder)) return null
  // Some text cannot be written into an address (half an emoji, say): decoding and encoding both throw on it.
  try {
    const value = decodeURIComponent(href)
    // A file address says where it is by itself, and is read as one.
    if (/^file:/i.test(value)) return null
    const drive = WRITTEN_DRIVE.exec(value)
    // Without a drive: relative only. A leading slash is the drive's root or a server.
    if (!drive && (!value.includes('\\') || /^[\\/]/.test(value))) return null
    const spelled = (drive ? value.slice(drive[0].length) : value).replace(/\\/g, '/')
    // Read by the same rule as every other link: no scheme, query or control character gets by.
    const link = fileLink(encodeURI(drive ? `./${spelled}` : spelled))
    if (!link || link.path.startsWith('/')) return null
    const path = encodeURI(drive ? link.path.slice(2) : link.path)
    const written = `${drive ? `file:///${drive[1]}/` : ''}${path}${link.line === undefined ? '' : `:${link.line}`}`
    // A drive letter is never left as a scheme, however the reference was spelled.
    return /^[a-z]:/i.test(written) ? null : written
  } catch { return null }
}
/** A relative link follows the owning checkout, never the browser URL. */
export const filePathInRoot = (path: string, root: string): string | null => {
  if (DRIVE_ABSOLUTE.test(root)) {
    const base = reportedAbsolutePath(root, null)
    const absolute = base && reportedAbsolutePath(path, base)
    return base && absolute && relativeTo(absolute, base) !== absolute ? absolute : null
  }
  if (!root.startsWith('/') || root.startsWith('//') || DRIVE_ABSOLUTE.test(path) || /^[\\/]{2}/.test(path)) return null
  // On POSIX, a backslash in a filename is literal.
  const cleanRoot = root.replace(/\/$/, '')
  const parts: string[] = []
  for (const part of (path.startsWith('/') ? path : `${cleanRoot}/${path}`).split('/')) {
    if (!part || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  const absolute = `/${parts.join('/')}`
  return absolute.startsWith(`${cleanRoot}/`) ? absolute : null
}
