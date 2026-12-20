import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'

import type { PluginAppManifest } from '@harnessdesk/cordis-host'

/**
 * A plugin's screen, as the host keeps it: where its page is, and its icon
 * ready to draw. Everything here is read from the plugin's own folder, and
 * nothing outside that folder is ever read for it, however it is linked.
 */
export interface MemberApp {
  /** The page, relative to the plugin folder, as the manifest names it. */
  readonly entry: string
  /** The icon as a `data:` image the desk can draw in its own ink, or null. */
  readonly icon: string | null
}

/** An icon is a mark on a sidebar row; anything larger is not one. */
const ICON_LIMIT = 64 * 1024
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const within = (root: string, path: string): boolean => {
  const step = relative(root, path)
  return step === '' || (!step.startsWith('..') && !isAbsolute(step))
}

/** A path in the plugin folder, followed through links, refused if it lands outside. */
const inside = async (directory: string, path: string): Promise<string> => {
  const root = await realpath(directory)
  const real = await realpath(join(directory, path))
  if (!within(root, real)) throw new Error('A link leads outside its folder.')
  return real
}

const iconOf = async (directory: string, path: string): Promise<string | null> => {
  try {
    const file = await inside(directory, path)
    const bytes = await readFile(file)
    if (bytes.length === 0 || bytes.length > ICON_LIMIT) return null
    if (/\.png$/i.test(path)) {
      return bytes.subarray(0, PNG.length).equals(PNG) ? `data:image/png;base64,${bytes.toString('base64')}` : null
    }
    // Drawn as an image, an SVG runs no script and loads nothing; it only has to be one.
    return /<svg[\s>]/i.test(bytes.subarray(0, 4096).toString('utf8')) ? `data:image/svg+xml;base64,${bytes.toString('base64')}` : null
  } catch {
    return null
  }
}

/** What the host keeps of a manifest's screen; null for a plugin with none. */
export const readAppInfo = async (directory: string, app: PluginAppManifest | undefined): Promise<MemberApp | null> =>
  app ? { entry: app.entry, icon: app.icon ? await iconOf(directory, app.icon) : null } : null

/**
 * The folder a page's origin serves, its page's name in it, and the plugin's
 * own folder, which the desk holds every file it serves to (it never serves
 * the manifest, a hidden file or an installed package from there). The
 * folder is the entry's own, resolved through links and held inside the
 * plugin; a page that is missing, or a folder that leads elsewhere, is said
 * plainly.
 */
export const servedAppRoot = async (directory: string, entry: string): Promise<{ readonly root: string; readonly entry: string; readonly directory: string }> => {
  let root: string
  try {
    root = await inside(directory, dirname(entry))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Its app file is missing.')
    throw error
  }
  let page: string
  try {
    page = await inside(directory, entry)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Its app file is missing.')
    throw error
  }
  if (!within(root, page) || !(await stat(page)).isFile()) throw new Error('Its app file is missing.')
  return { root, entry: basename(entry), directory: await realpath(directory) }
}
