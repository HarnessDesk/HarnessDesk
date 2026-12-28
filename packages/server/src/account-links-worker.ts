import { parentPort, workerData } from 'node:worker_threads'

import type { NamedPathsQuery } from './account-links.js'
import { readForeignDatabase } from './ledger/foreign-db.js'

const { path, table, column, prefixes, length } = workerData as NamedPathsQuery
const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`

const starts = readForeignDatabase(path, db => {
  // Any other form than the one this was measured on names nothing.
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table)) return []
  if (!db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ? AND type = 'TEXT'").get(table, column)) return []
  const read = db.prepare(`SELECT DISTINCT substr(${quoted(column)}, length(?1) + 1, ?2) AS start
    FROM ${quoted(table)} WHERE substr(${quoted(column)}, 1, length(?1)) = ?1`)
  return prefixes.flatMap(prefix => read.all(prefix, length))
    .flatMap(row => typeof row['start'] === 'string' ? [row['start']] : [])
})
parentPort!.postMessage(starts ?? [])
