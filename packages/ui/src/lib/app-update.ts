import { useEffect, useState } from 'react'

import { desktop, type AppUpdateFact } from './desktop'

/** What the desktop shell says about its own updates: null in a browser, and in a build that takes none. */
export const useAppUpdate = (): AppUpdateFact | null => {
  const [update, setUpdate] = useState<AppUpdateFact | null>(null)
  useEffect(() => {
    const bridge = desktop()
    let live = true, pushed = false
    const off = bridge?.onAppUpdate?.(fact => { pushed = true; if (live) setUpdate(fact) })
    void bridge?.readAppUpdate?.().then(fact => { if (live && !pushed) setUpdate(fact) }).catch(() => {})
    return () => { live = false; off?.() }
  }, [])
  return update
}
