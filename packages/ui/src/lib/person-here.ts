import { useEffect } from 'react'

import { useStore } from '../state/context'
import { personUsed } from './person-used'

/** How often a window in use says so. The desk counts somebody as there for several times this long. */
export const PERSON_HERE_EVERY_MS = 60_000
/** What a person does. Never `focus`: a card that opens takes the focus with nobody there. */
const INPUT = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const

/** Calls back each time the person does something in this window, until what it returns is called. */
export const watchPerson = (used: () => void): (() => void) => {
  let pointer: string | null = null
  const input = (event: Event) => {
    // The page moving under a resting pointer is not the person moving it.
    if (event.type === 'pointermove') {
      const { screenX, screenY } = event as PointerEvent, before = pointer
      pointer = `${screenX},${screenY}`
      if (before === null || before === pointer) return
    }
    used()
  }
  for (const name of INPUT) window.addEventListener(name, input, { passive: true, capture: true })
  return () => { for (const name of INPUT) window.removeEventListener(name, input, { capture: true }) }
}

/**
 * Tells the desk that the person is using this window, on any page and with the Lead off as well, for what it may start
 * by itself only while somebody is there. An open window nobody touches says nothing.
 */
export const usePersonHere = (): void => {
  const store = useStore()
  useEffect(() => {
    let said: number | null = null
    return watchPerson(() => {
      const now = Date.now()
      personUsed(now)
      if (document.visibilityState === 'hidden' || said !== null && now >= said && now - said < PERSON_HERE_EVERY_MS) return
      said = now
      void store.personHere()
    })
  }, [store])
}
