import { useState } from 'react'

import { SEND_LATER_MAX_MS } from '@harnessdesk/protocol'

import { Button, Dialog, Field, Input, Menu, MenuItem, MenuNote, Popover } from '../design'
import { clockFormat } from '../lib/limits'
import { pickedSendAt, sendLaterTimes } from '../lib/queue'
import { ClockIcon } from './Icons'

/**
 * Send later: the composer's message, timed. The host holds it until then and
 * sends it when the conversation can take it; until it goes it waits in the
 * queue strip like any queued message, editable and cancellable.
 *
 * The host keeps it over a quit, but nobody is there to send it while the app
 * is closed, so the one line here says it: the message goes only if
 * HarnessDesk is running then. Past its time it waits for the person.
 */
export const SendLater = ({ onSchedule, disabled = false }: { onSchedule(sendAt: number): void; disabled?: boolean }) => {
  const [picking, setPicking] = useState(false)
  const now = Date.now()
  const times = sendLaterTimes(now)
  return (
    <>
      <Popover
        aria-label="Send later"
        title="Send later"
        label={<ClockIcon />}
        disabled={disabled}
        drop="up"
        align="right"
        triggerVariant={{ variant: 'ghost', size: 'icon-sm' }}
      >
        {(close) => (
          <Menu close={close}>
            <MenuItem label="In 1 hour" value={clockFormat('time', new Date(times.inAnHour))} onSelect={() => onSchedule(sendLaterTimes(Date.now()).inAnHour)} />
            <MenuItem label="Tomorrow at 9:00" onSelect={() => onSchedule(sendLaterTimes(Date.now()).tomorrowAtNine)} />
            <MenuItem label="At a time…" onSelect={() => setPicking(true)} />
            <MenuNote>Sent only while HarnessDesk is running.</MenuNote>
          </Menu>
        )}
      </Popover>
      {picking && (
        <PickTime
          onCancel={() => setPicking(false)}
          onPick={(sendAt) => { setPicking(false); onSchedule(sendAt) }}
        />
      )}
    </>
  )
}

/** `datetime-local` wants the local wall-clock time, to the minute. */
const localValue = (at: number): string => {
  const date = new Date(at)
  const two = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`
}

const PickTime = ({ onCancel, onPick }: { onCancel(): void; onPick(sendAt: number): void }) => {
  const now = Date.now()
  const [value, setValue] = useState(() => localValue(sendLaterTimes(now).inAnHour))
  const [problem, setProblem] = useState<string | null>(null)
  const schedule = (): void => {
    const picked = pickedSendAt(value, Date.now())
    if ('problem' in picked) setProblem(picked.problem)
    else onPick(picked.sendAt)
  }
  return (
    <Dialog
      title="Send later"
      onClose={onCancel}
      footer={
        <>
          <Button variant="default" onClick={schedule}>Schedule</Button>
          <Button variant="secondary" onClick={onCancel}>Cancel</Button>
        </>
      }
    >
      <Field label="Send at" error={problem ?? undefined}>
        {(control) => (
          <Input
            {...control}
            type="datetime-local"
            value={value}
            min={localValue(now)}
            max={localValue(now + SEND_LATER_MAX_MS)}
            onChange={(event) => { setValue(event.target.value); setProblem(null) }}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); schedule() } }}
          />
        )}
      </Field>
    </Dialog>
  )
}
