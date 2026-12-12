import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { sessionKey } from '@harnessdesk/protocol'

import { requestChangesReveal, takeChangesReveal, useChangesReveal, type ChangesReveal } from './changes-reveal'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ONE = sessionKey('fixture', 'one')
const TWO = sessionKey('fixture', 'two')

it('hands a Review to a Changes view mounted after the press, once, and only for its conversation', async () => {
  const seen: (ChangesReveal | null)[] = []
  const Probe = ({ of }: { of: typeof ONE }) => { seen.push(useChangesReveal(of)); return null }
  requestChangesReveal(ONE, ['README.md'])
  const host = document.createElement('div'); const root = createRoot(host)
  await act(async () => root.render(<><Probe of={ONE} /><Probe of={TWO} /></>))
  expect(seen.at(-2)?.paths).toEqual(['README.md'])
  expect(seen.at(-1)).toBeNull()
  const press = seen.at(-2)!
  await act(async () => takeChangesReveal(press))
  expect(seen.at(-2)).toBeNull()
  // A later view never lands on a press already acted on.
  await act(async () => root.render(<><Probe of={ONE} /></>))
  expect(seen.at(-1)).toBeNull()
  // Pressing Review again on the same card lands again.
  await act(async () => requestChangesReveal(ONE, ['README.md']))
  expect(seen.at(-1)?.sequence).toBeGreaterThan(press.sequence)
  await act(async () => root.unmount())
})
