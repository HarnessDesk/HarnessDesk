import { describe, expect, it } from 'vitest'
import { RECENT_CAP, beginWalk, liveRecent, recordRecent, stepWalk } from './recent-conversations'

const all = () => true

describe('the recent conversations', () => {
  it('puts the newest first and mentions each conversation once', () => {
    let recent: readonly string[] = []
    for (const key of ['a', 'b', 'c', 'a']) recent = recordRecent(recent, key)
    expect(recent).toEqual(['a', 'c', 'b'])
  })

  it('keeps no more than the cap, dropping the oldest', () => {
    let recent: readonly string[] = []
    for (let n = 0; n < RECENT_CAP + 5; n += 1) recent = recordRecent(recent, `k${n}`)
    expect(recent).toHaveLength(RECENT_CAP)
    expect(recent[0]).toBe(`k${RECENT_CAP + 4}`)
    expect(recent).not.toContain('k0')
  })

  it('skips conversations that are gone when it is read', () => {
    expect(liveRecent(['a', 'b', 'c'], key => key !== 'b')).toEqual(['a', 'c'])
  })
})

describe('walking back with Control held', () => {
  const recent = ['c', 'b', 'a']

  it('has nowhere to go with fewer than two conversations', () => {
    expect(beginWalk([], null, all)).toBeNull()
    expect(beginWalk(['a'], 'a', all)).toBeNull()
    expect(beginWalk(['a', 'b'], 'a', key => key === 'a')).toBeNull()
  })

  it('goes to the previous conversation on the first Tab', () => {
    const walk = beginWalk(recent, 'c', all)!
    expect(stepWalk(walk, 1).key).toBe('b')
  })

  it('goes further back on each Tab while the walk stays open, and forward with Shift', () => {
    let walk = beginWalk(recent, 'c', all)!
    const first = stepWalk(walk, 1); walk = first.walk
    const second = stepWalk(walk, 1); walk = second.walk
    expect([first.key, second.key]).toEqual(['b', 'a'])
    expect(stepWalk(walk, 1).key).toBe('c')
    expect(stepWalk(walk, -1).key).toBe('b')
  })

  it('walks forward from the start to the oldest, wrapping', () => {
    const walk = beginWalk(recent, 'c', all)!
    expect(stepWalk(walk, -1).key).toBe('a')
  })

  it('toggles between the last two on a quick press', () => {
    const first = stepWalk(beginWalk(recent, 'c', all)!, 1).key
    expect(first).toBe('b')
    // Released: b is now most recent, so the next press returns to c.
    const next = recordRecent(recent, first)
    expect(stepWalk(beginWalk(next, 'b', all)!, 1).key).toBe('c')
  })

  it('starts from the open conversation even when the history has not caught up with it', () => {
    const walk = beginWalk(['b', 'a'], 'z', all)!
    expect(walk.stops).toEqual(['z', 'b', 'a'])
    expect(stepWalk(walk, 1).key).toBe('b')
  })

  it('leaves out conversations that no longer exist', () => {
    const walk = beginWalk(recent, 'c', key => key !== 'b')!
    expect(stepWalk(walk, 1).key).toBe('a')
  })

  it('lands on the most recent conversation first when none is open', () => {
    const walk = beginWalk(recent, null, all)!
    expect(stepWalk(walk, 1).key).toBe('c')
    expect(stepWalk(walk, -1).key).toBe('a')
    expect(beginWalk([], null, all)).toBeNull()
  })
})
