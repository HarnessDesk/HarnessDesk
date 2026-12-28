/**
 * The two lines a release can come out on, and which of them this install follows.
 *
 * `stable` is every finished release and is what everyone gets. `beta` adds the versions named `x.y.z-beta.n`, for a
 * person who asked for them in Settings › General. Both lines only go forward: someone who leaves the beta keeps the
 * version they have until a finished release passes it.
 *
 * electron-updater's own beta support is not used to choose. It takes the newest entry of the release feed by date, so a
 * repair to the finished line (0.7.4), published after a beta (0.8.0-beta.2), would hide that beta from the people
 * waiting for it. The highest version is what a person means by the newest.
 */
import { readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const UPDATE_LINES = ['stable', 'beta']
const RELEASES = 'https://github.com/HarnessDesk/HarnessDesk/releases'
const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/

/** A version's numbers, with a finished release above its own betas; null for anything this app is not released as. */
const parts = (version) => {
  const match = VERSION.exec(version)
  return match && [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? Infinity : Number(match[4])]
}

export const compareVersions = (a, b) => {
  const left = parts(a), right = parts(b)
  for (let at = 0; at < 4; at += 1) if (left[at] !== right[at]) return left[at] - right[at]
  return 0
}

/** Whether a version is one of the beta line's own. */
export const isBeta = (version) => VERSION.exec(version)?.[4] !== undefined

/** The versions the release feed names above `current`, highest first. */
export const newerVersions = (feed, current) => {
  if (!parts(current)) return []
  const named = [...feed.matchAll(/\/releases\/tag\/v([^"<\s]+)"/g)].map((match) => match[1])
  return [...new Set(named)].filter((version) => parts(version) && compareVersions(version, current) > 0).sort((a, b) => compareVersions(b, a))
}

/**
 * Where the beta line's next update is, as a feed for electron-updater, or null when there is none.
 *
 * A tag can stand in the feed with nothing to install behind it, such as a release that was withdrawn, so a version
 * counts only when its update file answers.
 */
export const betaFeed = async ({ current, fetch }) => {
  const read = await fetch(`${RELEASES}.atom`)
  if (!read.ok) throw new Error(`The release list answered ${read.status}.`)
  for (const version of newerVersions(await read.text(), current)) {
    const url = `${RELEASES}/download/v${version}`
    const file = await fetch(`${url}/latest-mac.yml`, { method: 'HEAD' })
    // GitHub's downloads refuse a request for several ranges at once, which the generic feed would otherwise send.
    if (file.ok) return { provider: 'generic', url, useMultipleRangeRequest: false }
    if (file.status !== 404) throw new Error(`The update file of ${version} answered ${file.status}.`)
  }
  return null
}

/** The finished line's feed: GitHub's latest release, which is never a beta. */
export const STABLE_FEED = { provider: 'github', owner: 'HarnessDesk', repo: 'HarnessDesk' }

/**
 * The line this install follows, kept beside the app's other window facts rather than in the synced preferences: a
 * backup restored on another computer must not enter that one in the beta. Without a choice, a beta follows the beta
 * line, since the person installed one, and everything else the finished one.
 */
export const createUpdateLine = ({ directory, version, log = () => {} }) => {
  const path = join(directory, 'update-line.json')
  let line = isBeta(version) ? 'beta' : 'stable'
  let kept = false
  // A choice that is there and cannot be read is never written over by the app itself, only by the person's next one.
  let unread = false
  try {
    const saved = JSON.parse(readFileSync(path, 'utf8'))?.line
    if (UPDATE_LINES.includes(saved)) { line = saved; kept = true } else unread = true
  } catch (error) {
    unread = error?.code !== 'ENOENT'
    if (unread) log('update line could not be read', { error: String(error?.message ?? error) })
  }
  const set = async (next) => {
    if (!UPDATE_LINES.includes(next)) throw new Error('That is not an update line.')
    const partial = `${path}.${process.pid}.partial`
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(partial, `${JSON.stringify({ line: next })}\n`, { mode: 0o600 })
    await rename(partial, path)
    line = next
    kept = true
  }
  return {
    get: () => line,
    set,
    /** Installing a beta is the choice: written down, so the finished release that follows it does not undo it. */
    keep: async () => {
      if (kept || unread || line !== 'beta') return
      try { await set(line) } catch (error) { log('update line could not be kept', { error: String(error?.message ?? error) }) }
    },
  }
}
