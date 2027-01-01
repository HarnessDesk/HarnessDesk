import { useLayoutEffect, useRef, type ComponentProps, type ReactNode } from 'react'
import { Bar } from '../ui/bar'
import { ChipLook } from '../ui/tone'
import { Chip, Dot, Text } from './Settings'
import styles from './Split.module.css'

/**
 * Several chats beside one another under one bar (docs/decisions.md, "One row
 * says where you are"). Each has one low head, and its words start under its
 * own name, in a wide tile too, so a name, what was said and the shared box
 * read along the same edges.
 */

/** The head of one chat: which one it is, who, how it stands, and what can be done to it. */
export const SplitHead = ({ letter, active, who, facts, doors }: {
  readonly letter: string
  /** The keyboard is in this one, among several. */
  readonly active: boolean
  readonly who: ReactNode
  readonly facts: ReactNode
  readonly doors: ReactNode
}) => <Bar as="header" rule="bottom" size="sm" inset="page" active={active} className={styles.head}>
  {/* Which one it is, in the letter's own ink: a colour here would judge one of them. */}
  <Chip tone="neutral" size="sm" className={styles.letter} title={`Attempt ${letter}`}><Text role="meta" ink="primary" weight="semibold">{letter}</Text></Chip>
  {who}
  <SplitFacts>{facts}</SplitFacts>
  <span className={styles.doors}>{doors}</span>
</Bar>

/** Who a chat is with, on one line: the model gives way whole before the name loses a letter. */
export const SplitWho = ({ face, name, title, model }: {
  readonly face: ReactNode; readonly name: string; readonly title: string; readonly model?: string | undefined
}) => <span className={styles.who}>
  {face}
  <Text role="row" truncate title={title}>{name}</Text>
  {model && <Text role="meta" className={styles.model} truncate>{model}</Text>}
</span>

/** How a chat stands, in words: a chip here is its word, since the head already encloses it. */
const SplitFacts = ({ children }: { readonly children: ReactNode }) => <ChipLook.Provider value="quiet"><span className={styles.facts}>{children}</span></ChipLook.Provider>

export const SplitState = ({ tone, pulse = false, children }: { readonly tone: ComponentProps<typeof Dot>['tone']; readonly pulse?: boolean; readonly children: string }) =>
  <span className={styles.state}><Dot tone={tone} pulse={pulse} aria-hidden /><Text role="meta">{children}</Text></span>

/**
 * The names as the head, where only one chat fits: no second row says the name
 * of the one on show again. More names than fit scroll in their one line, and
 * the one on show is always in sight; what that chat says and its controls stay.
 */
export const SplitNames = ({ shown, children, facts, doors }: {
  /** Which one is on show. */
  readonly shown: string; readonly children: ReactNode; readonly facts: ReactNode; readonly doors: ReactNode
}) => {
  const names = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = names.current
    if (!box) return
    const reveal = (): void => {
      const on = box.querySelector('[aria-selected="true"]')?.getBoundingClientRect(), room = box.getBoundingClientRect()
      if (!on) return
      if (on.left < room.left) box.scrollLeft -= room.left - on.left
      else if (on.right > room.right) box.scrollLeft += Math.min(on.right - room.right, on.left - room.left)
    }
    reveal()
    if (typeof ResizeObserver === 'undefined') return
    const size = new ResizeObserver(reveal)
    size.observe(box)
    return () => size.disconnect()
  }, [shown])
  return <Bar as="header" rule="bottom" size="sm" data-slot="side-by-side-names" className={styles.head}>
    <div ref={names} className={styles.names}>{children}</div>
    <span className={styles.end}><SplitFacts>{facts}</SplitFacts><span className={styles.doors}>{doors}</span></span>
  </Bar>
}

/** What is under a chat's head. `clears` keeps its last words above the box that several share. */
export const SplitBody = ({ clears, mode, children }: { readonly clears: boolean; readonly mode: string; readonly children: ReactNode }) =>
  <div className={styles.body} data-mode={mode} {...(clears ? { 'data-clear-composer': '' } : {})}>{children}</div>
