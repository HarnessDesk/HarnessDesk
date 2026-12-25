import type { FlowExecution, Goal } from '@harnessdesk/protocol'

/** The current Run among a Team's executions. A named Run that has not loaded never falls back to an earlier ending. */
export function currentGoalRun(executions: readonly FlowExecution[], origin: Goal['origin'] | undefined, reservation?: string): FlowExecution | undefined {
  const original = origin?.kind === 'flow' ? origin.run : undefined
  // A Run that a newer Run continues is history, whatever state it was left in.
  const continued = new Set(executions.flatMap(run => run.continues ? [run.continues] : []))
  const newest = (run: FlowExecution | undefined): FlowExecution | undefined => {
    for (let hops = 0; run && continued.has(run.id) && hops < executions.length; hops += 1) {
      const from: string = run.id
      run = executions.find(one => one.continues === from)
    }
    return run
  }
  return executions.find(run => run.id === reservation)
    ?? executions.find(run => (run.state === 'running' || run.state === 'stalled') && !continued.has(run.id))
    ?? newest(executions.find(run => run.id === original))
    ?? (reservation === undefined && original === undefined ? executions.at(-1) : undefined)
}
