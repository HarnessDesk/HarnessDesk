import { useEffect, useId, useRef, useState, type RefObject } from 'react'

import { quoteReply } from './quote'
import { SelectionAction } from '../design'
import { handOverToComposer } from '../lib/compose'
import { useStore } from '../state/context'

/** The parts of a turn that are messages: what was asked and what was answered. */
const MESSAGE = '[data-part="prompt"], [data-part="answer"]'

/** The one message block a node sits in, when it is in one of this transcript's. */
const messageOf = (transcript: Element, node: Node | null): Element | null => {
  const element = node instanceof Element ? node : node?.parentElement
  const part = element?.closest(MESSAGE) ?? null
  return part && transcript.contains(part) ? part : null
}

/**
 * Select words in a message of this conversation and quote them into its
 * message box: the same floating action, and the same ⌘L, as quoting a file's
 * lines. The quote goes to the conversation the selection belongs to.
 */
export const QuoteReply = ({ transcript, paneId, sessionKey }: {
  readonly transcript: RefObject<HTMLElement | null>
  readonly paneId: string
  readonly sessionKey: string
}) => {
  const store = useStore()
  const id = useId()
  const [picked, setPicked] = useState<{ readonly text: string; readonly rect: DOMRect } | null>(null)
  const current = useRef(picked)
  current.current = picked

  const quote = (): boolean => {
    const one = current.current
    const text = one && quoteReply(one.text)
    if (!text) return false
    setPicked(null)
    // The composer takes a hand-over only while its pane has the focus.
    store.focusPane(paneId.split(':')[0]!)
    void handOverToComposer({ paneId, sessionKey, text, block: true }).then(received => {
      if (!received) store.notice('warning', 'The quote could not reach the conversation draft. Select the text and try again.')
    })
    return true
  }
  const quoteNow = useRef(quote); quoteNow.current = quote

  useEffect(() => {
    const read = (): void => {
      const host = transcript.current
      const selection = document.getSelection()
      const start = selection?.anchorNode ?? null, end = selection?.focusNode ?? null
      // Both ends in the same block: a pick across blocks would carry the work between them.
      const block = host ? messageOf(host, start) : null
      if (!host || !selection || selection.isCollapsed || selection.rangeCount === 0 || !block || block !== messageOf(host, end)) {
        setPicked(one => one ? null : one)
        return
      }
      const text = selection.toString()
      if (!quoteReply(text)) { setPicked(null); return }
      setPicked({ text, rect: selection.getRangeAt(0).getBoundingClientRect() })
    }
    const host = transcript.current
    const request = (event: Event): void => {
      const detail = (event as CustomEvent<{ handled: boolean }>).detail
      const host = transcript.current
      if (detail.handled || !host || host.closest('[inert], [data-hidden]') || !current.current) return
      // Focus in an editor or field elsewhere means the shortcut is that surface's to answer.
      const focus = document.activeElement
      if (focus && focus !== document.body && !host.contains(focus) && !document.getElementById(id)?.contains(focus)) return
      detail.handled = quoteNow.current()
    }
    document.addEventListener('selectionchange', read)
    // The action floats at the words; once the transcript moves it would float away from them.
    const moved = (): void => setPicked(null)
    transcript.current?.addEventListener('scroll', moved)
    window.addEventListener('harnessdesk:ask-in-chat', request)
    return () => {
      document.removeEventListener('selectionchange', read)
      host?.removeEventListener('scroll', moved)
      window.removeEventListener('harnessdesk:ask-in-chat', request)
    }
  }, [transcript, id])

  return picked ? <SelectionAction id={id} rect={picked.rect} onAsk={quote} onDismiss={() => setPicked(null)} /> : null
}
