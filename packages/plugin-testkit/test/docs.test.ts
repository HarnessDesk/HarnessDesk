import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { manifestActionsProblem, parseManifest } from '@harnessdesk/cordis-host'

/**
 * Every manifest the documentation shows is one the manifest reader accepts.
 *
 * An author copies these blocks into `harnessdesk.plugin.json`, so a block the
 * reader refuses is a plugin that cannot be installed (#2769: a dotted id).
 * A JSON block with a top-level `id` and a field only a manifest has is a
 * manifest example. It must parse, declare its steps soundly, and name no
 * field a manifest does not have.
 */

const REPO = fileURLToPath(new URL('../../../../', import.meta.url))
const FIELDS = new Set(['id', 'name', 'main', 'engines', 'description', 'toolsDescription', 'version', 'permissions', 'configSchema', 'proposedApi', 'app', 'actions', 'offers'])
const MANIFEST_ONLY = ['name', 'main', 'engines', 'toolsDescription', 'permissions', 'configSchema', 'proposedApi', 'app', 'actions', 'offers']

const markdown = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
  const path = join(directory, entry.name)
  return entry.isDirectory() ? markdown(path) : entry.name.endsWith('.md') ? [path] : []
})

interface Example { readonly where: string; readonly value: Record<string, unknown> }

const examples = (): Example[] => [join(REPO, 'README.md'), ...markdown(join(REPO, 'docs'))].flatMap((file) => {
  const text = readFileSync(file, 'utf8')
  return [...text.matchAll(/```json\n([\s\S]*?)\n```/g)].flatMap((match) => {
    let value: unknown
    try {
      value = JSON.parse(match[1]!)
    } catch {
      return []
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return []
    const record = value as Record<string, unknown>
    if (typeof record['id'] !== 'string' || !MANIFEST_ONLY.some((field) => field in record)) return []
    const line = text.slice(0, match.index).split('\n').length + 1
    return [{ where: `${relative(REPO, file)}:${line}`, value: record }]
  })
})

test('every manifest example in the documentation is one the manifest reader accepts', () => {
  const found = examples()
  // The guide shows a manifest in several sections; finding none means this
  // test stopped seeing them, not that they are all right.
  assert.ok(found.length >= 5, `found only ${found.length} manifest examples`)
  const problems: string[] = []
  for (const { where, value } of found) {
    const unknown = Object.keys(value).filter((field) => !FIELDS.has(field))
    if (unknown.length) problems.push(`${where}: ${unknown.join(', ')} is not a manifest field`)
    try {
      const { manifest } = parseManifest(value, { path: where, directory: REPO, source: { kind: 'local', path: REPO } })
      const actions = manifestActionsProblem(manifest)
      if (actions) problems.push(`${where}: ${actions}`)
    } catch (error) {
      // The reader's refusal already names the file it read: here, the block.
      const message = (error as Error).message
      problems.push(message.startsWith(where) ? message : `${where}: ${message}`)
    }
  }
  assert.deepEqual(problems, [])
})

test('a manifest example the reader would refuse is caught, with where it is', () => {
  assert.throws(
    () => parseManifest({ id: 'acme.release' }, { path: 'docs/extending.md:1', directory: REPO, source: { kind: 'local', path: REPO } }),
    /docs\/extending\.md:1.*id must be lowercase letters, digits, and hyphens/,
  )
})
