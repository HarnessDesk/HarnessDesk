import type { FlowExecution, Intent } from '@harnessdesk/protocol'
import { runStory, type RunStory } from '@harnessdesk/client/views'
import { runPublication } from './review-publication'
import { runReasonWords } from './run-reason'
import type { RunStrip } from './team-overview'

export { runStory, stepsNotReached, type RunStory, type RunStoryState } from '@harnessdesk/client/views'

/**
 * The one story of a Team's Run, from the facts the window holds: the Teams
 * list card, the Run card and the Work view's banner all read this.
 */
export const teamRunStory = (execution: FlowExecution, cards: readonly Pick<Intent, 'id' | 'role' | 'title'>[], run?: RunStrip | null): RunStory =>
  runStory({ execution, cards,
    publication: runPublication(run?.findingRun, run?.publicationOn !== false),
    findingReason: run?.findingRun?.reason ?? null,
    reasonWords: reason => runReasonWords(reason, execution.document.flow.rules) })
