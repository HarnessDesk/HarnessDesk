import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { basename, dirname, join, posix } from 'node:path'

import { lstat, readdir, readFile } from './plain-fs.js'
import { isActivateScript } from './worktree-activate.js'
import { gitLink } from './worktree-entry.js'
import type { Disk, TrackedFile } from './worktree-written.js'

/**
 * What in a folder of packages or build output is the person's own.
 *
 * It goes only when it is known where a file comes from; whatever is not known
 * is named. In a build folder that is code of a kind that builds write, a place
 * only the tool writes in, or the same content as a file Git has. JSON and
 * pictures are what people keep as well, so for those the content decides, or
 * one of the few names builds give their own lists; a page has to have a page or
 * a page's template of its name in Git, since code called `index` makes none. A
 * hash in a name proves nothing. A name that says it holds settings or secrets
 * goes only when it is code that comes from a source of the same name, and that
 * source is tracked.
 *
 * `.venv` holds other people's packages, whose files are of any kind. There a
 * package's own record of what it installed decides, and the few files that
 * whatever made the environment writes itself. When a file was written decides
 * nothing: a person can write one in the same second.
 */
export interface Found { readonly own: readonly string[]; readonly repository: boolean }

/** Settings, keys and certificates, databases and their copies, installers and archives: never only build output. */
const DATABASE = '(?:sqlite3?|db3?|mdb|realm|duckdb)(?:-wal|-shm|-journal)?'
const KEYS = 'pem|key|p8|p12|pfx|crt|cer|der|csr|jks|keystore|kdbx|ppk|mobileprovision|provisionprofile'
const SECRET = `\\.(?:npmrc|netrc|pgpass|pypirc|htpasswd|git-credentials|dockercfg)|id_(?:rsa|dsa|ecdsa|ed25519).*`
const OWN_NAME = new RegExp(`^(?:${SECRET}|.*\\.(?:${[
  KEYS,
  DATABASE, `${DATABASE}(?:[._-](?:bak|old|orig|backup|copy|\\d+)|~)+`,
  'dmg|pkg|ipa|apk|aab|exe|msi|deb|rpm|appimage|zip|7z|rar|gz|xz|tar(?:\\.[^.]+)?|tgz|txz',
].join('|')}))$`, 'is')
/** The copy a web server sends, beside or instead of the page or script it was made from. */
const COMPRESSED = /\.(?:[cm]?js|css|html?|svg|wasm|map|json)\.gz$/is, COMPRESSED_COPY = /\.(?:gz|br)$/i
const isOwnName = (name: string): boolean => /^\.env/i.test(name) || OWN_NAME.test(name) && !COMPRESSED.test(name)

/** Words that say a file holds settings or secrets: `env.local`, `prod.env`, `api-token.txt`, `apiKey.json`, `passwords.txt`. */
const OWN_WORD = /^(?:env|dotenv|keys?|creds?|passwd|passphrases?|(?:api|access|private|public|secret|auth|ssh|host|deploy|signing|encryption|license)keys?|\w*(?:secret|password|token|credential|account)s?)$/
const saysOwn = (name: string): boolean =>
  name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).some(word => OWN_WORD.test(word))

const IS_SECRET = new RegExp(`^(?:${SECRET}|.*\\.(?:${KEYS}))$`, 'is'), IS_DATABASE = new RegExp(`\\.${DATABASE}$`, 'i')
/** What a person looks for first in a folder, whatever else is in it. */
export const isWorst = (name: string): boolean => /^\.env/i.test(name) || IS_SECRET.test(name) || IS_DATABASE.test(name)
/**
 * What only a folder has, for a line that has room for a few names: settings,
 * then keys and secrets, then databases, then the rest. A word in its name does
 * not make a changed file of the project's a secret.
 */
export const worstFirst = (changed: readonly string[], own: readonly string[]): readonly string[] => {
  const rank = (path: string, mine: boolean): number => {
    const name = path.replace(/\/$/, '').split('/').at(-1)!
    return /^\.env/i.test(name) ? 0 : IS_SECRET.test(name) || mine && saysOwn(name) ? 1 : IS_DATABASE.test(name) ? 2 : 3
  }
  return [...changed.map(path => ({ path, at: rank(path, false) })), ...own.map(path => ({ path, at: rank(path, true) }))]
    .sort((a, b) => a.at - b.at).map(({ path }) => path)
}

