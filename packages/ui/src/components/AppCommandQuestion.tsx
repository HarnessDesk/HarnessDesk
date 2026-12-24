import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { visibleLine, type CommandAsk } from '@harnessdesk/protocol'

import { CodeBlock, ConfirmDialog } from '../design'
import { answerAppPage, type AppPageAsk, type AppPageAskWithdrawn } from '../lib/desktop'
import { useSnapshot, useStore } from '../state/context'

/** As much of a plugin's name as the question shows. */
const NAME_SHOWN = 80
/** How long the answer that runs it waits after the question appears, and after any press while it waits: a press meant for the page is not an answer. */
export const APP_QUESTION_SETTLES_MS = 600

/** Letters written right to left, and the single spaces between their words. */
const RIGHT_TO_LEFT = /([\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]+(?: [\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]+)*)/u
/** Text in the order it is given to the command: letters written right to left would otherwise move the numbers and signs beside them. */
const inOrder = (text: string): ReactNode =>
  text.split(RIGHT_TO_LEFT).map((piece, index) => piece && <bdi key={index}>{piece}</bdi>)

const words = (thrown: unknown): string => thrown instanceof Error ? thrown.message : String(thrown)

interface Held {
  readonly page: AppPageAsk
  readonly ask: CommandAsk
}

/**
 * A command a plugin's own page asked to run (`app.run`), asked here by the
 * desk. The page is the plugin's code and draws nothing of this: the command
 * and the whole argument are shown as they will run, and the page hears only
 * whether it ran. `here` is false while the person is not looking at the
 * page, or the desk is drawing something in its place; a question does not
 * outlive that.
 */
export const useAppCommandQuestion = (owner: string, here: boolean): {
  readonly hear: (event: AppPageAsk | AppPageAskWithdrawn) => void
  readonly question: ReactNode
} => {
  const store = useStore()
  const { commandWithdrawals } = useSnapshot()
  const [held, setHeld] = useState<Held | null>(null)
  /** The question the page is waiting on, from when it asks until the person answers it or it closes. */
  const waiting = useRef<AppPageAsk | null>(null)
  const heldNow = useRef<Held | null>(null)
  const hold = useCallback((next: Held | null) => { heldNow.current = next; setHeld(next) }, [])

  const finish = useCallback((page: AppPageAsk, outcome: boolean | { readonly error: string }) => {
    if (waiting.current !== page) return
    waiting.current = null
    answerAppPage(page.guestId, page.id, outcome)
  }, [])
  /** Ends the question with nothing run, and says so to the page and the host: as the person's no, or as nobody's answer. */
  const close = useCallback((refused: boolean) => {
    const page = waiting.current
    const asked = heldNow.current
    hold(null)
    if (asked) {
      void (refused ? store.answerScreenCommand(asked.ask.ask, false) : store.withdrawScreenCommand(asked.ask.ask))
        .catch(() => { /* it is closed there already */ })
    }
    if (page) finish(page, false)
  }, [finish, hold, store])
  const drop = useCallback(() => close(false), [close])

  const hear = useCallback((event: AppPageAsk | AppPageAskWithdrawn): void => {
    if (event.state === 'run-withdrawn') {
      if (waiting.current?.id === event.id && waiting.current.guestId === event.guestId) drop()
      return
    }
    drop()
    waiting.current = event
    void store.askScreenCommand(owner, event.name, event.argument).then(
      ask => {
        if (waiting.current === event) hold({ page: event, ask })
        else void store.withdrawScreenCommand(ask.ask).catch(() => { /* it is closed there already */ })
      },
      (error: unknown) => finish(event, { error: words(error) }),
    )
  }, [drop, finish, hold, owner, store])

  const answer = useCallback((yes: boolean) => {
    const asked = heldNow.current
    if (!asked) return
    if (!yes) return close(true)
    hold(null)
    // Answered: from here it is a command that runs, which nothing on this side takes back.
    waiting.current = null
    const { guestId, id } = asked.page
    void store.answerScreenCommand(asked.ask.ask, true).then(
      () => answerAppPage(guestId, id, true),
      (error: unknown) => answerAppPage(guestId, id, { error: words(error) }),
    )
  }, [close, hold, store])

  // Closed by the host while it was still unanswered: its time ran out, or its plugin changed.
  const closed = held !== null && commandWithdrawals.has(held.ask.ask)
  useEffect(() => {
    if (!closed || !held) return
    hold(null)
    finish(held.page, false)
  }, [closed, finish, held, hold])
  useEffect(() => { if (!here) drop() }, [drop, held, here])
  useEffect(() => drop, [drop])

  return { hear, question: held && !closed && here ? <AppCommandQuestion key={held.ask.ask} {...held} answer={answer} /> : null }
}

const AppCommandQuestion = ({ page, ask, answer }: Held & { readonly answer: (yes: boolean) => void }) => {
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    if (settled) return
    let timer = 0
    // Someone still pressing where the page's button was has not read the question: the wait starts over.
    const wait = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setSettled(true), APP_QUESTION_SETTLES_MS)
    }
    wait()
    window.addEventListener('pointerdown', wait, true)
    window.addEventListener('keydown', wait, true)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pointerdown', wait, true)
      window.removeEventListener('keydown', wait, true)
    }
  }, [settled])
  // Its plugin wrote its own name: whole, it could be long enough to push the rest away.
  const letters = [...visibleLine(ask.name)]
  const name = letters.length > NAME_SHOWN ? `${letters.slice(0, NAME_SHOWN).join('')}…` : letters.join('')
  const undo = ask.unnamed ? <><bdi>{name}</bdi> does not say whether it can be undone.</> : ask.undoable ? 'It can be undone.' : 'It cannot be undone.'
  return (
    <ConfirmDialog
      title={`${visibleLine(ask.sentence)}?`}
      confirmLabel={`Run /${page.name}`}
      cancelLabel="Don't"
      pending={!settled}
      onConfirm={() => answer(true)}
      onCancel={() => answer(false)}
    >
      <p>Asked by <bdi>{name}</bdi>, from its own screen. {undo}</p>
      {page.argument !== '' && <CodeBlock unfolded>{inOrder(`/${page.name} ${visibleLine(page.argument)}`)}</CodeBlock>}
    </ConfirmDialog>
  )
}
