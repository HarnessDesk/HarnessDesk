import type { ComponentProps } from 'react'

import { sanitizeHtml } from '../../lib/sanitize'
import { FlowGraph as Drawing, type FlowGraphProps } from './FlowGraph'
import { FlowStepRow as StepRow } from './FlowStepRow'
import { FlowWordsContext } from '../../lib/flow-words'

const transcriptWords = (value: string): string => {
  const box = document.createElement('template')
  box.innerHTML = sanitizeHtml(value)
  return box.content.textContent ?? ''
}

export const FlowGraph = (props: FlowGraphProps) => (
  <FlowWordsContext.Provider value={transcriptWords}><Drawing {...props} /></FlowWordsContext.Provider>
)

export const FlowStepRow = (props: ComponentProps<typeof StepRow>) => (
  <FlowWordsContext.Provider value={transcriptWords}><StepRow {...props} /></FlowWordsContext.Provider>
)