/** Code for a machine, a font, a packed app: no build needs a name for it, and nobody writes one by hand. */
const BINARY = /\.(?:wasm|py[cod]|class|o|a|so|dylib|dll|lib|pdb|rlib|rmeta|node|asar|blockmap|pcm|pch|dia|scan|priors|swift(?:module|doc|sourceinfo)|woff2?|ttf|otf|eot)$/is
/** What a compiler or a bundler writes as text. Of these the kind is enough. */
const TEXT = /\.(?:[cm]?jsx?|d\.[cm]?ts|map|css|d|h|hpp|tsbuildinfo|timestamp|swift(?:deps|constvalues|filelist)?|modulemap)(?:\.(?:gz|br))?$|\.license\.txt$|(?:^|\/)contents\/info\.plist$|(?:^|\/)cachedir\.tag$/is
const PAGE = /\.html?$/i
/** What a page is made from: a page, or a template that makes nothing else. */
const PAGE_SOURCE = /(?:\.html?)?\.(?:html?|astro|ejs|hbs|liquid|njk|pug)$/i
/** The lists a build writes about itself. Any other JSON has to be the same as a file Git has. */
const LISTS = /^(?:package|(?:asset-|ssr-)?manifest)\.json$|\.webmanifest$/i
/** A bundler's name for a file it copies: `logo-a1B2c3D4.png`, `token.3f2a9c1b.js`. */
const HASHED = /[-.](?=[\w-]*[0-9A-Z])[\w-]{8,20}$/

/** What a source is called, and everything that is made from it, without its endings. */
const ENDING = /\.(?:d|gz|br|map|[cm]?[jt]sx?|vue|svelte|astro|s?css|sass|less|styl|html?|svg|swift(?:deps|constvalues|module|doc|sourceinfo)?|dia|o|rs|py[cod]?|c|cc|cpp|cxx|mm?|h|hpp|go|java|kt|class)$/i
const SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|s?css|sass|less|styl|html?|svg|swift|rs|py|c|cc|cpp|cxx|mm?|h|hpp|go|java|kt)$/i
const stem = (name: string): string => {
  let bare = name
  while (ENDING.test(bare)) bare = bare.replace(ENDING, '')
  return bare
}

/** Folders only the tool itself writes in, by what they are called. Whatever a dependency or the compiler names there is not the person's. */
const PACKED = /(?:^|\/)[^/]+\.(?:app|framework|bundle|dSYM)\//
const PLACES: Readonly<Record<string, RegExp>> = {
  '.build': /^(?:checkouts|artifacts|repositories|plugins|index-build)\/|(?:^|\/)(?:[^/]+\.noindex|[^/]*ExplicitPrecompiledModules|ModuleCache|index\/store|v5|[^/]+\.(?:build|swiftmodule|product|xctest))\/|^(?:[^/]+\/)?(?:debug|release)\/description\.json$|^(?:workspace-state\.json|[^/]+\.(?:yaml|pif)|\.lock|\.buildSystem_\w+)$|\/swift-version-[\w-]+\.txt$/,
  target: /(?:^|\/)(?:\.fingerprint|incremental|build\/[^/]+-[0-9a-f]{16})\/|(?:^|\/)\.cargo-(?:\w+-)?lock$|^\.rustc_info\.json$|^(?:[^/]+\/)?doc\/.*\.(?:html|svg)$/,
}
/** Cargo names what it makes after the crate and a hash of it: `env_logger-0123456789abcdef`. */
const CARGO = /-[0-9a-f]{16}(?:\.[^/]*)?$/
/** What a Swift build writes for itself, at the places it writes them: every `.build` has its database. */
const SWIFT_OWN = /^(?:[^/]+-[^/]+-[^/]+\/)?build\.db$|\/XCBuildData\/build\.db$|^out\/Intermediates\.noindex\/.*\.xcent\.der$/

export const entriesOf = (root: string, folder: string, disk: Disk): Promise<Dirent[]> =>
  disk(() => readdir(join(root, folder), { withFileTypes: true }))

/**
 * Whether a folder holds nothing but folders, however deep: no file, no link,
 * nothing else that has a name, and no other disk. One that cannot be read
 * throws. Nothing of a person's is in such a folder, so it keeps no worktree.
 */
