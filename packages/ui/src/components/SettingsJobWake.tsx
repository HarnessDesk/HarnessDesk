import { useEffect, useRef, useState } from 'react'

import { Row, Rows, Section, Switch } from '../design'
import { useDestinationActive } from '../panels/destination-page'
import { useStore } from '../state/context'

/**
 * Whether a background job's end may wake the agent that started it. When
 * such a job ends, the desk puts a notice into that conversation either
 * way; on, an idle conversation also gets one turn to carry on from it. A
 * machine setting, read again whenever the page is shown.
 */
export const JobWakeSection = () => {
  const destinationActive = useDestinationActive()
  const store = useStore()
  const saving = useRef(false)
  const readRevision = useRef(0)
  const [wake, setWake] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!destinationActive || saving.current) return
    const revision = ++readRevision.current
    let live = true
    setWake(null)
    void store.loadJobWake().then((next) => {
      if (live && revision === readRevision.current && !saving.current) setWake(next)
    })
    return () => { live = false }
  }, [destinationActive, store])

  const choose = async (next: boolean): Promise<void> => {
    if (wake === null || saving.current || next === wake) return
    readRevision.current++
    saving.current = true
    const before = wake
    setWake(next)
    setBusy(true)
    try {
      // A write that did not land puts the switch back.
      if (!await store.setJobWake(next)) setWake(before)
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  return (
    <Section title="When a background job ends">
      <Rows>
        <Row
          title="Wake the agent that started it"
          desc="Off, the notice still goes into the conversation, and no turn starts"
          tooltip="An idle conversation gets one turn to carry on from the notice, at most five between your own messages"
          control={
            <Switch
              aria-label="Wake the agent that started it"
              checked={wake === true}
              disabled={wake === null || busy}
              onCheckedChange={(next) => void choose(next)}
            />
          }
        />
      </Rows>
    </Section>
  )
}
