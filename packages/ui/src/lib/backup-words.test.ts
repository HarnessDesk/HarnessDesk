import { expect, it } from 'vitest'

import type { BackupFile, BackupReport } from '@harnessdesk/protocol'

import { count, exportedSentence, restoredSentence } from './backup-words'

/* General › Backup's two sentences: a restore names what came back, an export counts every store it lists, evidence among them. */

const report = (over: Partial<BackupReport> = {}): BackupReport => ({
  agents: { restored: 2, skipped: 0 },
  preferences: 3,
  transcripts: { restored: 4, skipped: 0 },
  agentFolders: { restored: 1, skipped: 0 },
  seating: { restored: 1, skipped: 0 },
  provenance: { restored: 0, duplicate: 0, refused: 0 },
  evidence: { restored: 12, duplicate: 0, refused: 0, failed: 0 },
  ...over,
})

const backup = (evidence: BackupFile['evidence']): BackupFile => ({
  kind: 'harnessdesk-backup',
  version: 1,
  exportedAt: 1,
  hostVersion: '1.0.0',
  agents: [{ id: 'fake' }],
  preferences: {},
  transcripts: [],
  agentFolders: [],
  seating: null,
  ...(evidence ? { evidence } : {}),
})

it('a restore counts what the desk observed beside everything else it added', () => {
  expect(restoredSentence(report())).toBe(
    'Restored 2 runtime configurations, 1 Agent, 1 seat choice, 3 preferences, 4 conversations and 12 records of seats and work evidence.',
  )
  expect(count(1, 'record')).toBe('1 record')
})

it('describes a persisted-only agent as a runtime configuration, without claiming a runtime was restored', () => {
  const sentence = restoredSentence(report({
    agents: { restored: 1, skipped: 0 },
    preferences: 0,
    transcripts: { restored: 0, skipped: 0 },
    agentFolders: { restored: 0, skipped: 0 },
    seating: { restored: 0, skipped: 0 },
    evidence: { restored: 0, duplicate: 0, refused: 0, failed: 0 },
  }))
  expect(sentence).toBe('Restored 1 runtime configuration.')
  expect(sentence).not.toMatch(/restored \d+ runtimes?(?:,|\.|$)/i)
})

it('what was already here is counted once, evidence included', () => {
  expect(restoredSentence(report({ transcripts: { restored: 4, skipped: 1 }, evidence: { restored: 0, duplicate: 5, refused: 0, failed: 0 } }))).toBe(
    'Restored 2 runtime configurations, 1 Agent, 1 seat choice, 3 preferences and 4 conversations. 6 already here or newer, left alone.',
  )
})

it('what a restore refused and what it could not write are said apart, never as already here', () => {
  expect(restoredSentence(report({ evidence: { restored: 3, duplicate: 0, refused: 2, failed: 1 } }))).toBe(
    'Restored 2 runtime configurations, 1 Agent, 1 seat choice, 3 preferences, 4 conversations and 3 records of seats and work evidence. 2 records refused: this desk could not read them, or a backup may not write them here. 1 record could not be written.',
  )
})

const NOTHING: Partial<BackupReport> = {
  agents: { restored: 0, skipped: 0 },
  preferences: 0,
  transcripts: { restored: 0, skipped: 0 },
  agentFolders: { restored: 0, skipped: 0 },
  seating: { restored: 0, skipped: 0 },
  evidence: { restored: 0, duplicate: 0, refused: 0, failed: 0 },
}

it('a restore names only what came back', () => {
  expect(restoredSentence(report({ ...NOTHING, preferences: 3 }))).toBe('Restored 3 preferences.')
  expect(restoredSentence(report({ ...NOTHING, preferences: 3, transcripts: { restored: 1, skipped: 0 } }))).toBe(
    'Restored 3 preferences and 1 conversation.',
  )
})

it('a restore that added only names and projects says that, and nothing about the rest', () => {
  expect(restoredSentence(report({ ...NOTHING, names: { restored: 3, skipped: 0 }, projects: { restored: 1, skipped: 0 } }))).toBe(
    'Added 3 conversation names and 1 project.',
  )
})

