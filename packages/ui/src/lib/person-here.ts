import { useEffect } from 'react'

import { useStore } from '../state/context'

/** How often a window in use says so. The desk counts somebody as there for several times this long. */
export const PERSON_HERE_EVERY_MS = 60_000
const INPUT = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'focus'] as const

/**
 * Tells the desk that the person is using this window, on any page and with the Lead off as well, for what it may start
 * by itself only while somebody is there. An open window nobody touches says nothing.
 */
export const usePersonHere = (): void => {
  const store = useStore()
  useEffect(() => {
    let said: number | null = null
    const used = () => {
      const now = Date.now()
      if (document.visibilityState === 'hidden' || said !== null && now >= said && now - said < PERSON_HERE_EVERY_MS) return
      said = now
      void store.personHere()
    }
    for (const name of INPUT) window.addEventListener(name, used, { passive: true, capture: true })
    return () => { for (const name of INPUT) window.removeEventListener(name, used, { capture: true }) }
  }, [store])
}
