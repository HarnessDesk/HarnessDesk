import { parseRunRecordQuery, type RunRecordQuery, type RunRecordView } from '@harnessdesk/protocol'

import { defineProposal, type ProposalScope } from './proposals.js'

/**
 * `ctx.runRecord` — a plugin reads its project's run record (the protocol's
 * `run-record.ts`): the jobs that ended there, the answers to steps plugins
 * waited on, what was published from it, and what each turn delivered and
 * changed. A proposed API: a plugin gets it by naming `runRecord` in its
 * manifest's `proposedApi`, and it also needs `workspace.read`, since the
 * record names the project's files.
 *
 * It reads; nothing here, or anywhere, writes to the record or takes from
 * it. The project is the one the plugin's call runs in — the open project,
 * or the checkout a tool call was admitted to — never one the plugin names.
 * The host answers: in the host process through the engine the server sets,
 * and in a plugin's own process through its parent, which checks the
 * proposal and the grant again and picks the project itself.
 */

export const RUN_RECORD_PROPOSAL = 'runRecord'

/** Where a read goes. `root` is the folder the call runs in; a plugin's own process leaves the choice to its parent. */
export interface RunRecordEngine {
  read(query: RunRecordQuery, root: string | null): Promise<RunRecordView>
}

export interface RunRecordApi {
  /**
   * One page of the project's record, newest first. Read on with `before`
   * set to the last entry's `at` while `more` is true. Filters narrow by
   * kind, by conversation and by turn.
   */
  read(query?: RunRecordQuery): Promise<RunRecordView>
}

declare module './proposals.js' {
  interface ProposedApis {
    /**
     * The project's run record, read-only: jobs with the commit they ran at
     * and what they made, answers to plugin steps, what was published, and
     * each turn's delivered and changed files. Needs `workspace.read` too.
     */
    readonly runRecord: RunRecordApi
  }
}

const state: { engine: RunRecordEngine | null } = { engine: null }

/** The host's reader, set by the server; a plugin's own process sets its parent. Null takes it away. */
export const setRunRecordEngine = (engine: RunRecordEngine | null): void => {
  state.engine = engine
}

export const RUN_RECORD_UNAVAILABLE = 'The run record is not available on this desk.'
export const RUN_RECORD_NO_PROJECT = 'No project is open, so there is no run record to read.'
const STOPPED = 'This plugin has stopped; its `ctx.runRecord` reads nothing.'

/** A read through the engine in force: what a plugin's parent answers with for a plugin in a process of its own. */
export const readRunRecord = (query: RunRecordQuery, root: string | null): Promise<RunRecordView> => {
  const engine = state.engine
  if (!engine) return Promise.reject(new Error(RUN_RECORD_UNAVAILABLE))
  return engine.read(query, root)
}

const runRecordFor = (scope: ProposalScope): RunRecordApi => {
  let stopped = false
  scope.onDispose(() => { stopped = true })
  return Object.freeze({
    async read(query: RunRecordQuery = {}): Promise<RunRecordView> {
      if (stopped) throw new Error(STOPPED)
      const clean = parseRunRecordQuery(query, 'query')
      const root = scope.runtime.workspace.root
      if (!root) throw new Error(RUN_RECORD_NO_PROJECT)
      // The record names the project's files, so reading it takes what reading them would.
      scope.gate.assertWorkspaceRead(root)
      return readRunRecord(clean, root)
    },
  })
}

defineProposal(RUN_RECORD_PROPOSAL, 'The project’s run record, read-only: jobs, answers, publications and each turn’s files: ctx.runRecord.', runRecordFor)
