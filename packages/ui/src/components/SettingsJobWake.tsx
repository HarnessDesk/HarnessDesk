import { Row, Rows, Section, Switch } from '../design'
import { useStore } from '../state/context'
import { useSavedSwitch } from './use-saved-switch'

/**
 * Whether a background job's end may wake the agent that started it. When
 * such a job ends, the desk puts a notice into that conversation either
 * way; on, an idle conversation also gets one turn to carry on from it.
 */
export const JobWakeSection = () => {
  const store = useStore()
  const wake = useSavedSwitch(() => store.loadJobWake(), (value) => store.setJobWake(value))
  return (
    <Section title="When a background job ends">
      <Rows>
        <Row
          title="Wake the agent that started it"
          desc="Off, the notice still goes into the conversation, and no turn starts"
          tooltip="An idle conversation gets one turn to carry on from the notice, at most five between your own messages"
          control={<Switch aria-label="Wake the agent that started it" {...wake} />}
        />
      </Rows>
    </Section>
  )
}
