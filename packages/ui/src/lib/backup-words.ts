import type { BackupFile, BackupReport } from '@harnessdesk/protocol'

/**
 * What General › Backup says after an export or a restore, each kind counted
 * with its noun — never a field name. Kept apart from the rows that say it so
 * each sentence can be read without a screen.
 *
 * A restore names only what came back. An export keeps its zeros: a person
 * relies on that file later, and "0 conversations" is the one moment they can
 * still see it does not hold what they thought it did.
 *
 * Nothing is counted as something it is not. An export that left lines out —
 * ones this build could not read — says so. A restore says apart what was
 * already here, what it refused — a record it could not read, or one a backup
 * may not write here — and what could not be written.
 */

/** "1 runtime", "3 runtimes" — a count and its noun, the noun's plural by adding an s. */
export const count = (n: number, noun: string): string => `${n} ${n === 1 ? noun : `${noun}s`}`

/** Every Seat and fact a backup carries, counted as the lines its stores hold. */
const recordsIn = (backup: BackupFile): number =>
  (backup.evidence ?? []).reduce((sum, one) => sum + one.seats.length + one.facts.length, 0)

/** The lines its stores held that the exporting build could not read, and so left out. */
const unreadableIn = (backup: BackupFile): number =>
  (backup.evidence ?? []).reduce((sum, one) => sum + (one.unreadable ?? 0), 0)

/** "3 preferences, 1 Agent and 2 projects", leaving out a kind with none; empty when every one is none. */
const listed = (kinds: readonly (readonly [n: number, noun: string, after?: string])[]): string => {
  const some = kinds.filter(([n]) => n > 0).map(([n, noun, after = '']) => `${count(n, noun)}${after}`)
  return some.length > 1 ? `${some.slice(0, -1).join(', ')} and ${some.at(-1)}` : some[0] ?? ''
}

const namesAndProjects = (names: number, projects: number): string =>
  listed([[names, 'conversation name'], [projects, 'project']])

/** What the backup was made without, said before everything it carried: a person keeps a backup to rely on it. */
const missingFrom = (backup: Pick<BackupFile, 'missing'>): string =>
  backup.missing?.length ? `This backup is not complete. ${backup.missing.map(({ what, why }) => `${what}: ${why}`).join(' ')} ` : ''

export const exportedSentence = (backup: BackupFile): string => {
  const left = unreadableIn(backup)
  const also = namesAndProjects(backup.names?.length ?? 0, backup.projects?.length ?? 0)
  return `${missingFrom(backup)}Exported ${count(backup.agents.length, 'runtime configuration')}, ${count(backup.agentFolders?.length ?? 0, 'Agent')} of yours, ${count(backup.transcripts.length, 'conversation')} and ${count(recordsIn(backup), 'record')} of seats and work evidence.${left > 0 ? ` ${count(left, 'record')} this build cannot read ${left === 1 ? 'was' : 'were'} left out.` : ''}${also ? ` It also carries ${also}.` : ''}`
}

/** What came back that the sentence has no name for: Team records, project memory and provenance. */
const othersRestored = ({ goals, memory, provenance }: BackupReport): number =>
  (goals?.restored ?? 0) + (goals?.lanesRestored ?? 0) + (memory?.restored ?? 0) + provenance.restored

export const restoredSentence = (report: BackupReport): string => {
  const here =
    report.agents.skipped + report.transcripts.skipped + report.agentFolders.skipped + report.evidence.duplicate
  const { refused, failed } = report.evidence
  const restored = listed([
    [report.agents.restored, 'runtime configuration'],
    [report.agentFolders.restored, 'Agent'],
    [report.seating.restored, 'seat choice'],
    [report.preferences, 'preference'],
    [report.transcripts.restored, 'conversation'],
    [report.evidence.restored, 'record', ' of seats and work evidence'],
  ])
  const added = namesAndProjects(report.names?.restored ?? 0, report.projects?.restored ?? 0)
  const others = othersRestored(report)
  const leftOut = [
    here > 0 ? `${here} already here or newer, left alone.` : '',
    refused > 0 ? `${count(refused, 'record')} refused: this desk could not read ${refused === 1 ? 'it' : 'them'}, or a backup may not write ${refused === 1 ? 'it' : 'them'} here.` : '',
    failed > 0 ? `${count(failed, 'record')} could not be written.` : '',
  ].filter(Boolean)
  const nothing = !restored && !added && others === 0
  return missingFrom(report) + [
    restored ? `Restored ${restored}.` : '',
    !restored && !added && others > 0 ? `Restored ${count(others, 'other saved record')}.` : '',
    nothing ? 'Nothing was restored.' : '',
    nothing && leftOut.length === 0 ? 'What this backup holds is already here, or cannot be added here.' : '',
    ...leftOut,
    added ? `Added ${added}.` : '',
  ].filter(Boolean).join(' ')
}