export const isHollow = async (root: string, folder: string, disk: Disk): Promise<boolean> => {
  const { dev } = await disk(() => lstat(root))
  for (const left = [folder]; left.length;) {
    const at = left.pop()!, info = await disk(() => lstat(join(root, at)))
    if (!info.isDirectory() || info.dev !== dev) return false
    for (const entry of await entriesOf(root, at, disk)) {
      if (!entry.isDirectory()) return false
      left.push(`${at}/${entry.name}`)
    }
  }
  return true
}

export const isRepository = (entries: readonly Dirent[]): boolean => {
  const names = new Set(entries.map(entry => entry.name.toLowerCase()))
  // A bare one has no `.git`.
  return names.has('.git') || names.has('.hg') || names.has('.svn') || names.has('head') && names.has('objects')
}

/** So much is read to compare a file under any name with what Git has. A larger one is compared with those of its own name. */
const READ_WHOLE = 16 * 1024 * 1024

/** The files Git has: which of them a file in a build folder comes from, or is a copy of. */
export class Tracked {
  #named: Map<string, string[]> | null = null
  #stems: Map<string, string[]> | null = null
  #pages: Map<string, string[]> | null = null
  #contents: Set<string> | null = null
  constructor(private readonly root: string, private readonly files: readonly TrackedFile[], private readonly disk: Disk) {}
  get #paths(): readonly string[] { return this.files.map(file => file.path) }