it('a restore that brought nothing back says so, with what became of the rest', () => {
  expect(restoredSentence(report({ ...NOTHING, transcripts: { restored: 0, skipped: 6 } }))).toBe(
    'Nothing was restored. 6 already here or newer, left alone.',
  )
  expect(restoredSentence(report({ ...NOTHING, evidence: { restored: 0, duplicate: 0, refused: 1, failed: 2 } }))).toBe(
    'Nothing was restored. 1 record refused: this desk could not read it, or a backup may not write it here. 2 records could not be written.',
  )
})

it('a restore that brought nothing back and has no count to give still says why', () => {
  const why = 'Nothing was restored. What this backup holds is already here, or cannot be added here.'
  expect(restoredSentence(report({ ...NOTHING, names: { restored: 0, skipped: 2 } }))).toBe(why)
  expect(restoredSentence(report({ ...NOTHING, seating: { restored: 0, skipped: 1 } }))).toBe(why)
})

it('never says nothing was restored when kinds the sentence has no name for came back', () => {
  const goals = { restored: 1, duplicate: 0, conflict: 0, lanesRestored: 1, lanesDuplicate: 0, lanesConflict: 0 }
  const memory = { restored: 2, alreadyHere: 0, refused: 0, failed: 0 }
  expect(restoredSentence(report({ ...NOTHING, goals, memory, provenance: { restored: 1, duplicate: 0, refused: 0 } }))).toBe(
    'Restored 5 other saved records.',
  )
})

it('an export counts the records it carries, and says a kind it carries none of', () => {
  expect(exportedSentence(backup([{ project: '/work/repo', seats: [{}, {}], facts: [{}] }]))).toBe(
    'Exported 1 runtime configuration, 0 Agents of yours, 0 conversations and 3 records of seats and work evidence.',
  )
  expect(exportedSentence(backup(undefined))).toBe(
    'Exported 1 runtime configuration, 0 Agents of yours, 0 conversations and 0 records of seats and work evidence.',
  )
})

it('an export that left out lines it could not read says so', () => {
  expect(exportedSentence(backup([{ project: '/work/repo', seats: [{}], facts: [{}], unreadable: 2 }]))).toBe(
    'Exported 1 runtime configuration, 0 Agents of yours, 0 conversations and 2 records of seats and work evidence. 2 records this build cannot read were left out.',
  )
})

it('names and projects a backup carried are said after the rest, and only when there are some', () => {
  expect(restoredSentence(report({ names: { restored: 3, skipped: 1 }, projects: { restored: 1, skipped: 0 } }))).toBe(
    'Restored 2 runtime configurations, 1 Agent, 1 seat choice, 3 preferences, 4 conversations and 12 records of seats and work evidence. Added 3 conversation names and 1 project.',
  )
  expect(restoredSentence(report({ names: { restored: 0, skipped: 2 }, projects: { restored: 0, skipped: 0 } }))).not.toMatch(/Added/)
  expect(exportedSentence({ ...backup(undefined), names: [{ runtime: 'fake', sessionId: 's1', name: 'reviewer' }], projects: [] })).toMatch(
    / It also carries 1 conversation name\.$/,
  )
})

it('an export that is not whole says so first, with what is missing and why', () => {
  const missing = [
    { what: 'Runtime configurations', why: 'HarnessDesk could not read agents.json. Give your user access to it, then try again.' },
    { what: 'Seat choices', why: 'seating.json is not valid JSON. Fix or remove it, then try again.' },
  ]
  expect(exportedSentence({ ...backup(undefined), agents: [], missing } as BackupFile)).toBe(
    'This backup is not complete. Runtime configurations: HarnessDesk could not read agents.json. Give your user access to it, then try again. Seat choices: seating.json is not valid JSON. Fix or remove it, then try again. Exported 0 runtime configurations, 0 Agents of yours, 0 conversations and 0 records of seats and work evidence.',
  )
})

it('a restore repeats what the backup could not carry, before what it added', () => {
  const missing = [{ what: 'Conversation names', why: 'HarnessDesk could not read names.json.' }]
  expect(restoredSentence(report({ missing }))).toMatch(
    /^This backup is not complete\. Conversation names: HarnessDesk could not read names\.json\. Restored 2 /,
  )
})
