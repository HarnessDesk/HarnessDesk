import { createHash } from 'node:crypto'
import { join } from 'node:path'

import { readFile } from './plain-fs.js'
import { entriesOf, isRepository, type Found } from './worktree-output.js'
import type { Disk } from './worktree-written.js'

/**
 * Whether a folder Git ignores holds only what Playwright left after a run.
 *
 * Nobody needs such a folder to come back, but only where every file in it is
 * known by its content, at the place Playwright puts it, does it count: the
 * list of the last run, to the letter; and the page of a report, whose code is
 * that of a published version and whose data is an archive and nothing after it.
 * No name and no setting of the project says that something is a report. One file
 * that is not known, and the folder is the person's own.
 *
 * Not known, and so it stays: any file in the `data` beside that page (the hash
 * in its name says that nobody edited it, and it can still be a picture a test
 * attached and the only copy), what a test attached in its own folder, the viewer
 * a report with traces brings, and a version nobody has listed. A coverage
 * report has nothing in it that tells an edited page from a written one.
 */

/** The digests of the page up to its data: Playwright 1.55 to 1.66. A test holds the version this project uses to the list. */
const PAGES: ReadonlySet<string> = new Set(`
c47e3cff0d4bd5d22631404d180a461d e63c0ed81138d21bc3b15023b897a675 e1481ac15cfca41ef4e06a88b2a244ac 9129e95ef9050357c8f0d7b6f380c3f6
fe70d3e2ebec9546a93622fb5c602073 25e0c84c13f9ebabfd2cc340df498926 937b31d73cc17f8bca5a91994474c8c6 0161ab3d0ce7e6e836a7d993cdbeb641
6f0506fa839724fab1fa4bff0df48c61 2f92cbb2bda8f05ae6657e5365670ae5 0d91b6895efde42e05397b8204ccd92f c12345fc5815d5305f8b5d840ae3657e
5133cf043c728eb18ab50805d53ec588
`.trim().split(/\s+/))
const DATA = /^<(template|script) id="playwrightReportBase64"(?: type="application\/zip")?>data:application\/zip;base64,([A-Za-z0-9+/]+={0,2})<\/\1>$/

const isPage = (page: Buffer): boolean => {
  const at = Math.max(...['template', 'script'].map(tag => page.lastIndexOf(`<${tag} id="playwrightReportBase64"`)))
  if (at < 0 || !PAGES.has(createHash('sha256').update(page.subarray(0, at)).digest('hex').slice(0, 32))) return false
  const zip = Buffer.from(DATA.exec(page.toString('latin1', at))?.[2] ?? '', 'base64')
  return zip.subarray(0, 4).equals(Buffer.from('PK\x03\x04')) && zip.subarray(-22, -18).equals(Buffer.from('PK\x05\x06'))
}

const isLastRun = (content: Buffer): boolean => {
  const text = content.toString()
  try {
    const { status, failedTests } = JSON.parse(text) as { status: string; failedTests: string[] }
    return /^(?:passed|failed|timedout|interrupted)$/.test(status) && failedTests.every(id => /^[0-9a-f]{20}-[0-9a-f]{20}$/.test(id))
      && text === JSON.stringify({ status, failedTests }, undefined, 2)
  } catch { return false }
}

/** So many that are not known are named. The folder stays by the first, and a large one is not read to its end. */
const NAMED = 20

/** Null when no report is in there; otherwise what in there is not known. `seen` hears of every file and folder beside a report. */
export const besidesReports = async (root: string, top: string, disk: Disk, seen?: (path: string) => void): Promise<Found | null> => {
  const own: string[] = [], inside: string[] = [], left = [top]
  let report = false, repository = false
  for (let folder; own.length < NAMED && (folder = left.shift());) {
    const at = folder, entries = await entriesOf(root, at, disk)
    if (isRepository(entries)) { own.push(`${at}/`); repository = true; continue }
    const holds = async (name: string, known: (content: Buffer) => boolean): Promise<boolean> =>
      entries.some(entry => entry.name === name && entry.isFile()) && known(await disk(() => readFile(join(root, at, name))))
    const page = await holds('index.html', isPage), run = await holds('.last-run.json', isLastRun)
    report ||= page || run
    for (const entry of entries) {
      const path = `${at}/${entry.name}`
      inside.push(path)
      if (entry.isDirectory()) left.push(path)
      else if (!(page && entry.name === 'index.html' || run && entry.name === '.last-run.json') && own.push(path) >= NAMED) break
    }
  }
  if (!report) return null
  if (seen) inside.forEach(seen)
  return { own, repository }
}
