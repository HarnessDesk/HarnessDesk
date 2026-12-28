import { parentPort, workerData } from 'node:worker_threads'

import type { LookAnswer, LookFailure, NamedPathsQuery } from './account-links.js'
import { readForeignDatabase } from './ledger/foreign-db.js'
import { InsightSourceChangedError } from './ledger/insight.js'

const { path, table, column, prefixes, length, copy } = workerData as NamedPathsQuery
const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`

const look = (): readonly string[] => readForeignDatabase(path, db => {
  // Any other form than the one this was measured on names nothing.
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table)) return []
  if (!db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ? AND type = 'TEXT'").get(table, column)) return []
  const read = db.prepare(`SELECT DISTINCT substr(${quoted(column)}, length(?1) + 1, ?2) AS start
    FROM ${quoted(table)} WHERE substr(${quoted(column)}, 1, length(?1)) = ?1`)
  return prefixes.flatMap(prefix => read.all(prefix, length))
    .flatMap(row => typeof row['start'] === 'string' ? [row['start']] : [])
}, { copy }) ?? []

/** SQLite's own numbers: 5 busy, 6 locked, 13 full. */
const failure = (error: unknown): LookFailure => {
  const { code, errcode } = error as { code?: unknown; errcode?: unknown }
  if (error instanceof InsightSourceChangedError || errcode === 5 || errcode === 6) return 'changing'
  return code === 'ENOSPC' || code === 'EDQUOT' || errcode === 13 ? 'space' : 'unreadable'
}

let answer: LookAnswer
try { answer = { starts: look() } } catch (error) { answer = { failed: failure(error) } }
parentPort!.postMessage(answer)
