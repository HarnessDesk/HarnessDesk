import type { ReactNode } from 'react'

import { cn } from '@/lib/utils'
import { CheckIcon } from '../../components/Icons'
import { Dot, Spinner, Text } from '../patterns/Settings'

/** What a piece of Team work is doing. `quiet` is everything that asks for no mark: not started, idle, stopped. */
export type WorkState = 'working' | 'needs' | 'done' | 'failed' | 'quiet'

const WORDS: Readonly<Record<string, WorkState>> = {
  working: 'working', running: 'working',
  'needs you': 'needs', 'waiting for you': 'needs',
  done: 'done', recorded: 'done', finished: 'done', settled: 'done',
  failed: 'failed', unavailable: 'failed',
}
/** The mark a state's own word stands for; a word that asks for nothing stays plain. */
const workStateOf = (word: string): WorkState => WORDS[word.toLowerCase()] ?? 'quiet'

/**
 * One look for each state of Team work, wherever it is read: a ring that turns
 * while it works, an orange dot when it waits on a person, a check once it is
 * done, a red dot when it failed, and plain words for the rest. Only the two
 * that ask for something take the page's own ink. The details after the word
 * leave whole, last first, where the line is short: a word cut in half says less
 * than no time at all. `whole` is for a reason that has the width of a card: it
 * is read rather than glanced at, so it takes the reading step and wraps.
 *
 * A state said in one of the app's own words needs no `state`: the word decides.
 */
export const StateMark = ({ children, state = typeof children === 'string' ? workStateOf(children) : 'quiet', details = [], whole = false, title }: { state?: WorkState; children: ReactNode; details?: readonly string[]; whole?: boolean; title?: string }) => (
  <span data-slot="state-mark" data-state={state} title={title} className="inline-flex max-w-full min-w-0 items-center gap-1.5 align-middle">
    {state === 'working' && <Spinner size="sm" aria-hidden="true" />}
    {(state === 'needs' || state === 'failed') && <span aria-hidden="true" className={cn('inline-flex shrink-0 items-center', whole && 'h-(--hd-line-sm) self-start')}><Dot tone={state === 'needs' ? 'warning' : 'danger'} /></span>}
    {state === 'done' && <span aria-hidden="true" className="inline-flex shrink-0 text-(--hd-muted-foreground)"><CheckIcon size={12} /></span>}
    <Text role={whole ? 'muted' : 'meta'} ink={state === 'needs' || state === 'failed' ? 'primary' : 'muted'} numeric className={whole ? 'min-w-0 break-words' : 'flex h-(--hd-line-xs) min-w-0 flex-wrap overflow-hidden'}>
      <span className={whole ? undefined : 'max-w-full min-w-0 truncate'}>{children}</span>
      {details.map(detail => <span key={detail} className="whitespace-pre">{` · ${detail}`}</span>)}
    </Text>
  </span>
)
