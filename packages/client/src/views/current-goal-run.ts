import type { FlowExecution, Goal } from '@harnessdesk/protocol'

/** The current Run among a Team's executions. A named Run that has not loaded never falls back to an earlier ending. */
export function currentGoalRun(executions: readonly FlowExecution[], origin: Goal['origin'] | undefined, reservation?: string): FlowExecution | undefined {
  const original = origin?.kind === 'flow' ? origin.run : undefined
  return executions.find(run => run.id === reservation)
    ?? executions.find(run => run.state === 'running' || run.state === 'stalled')
    ?? executions.find(run => run.id === original)
    ?? (reservation === undefined && original === undefined ? executions.at(-1) : undefined)
}
