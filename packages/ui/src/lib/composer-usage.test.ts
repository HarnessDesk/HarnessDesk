import { expect, it } from 'vitest'
import { sessionKey, type Session } from '@harnessdesk/protocol'
import { emptySnapshot } from '../state/snapshot'
import { composerPaceVisible } from './composer-usage'

const key = sessionKey('demo', 'work')
const snapshot = (turns: number) => ({
  ...emptySnapshot(),
  sessions: new Map([[key, { turns: Array.from({ length: turns }, () => ({})) } as unknown as Session]]),
})
it.each([0, 14, 15, 60])('keeps a fresh desk quiet at %s percent left', left => {
  expect(composerPaceVisible(snapshot(0), left)).toBe(false)
})
it.each([[14, true], [14.99, true], [15, false], [60, false]])('after work, %s percent left draws: %s', (left, visible) => {
  expect(composerPaceVisible(snapshot(1), left as number)).toBe(visible)
})
it('does not count a history preview or an empty conversation as work in the desk', () => {
  const state = snapshot(1)
  state.previewSessions = new Set([key])
  expect(composerPaceVisible(state, 14)).toBe(false)
})
