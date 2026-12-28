import { useRef } from 'react'

import { useSnapshot, useStore } from '../state/context'
import { FrontDoor } from './FrontDoor'

export interface RaceStartProps {
  readonly root: string
  readonly task: string
  /** `cancelled` when the person closed it without starting: the caller gives the draft back, or `words` in its place. */
  readonly onClose: (cancelled?: boolean, words?: string) => void
}

/** The shortcut opens the ordinary New Team form, using the effective project shape. */
export const RaceStart = ({ root, task, onClose }: RaceStartProps) => {
  const store = useStore()
  const commandReturns = Boolean(useSnapshot().raceStart?.draft)
  // What the person made of the task here, if they touched it.
  const written = useRef(task)
  const cancel = (): void => {
    const words = written.current.trim()
    if (words && words !== task.trim()) onClose(true, words)
    else onClose(true)
  }
  return <FrontDoor context={{ kind: 'project', root }} initial={{ id: 'comparison' }} initialTask={task} commandReturns={commandReturns}
    onTaskChange={value => { written.current = value }}
    onClose={cancel} onStarted={execution => { store.openGoal(execution.goal); onClose() }} />
}