  /** `tail` is the name without its endings, after the folders above it whose names count as well. */
  hasSource(tail: string): boolean {
    this.#stems ??= group(this.#paths.filter(path => SOURCE.test(path)).map(path => path.slice(0, path.lastIndexOf('/') + 1) + stem(basename(path))))
    return [tail, tail.replace(HASHED, '')].some(name => isIn(this.#stems!, name))
  }

  /** The same for a page, which only another page or its template is a source of. */
  hasPage(tail: string): boolean {
    this.#pages ??= group(this.#paths.filter(path => PAGE_SOURCE.test(path)).map(path => path.replace(PAGE_SOURCE, '')))
    return isIn(this.#pages, tail)
  }

  /** Whether Git has this very content, under whatever name. */
  async hasCopy(path: string, size: number): Promise<boolean> {
    if (size <= READ_WHOLE) {
      this.#contents ??= new Set(this.files.map(file => file.oid))
      const content = await this.disk(() => readFile(join(this.root, path)))
      const id = createHash(this.files[0]?.oid.length === 64 ? 'sha256' : 'sha1').update(`blob ${content.length}\0`).update(content).digest('hex')
      if (this.#contents.has(id)) return true
    }
    // What a checkout writes can differ from what Git has: line ends, a filter.
    this.#named ??= group(this.#paths)
    for (const source of this.#named.get(basename(path)) ?? []) {
      const info = await this.disk(() => lstat(join(this.root, source))).catch(() => null)
      if (!info?.isFile() || info.size !== size) continue
      const [one, other] = await Promise.all([source, path].map(file => this.disk(() => readFile(join(this.root, file)))))
      if (one!.equals(other!)) return true
    }
    return false
  }
}
const isIn = (sources: ReadonlyMap<string, readonly string[]>, name: string): boolean =>
  sources.get(basename(name))?.some(source => source === name || source.endsWith(`/${name}`)) === true
const group = (paths: readonly string[]): Map<string, string[]> => {
  const found = new Map<string, string[]>()
  for (const path of paths) { const name = basename(path), there = found.get(name); if (there) there.push(path); else found.set(name, [path]) }
  return found
}

/** Mach-O in its four forms, one for several processors, and ELF. */
const PROGRAM = /^(?:feedfac[ef]|c[ef]faedfe|cafebabe|7f454c46)/

/** Looks through all of a build folder or an environment. `entry` is Git's own for the worktree. `seen` hears of every file and folder in it. */
export const ownWithin = async (root: string, entry: string, top: string, tracked: Tracked, disk: Disk, seen?: (path: string) => void): Promise<Found> => {
  const own: string[] = [], tool = basename(top), place = PLACES[tool]
  const isInstalled = tool === '.venv' ? await installedIn(root, entry, top, disk) : null
  let repository = false

  /** Whether a file in a build folder is one a build writes. `said` is where in its path the words begin. */
  const isBuilt = async (path: string, said: number, beside: ReadonlySet<string>): Promise<boolean> => {
    const inside = path.slice(top.length + 1), name = basename(path)
    if (place?.test(inside) || PACKED.test(inside) || BINARY.test(name)) return true
    // A program or a library of Rust, and the list of what it was made from.
    if (tool === 'target' && (CARGO.test(name) || /\.d$/.test(name) && [name.slice(0, -2), name.replace(/\.d$/, '.rlib')].some(other => beside.has(other)) || beside.has(`${name}.d`))) return true
    // Beside the file it was packed from, which is looked at itself.
    if (said < 0 && (TEXT.test(inside) || LISTS.test(name) || COMPRESSED_COPY.test(name) && beside.has(name.replace(COMPRESSED_COPY, '')))) return true
    const above = said < 0 ? '' : path.slice(said, path.length - name.length)
    if (PAGE.test(name) ? tracked.hasPage(above + name.replace(PAGE, '')) : said >= 0 && TEXT.test(name) && ENDING.test(name) && tracked.hasSource(above + stem(name))) return true
    const info = await disk(() => lstat(join(root, path)))
    if (info.size === 0 || await tracked.hasCopy(path, info.size)) return true
    return said < 0 && !name.includes('.') && PROGRAM.test((await disk(() => readFile(join(root, path)))).subarray(0, 4).toString('hex'))
  }

  // A folder called `secrets` says what its files are, whatever they are called.
  for (let level = [{ folder: top, said: -1 }]; level.length;) {
    const next: typeof level = []
    await each(level, async ({ folder, said }) => {
      const entries = await entriesOf(root, folder, disk), beside = new Set(entries.map(entry => entry.name))
      if (isRepository(entries)) { own.push(`${folder}/`); repository = true; return }
      for (const entry of entries) {
        const path = `${folder}/${entry.name}`, says = said >= 0 ? said : saysOwn(entry.name) && !(tool === 'target' && CARGO.test(entry.name)) ? folder.length + 1 : -1
        seen?.(path)
        const theirs = !entry.isFile() ? isOwnName(entry.name)
          : isInstalled ? !await isInstalled(path)
          : isOwnName(entry.name) ? !(tool === '.build' && SWIFT_OWN.test(path.slice(top.length + 1)))
          : !await isBuilt(path, says, beside)
        if (theirs && !(entry.isDirectory() && await isHollow(root, path, disk))) own.push(entry.isDirectory() ? `${path}/` : path)
        else if (entry.isDirectory()) next.push({ folder: path, said: says })
      }
    })
    level = next
  }
  return { own, repository }
}

/** What makes an environment writes these itself: its settings, and the names Python has in it. */
const ENVIRONMENT_OWN = /^(?:pyvenv\.cfg|cachedir\.tag|(?:bin|scripts)\/(?:pythonw?[\d.]*t?|𝜋thon)(?:\.exe)?|lib\/(?:[^/]+\/)?site-packages\/_virtualenv\.(?:py|pth))$/iu
interface Listed { readonly size: string; readonly hash: string }

/**
 * Whether an installer wrote a file in a Python environment: it is in the
 * record of a package there, with the content that says, or it is the
 * environment's own. Of code for a machine the size is enough: it is most of
 * an environment, and nobody edits it.
 */
const installedIn = async (root: string, entry: string, top: string, disk: Disk): Promise<(path: string) => Promise<boolean>> => {
  const at = (path: string) => disk(() => lstat(join(root, path)))
  const textOf = (path: string) => disk(() => readFile(join(root, path), 'utf8'))
  const foldersIn = (folder: string): Promise<readonly string[]> => entriesOf(root, folder, disk)
    .then(entries => entries.filter(entry => entry.isDirectory()).map(entry => entry.name), error => { absent(error); return [] })
  const listed = new Map<string, Listed[]>(), sites = [`${top}/Lib/site-packages`]
  for (const lib of ['lib', 'lib64']) if (await at(`${top}/${lib}`).then(info => info.isDirectory(), absent)) sites.push(...(await foldersIn(`${top}/${lib}`)).map(name => `${top}/${lib}/${name}/site-packages`))
  for (const site of sites) await each((await foldersIn(site)).filter(name => name.endsWith('.dist-info')), async name => {
    for (const line of (await textOf(`${site}/${name}/RECORD`).catch(error => absent(error)) || '').split(/\r?\n/)) {
      const [, quoted, bare, hash, size] = /^(?:"((?:[^"]|"")*)"|([^,]*)),([^,]*),(\d*)$/.exec(line) ?? []
      const file = quoted?.replaceAll('""', '"') ?? bare
      if (!file) continue
      const path = posix.join(site, process.platform === 'win32' ? file.replaceAll('\\', '/') : file), there = listed.get(path), one = { size: size!, hash: hash! }
      if (there) there.push(one); else listed.set(path, [one])
    }
  })
  const isAsListed = async (path: string, found: number, { size, hash }: Listed): Promise<boolean> => {
    if (size && size !== String(found)) return false
    if (size && hash && BINARY.test(path)) return true
    const [kind, digest] = hash.split('=', 2) as [string, string]
    if (!/^sha(?:256|384|512)$/.test(kind)) return false
    return createHash(kind).update(await disk(() => readFile(join(root, path)))).digest('base64url') === digest
  }
  /** The environment by its own path. A removal has the folder under another name for as long as it looks. */
  const isActivate = async (path: string): Promise<boolean> => {
    const file = join(entry, 'gitdir'), home = await disk(() => readFile(file, 'utf8')).then(text => dirname(gitLink(file, text)), error => { absent(error); return root })
    return isActivateScript(await textOf(path), join(home, top), await textOf(`${top}/pyvenv.cfg`))
  }
  return async path => {
    const inside = path.slice(top.length + 1), name = basename(path)
    if (/\.py[co]$/.test(name) || ENVIRONMENT_OWN.test(inside) || sites.some(site => path === `${site}/${basename(dirname(path))}/RECORD`)) return true
    const { size } = await at(path)
    if (inside === '.lock') return size === 0
    if (inside === '.gitignore') return (await textOf(path)).split(/\r?\n/).every(line => /^(?:\*|#.*|)$/.test(line))
    for (const one of listed.get(path) ?? []) if (await isAsListed(path, size, one)) return true
    return /^(?:bin|scripts)\/[^/]+$/i.test(inside) && size < 64 * 1024 && await isActivate(path)
  }
}

/** Packages are many and are not read. Only what lies on top is: a clone, a patch being written, a file put there. */
export const ownOnTop = async (root: string, top: string, disk: Disk, seen?: (path: string) => void): Promise<Found> => {
  const entries = await entriesOf(root, top, disk)
  if (isRepository(entries)) return { own: [`${top}/`], repository: true }
  const own: string[] = [], packages: string[] = []
  let repository = false
  for (const entry of entries) {
    const path = `${top}/${entry.name}`
    seen?.(path)
    if (entry.isDirectory() && (entry.name === '.pnpm_patches' || /^\.env/i.test(entry.name)) && await isHollow(root, path, disk)) continue
    if (entry.name === '.pnpm_patches') own.push(`${path}/`)
    // A package is a folder, and may be called `lodash.zip`. Only a package manager's own list is a file, and starts with a dot.
    else if (/^\.env/i.test(entry.name) || entry.isFile() && (!entry.name.startsWith('.') || isOwnName(entry.name))) own.push(path)
    else if (entry.isDirectory() && entry.name.startsWith('@')) {
      for (const scoped of await entriesOf(root, path, disk)) { seen?.(`${path}/${scoped.name}`); if (scoped.isDirectory()) packages.push(`${path}/${scoped.name}`) }
    } else if (entry.isDirectory() && !entry.name.startsWith('.')) packages.push(path)
  }
  const there = (path: string): Promise<boolean> => disk(() => lstat(join(root, path))).then(() => true, absent)
  await each(packages, async path => {
    if (!(await Promise.all(['.git', '.hg', '.svn'].map(name => there(`${path}/${name}`)))).some(Boolean) && !(await there(`${path}/HEAD`) && await there(`${path}/objects`))) return
    own.push(`${path}/`)
    repository = true
  })
  return { own, repository }
}
const absent = (error: NodeJS.ErrnoException): false => {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false
  throw error
}

const AT_ONCE = 32
export const each = async <T>(all: readonly T[], work: (one: T) => Promise<void>): Promise<void> => {
  for (let at = 0; at < all.length; at += AT_ONCE) await Promise.all(all.slice(at, at + AT_ONCE).map(work))
}
