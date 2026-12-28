import type { RunsUnseen } from '@harnessdesk/protocol'

import { sendAtLabel } from './queue'

/** What a conversation nobody sees does, in the words of a chip. Only one that works is said to run. */
export const runsSaid = (runs: RunsUnseen, now = Date.now()): string =>
  runs.kind === 'waits' ? 'Waits for your answer' : runs.kind === 'later' ? runs.at === undefined ? 'Message set for later' : sendAtLabel(runs.at, now) : 'Still running'

/** The time that follows the desk's sentence about a message set for later. */
export const laterSaid = (runs: RunsUnseen | undefined, now = Date.now()): string =>
  runs?.kind === 'later' && runs.at !== undefined ? `${sendAtLabel(runs.at, now)}.` : ''

/** Several of them in one notice: each kind counted by itself. */
export const runsCounted = (all: readonly (RunsUnseen | undefined)[]): string => {
  const waits = all.filter(runs => runs?.kind === 'waits').length, later = all.filter(runs => runs?.kind === 'later').length, works = all.length - waits - later
  return [works > 0 && `${works} ${works === 1 ? 'is' : 'are'} still running.`, waits > 0 && `${waits} ${waits === 1 ? 'waits' : 'wait'} for your answer.`,
    later > 0 && `${later} ${later === 1 ? 'has' : 'have'} a message set for later.`].filter(Boolean).join(' ')
}
