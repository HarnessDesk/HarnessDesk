import { useEffect, useMemo, useRef, type RefObject } from 'react'

import type { Turn } from '@harnessdesk/protocol'

import { Menu, MenuItem, Popover } from '../design'
import { instant } from '../lib/clock'
import { clockFormat } from '../lib/limits'
import { neighbourPrompt, promptOutline, PROMPT_STEP_EVENT, showsOutline, type OutlineEntry } from '../lib/prompt-outline'
import { OutlineIcon } from './Icons'

/** "7:57 PM" today, "Aug 22, 7:57 PM" otherwise; nothing for a stamp that is not one. */
const whenOf = (at: number | undefined): string | undefined => {
  const stamp = instant(at)
  if (stamp === null) return undefined
  const date = new Date(stamp)
  const time = clockFormat('time', date)
  const today = new Date()
  const sameDay = date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate()
  return sameDay ? time : `${clockFormat('day', date)}, ${time}`
}

/** A component of its own, so the rows of a long chat are made when the list is open and not with every word of an answer. */
const OutlineMenu = ({ entries, close, onJump }: { readonly entries: readonly OutlineEntry[]; readonly close: () => void; readonly onJump: (turnId: string) => void }) => (
  <Menu close={close}>
    {entries.map(entry => (
      <MenuItem key={entry.turnId} label={entry.firstLine} title={entry.firstLine} value={whenOf(entry.at)}
        onSelect={() => { close(); onJump(entry.turnId) }} />
    ))}
  </Menu>
)

/**
 * Your messages: what you asked in this conversation, in order, each a way
 * back to where you asked it. Offered once the conversation is long enough
 * that scrolling is slower than choosing.
 */
export const PromptOutline = ({ turns, onJump }: { readonly turns: readonly Turn[]; readonly onJump: (turnId: string) => void }) => {
  const entries = useMemo(() => promptOutline(turns), [turns])
  if (!showsOutline(entries)) return null
  return (
    <Popover title="Your messages" label={<OutlineIcon />} triggerVariant={{ variant: 'ghost', size: 'icon-sm' }} icons="none" panelWidth="wide">
      {close => <OutlineMenu entries={entries} close={close} onJump={onJump} />}
    </Popover>
  )
}

/** Where the person's message for a turn sits in the transcript. */
export const promptElement = (scroll: HTMLElement | null, turnId: string): HTMLElement | null =>
  scroll?.querySelector<HTMLElement>(`[data-turn="${CSS.escape(turnId)}"][data-part="prompt"]`) ?? null

/**
 * The step shortcuts: from the message nearest the top of the transcript to the
 * one before or after it. Position is read from the rendered messages, since
 * where the reader has scrolled to is the one thing only the DOM knows. In a
 * long chat most turns rest far away or are not drawn yet: `restingTops` says
 * where those stand.
 */
export const usePromptSteps = ({ scroll, turns, active, jump, restingTops }: {
  readonly scroll: RefObject<HTMLElement | null>
  readonly turns: readonly Turn[]
  readonly active: () => boolean
  readonly jump: (turnId: string) => void
  readonly restingTops?: () => ReadonlyMap<string, number> | undefined
}): void => {
  const latest = useRef({ turns, active, jump, restingTops })
  latest.current = { turns, active, jump, restingTops }
  // The last message stepped to: near the end of the scroll it cannot reach the
  // top, and would otherwise be the next message again, and again.
  const lastStep = useRef<string | null>(null)
  useEffect(() => {
    const onStep = (event: Event): void => {
      const now = latest.current
      const element = scroll.current
      if (!element || !now.active()) return
      const direction = (event as CustomEvent<'previous' | 'next'>).detail
      const style = getComputedStyle(element)
      const edge = element.getBoundingClientRect().top + (Number.parseFloat(style.scrollPaddingTop) || 0)
      const resting = now.restingTops?.()
      const tops = promptOutline(now.turns).flatMap(entry => {
        const top = resting?.get(entry.turnId) ?? promptElement(element, entry.turnId)?.getBoundingClientRect().top
        return top === undefined ? [] : [{ turnId: entry.turnId, top: top - edge }]
      })
      const atEnd = element.scrollTop + element.clientHeight >= element.scrollHeight - 1
      const from = lastStep.current === null ? -1 : tops.findIndex(one => one.turnId === lastStep.current)
      const ahead = direction === 'next' && atEnd && from >= 0 ? tops.slice(from + 1) : tops
      const target = neighbourPrompt(ahead, direction)
      if (target) { lastStep.current = target; now.jump(target) }
    }
    window.addEventListener(PROMPT_STEP_EVENT, onStep)
    return () => window.removeEventListener(PROMPT_STEP_EVENT, onStep)
  }, [scroll])
}
