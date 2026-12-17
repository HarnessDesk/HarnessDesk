import { splitContextContent } from './context-envelope.js'
import type { AgentItem } from './items.js'
import type { GitFileStatus } from './wire.js'

export interface WalkthroughAddress {
  readonly runtime: string
  readonly sessionId: string
  readonly staged: boolean
}

export type WalkthroughPart = 'committed' | 'working' | 'staged'

export interface WalkthroughFile {
  readonly part: WalkthroughPart
  readonly path: string
  readonly status: GitFileStatus['status']
  readonly diff: string
  readonly origin?: string
}

export interface WalkthroughRange {
  readonly side: 'before' | 'after'
  readonly start: number
  readonly end: number
}

export type WalkthroughFileRef = Pick<WalkthroughFile, 'part' | 'path'>
export type WalkthroughPlace = WalkthroughFileRef & WalkthroughRange
export type WalkthroughUncovered = WalkthroughFileRef & Partial<WalkthroughRange>

export interface WalkthroughView {
  readonly change: string | null
  readonly files: readonly WalkthroughFile[]
  readonly state: 'idle' | 'queued' | 'paused' | 'writing' | 'failed'
  readonly queuedId?: string
  readonly blocked?: string
  readonly result: {
    readonly outOfDate: boolean
    readonly omitted: number
    readonly stops: readonly {
      readonly title: string
      readonly text: string
      readonly places: readonly (WalkthroughPlace & { readonly available: boolean })[]
    }[]
  } | null
  readonly uncovered: readonly WalkthroughUncovered[]
}

export const WALKTHROUGH_CONTEXT = 'Walkthrough request'
export const WALKTHROUGH_REQUEST = 'Write a walkthrough of this change.'

export const isWalkthroughPrompt = (item: AgentItem): boolean => {
  if (item.type !== 'userMessage') return false
  const { text, injections } = splitContextContent(item.content)
  return text.trim() === WALKTHROUGH_REQUEST &&
    [...injections, ...(item.context ?? [])].some(block => block.label === WALKTHROUGH_CONTEXT)
}

/** The named fence is reserved for the payload, including while it is incomplete. */
export const WALKTHROUGH_FENCE = /^```walkthrough[^\S\r\n]*(?:\r?$)/m

export const walkthroughChatText = (text: string): string => {
  const fence = WALKTHROUGH_FENCE.exec(text)
  if (!fence) return text
  return text.slice(0, fence.index).trimEnd()
}
