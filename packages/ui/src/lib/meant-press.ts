import { useState, type KeyboardEvent, type MouseEvent } from 'react'

/** How long a question that has just come up takes no press. */
const SETTLE_MS = 600

/**
 * Whether a press was meant for the question on screen: one meant for what
 * stood here a moment ago is not an answer. The wait starts again whenever
 * `question` changes. Where the question comes up on the very button that was
 * pressed (`sameButton`), a key has that place too, so it waits as the pointer
 * does, and a key held down since before (`onKeyDown`) presses nothing.
 */
export const useMeantPress = (question: unknown, { sameButton = false }: { readonly sameButton?: boolean } = {}) => {
  const [shown, setShown] = useState(() => ({ question, at: performance.now() }))
  if (!Object.is(shown.question, question)) setShown({ question, at: performance.now() })
  return {
    // A press from the keyboard has a `detail` of 0.
    meant: (event: MouseEvent): boolean => (event.detail === 0 && !sameButton) || performance.now() - shown.at >= SETTLE_MS,
    onKeyDown: (event: KeyboardEvent): void => { if (event.repeat && event.key === 'Enter') event.preventDefault() },
  }
}
