import { useEffect, useRef, useState } from 'react'

import { useDestinationActive } from '../panels/destination-page'

/** A machine setting that is on or off: read again whenever its page is shown, and put back when a change could not be saved. */
export const useSavedSwitch = (load: () => Promise<boolean>, save: (value: boolean) => Promise<boolean>) => {
  const destinationActive = useDestinationActive()
  const saving = useRef(false)
  const readRevision = useRef(0)
  const [value, setValue] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const read = useRef(load)
  read.current = load

  useEffect(() => {
    if (!destinationActive || saving.current) return
    const revision = ++readRevision.current
    let live = true
    setValue(null)
    void read.current().then((next) => {
      if (live && revision === readRevision.current && !saving.current) setValue(next)
    })
    return () => { live = false }
  }, [destinationActive])

  const choose = async (next: boolean): Promise<void> => {
    if (value === null || saving.current || next === value) return
    readRevision.current++
    saving.current = true
    const before = value
    setValue(next)
    setBusy(true)
    try {
      if (!await save(next)) setValue(before)
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  return { checked: value === true, disabled: value === null || busy, onCheckedChange: (next: boolean) => void choose(next) }
}
