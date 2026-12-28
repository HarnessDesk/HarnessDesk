import { readFileSync, renameSync, writeFileSync } from 'node:fs'

import { sessionId, type OptionValue, type SessionId } from '@harnessdesk/protocol'

/**
 * A silent session an agent without deletion keeps for good, and what it was first given: nothing was picked on it
 * then, so that is what a new conversation in its folder starts with. Opened again and put back to that, it answers
 * for the folder as a new one would.
 */
export interface KeptProbe {
  readonly cwd: string
  readonly at: number
  /** The agent's own version when it answered; another build is asked anew. */
  readonly build: string | null
  readonly model: string | null
  readonly values: Readonly<Record<string, OptionValue>>
}

/** A folder's own settings can change what a new conversation starts with, and nothing says so: asked anew once a day. */
export const KEPT_PROBE_MS = 24 * 60 * 60_000
const KEPT_FOLDERS = 200

/** Beside the list of probe ids, which an older version of the desk still reads. */
const fileBeside = (probeSessionsFile: string): string => `${probeSessionsFile.replace(/\.jsonl$/, '')}.folders.json`

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** What was kept, oldest first. A file that cannot be read keeps nothing: the agent is asked again. */
export const readKeptProbes = (probeSessionsFile: string): readonly (readonly [SessionId, KeptProbe])[] => {
  let saved: unknown
  try { saved = JSON.parse(readFileSync(fileBeside(probeSessionsFile), 'utf8')) } catch { return [] }
  if (!isRecord(saved)) return []
  return Object.entries(saved).flatMap(([id, one]) =>
    isRecord(one) && typeof one['cwd'] === 'string' && typeof one['at'] === 'number' && isRecord(one['values']) &&
    (one['build'] === null || typeof one['build'] === 'string') && (one['model'] === null || typeof one['model'] === 'string') &&
    Object.values(one['values']).every(value => typeof value === 'string' || typeof value === 'boolean')
      ? [[sessionId(id), one as unknown as KeptProbe] as const] : []).sort(([, a], [, b]) => a.at - b.at)
}

export const writeKeptProbes = (probeSessionsFile: string, kept: ReadonlyMap<SessionId, KeptProbe>): void => {
  const file = fileBeside(probeSessionsFile), staged = `${file}.${process.pid}.tmp`
  writeFileSync(staged, JSON.stringify(Object.fromEntries([...kept].slice(-KEPT_FOLDERS))), { mode: 0o600 })
  renameSync(staged, file)
}
