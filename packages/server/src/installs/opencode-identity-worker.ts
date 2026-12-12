import { parentPort, workerData } from 'node:worker_threads'

import { readForeignDatabase } from '../ledger/foreign-db.js'

const providers = readForeignDatabase(workerData as string, db => {
  // Older stores keep credentials only in auth.json.
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'credential'").get()) return []
  return db.prepare('SELECT DISTINCT integration_id AS provider FROM credential WHERE active = 1').all()
    .flatMap(row => typeof row['provider'] === 'string' ? [row['provider']] : [])
})
parentPort!.postMessage(providers)
