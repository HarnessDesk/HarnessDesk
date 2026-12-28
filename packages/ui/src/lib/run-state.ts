import { endedOnPersonAnswer, type FlowExecution } from '@harnessdesk/protocol'

/** Where a Run stands, in the one word every page uses for it. */
export const RUN_WORDS = { running: 'Running', settled: 'Done', stopped: 'Stopped', stalled: 'Needs you' } as const

/**
 * A Run's word from its record. A Run that waits for a person's answer is still
 * "running" on the record, so the page that knows about the wait says so.
 */
export const runStateWord = (run: FlowExecution, waiting = false, continued = false): typeof RUN_WORDS[keyof typeof RUN_WORDS] =>
  endedOnPersonAnswer(run) ? RUN_WORDS.stopped
    : run.end?.kind === 'budget' || run.end?.kind === 'unrouted' || (waiting && run.state === 'running') || run.state === 'stalled'
      ? RUN_WORDS[continued ? 'stopped' : 'stalled']
    : RUN_WORDS[run.state]
