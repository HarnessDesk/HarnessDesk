import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'

import { MiddleTruncate } from '../design'
import { findRanges } from './transcript-find'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/**
 * A middle-truncated path is drawn as an `aria-hidden` head and tail beside a
 * whole `.sr-only` copy. Find counts the match once and paints it on the parts
 * a person can see, never on the clipped copy (#2551).
 */
it('paints a match in a middle-truncated path on the visible head and tail', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    act(() => root.render(<p><MiddleTruncate>{'/synthetic/project/src/needle.ts'}</MiddleTruncate></p>))
    const inTail = findRanges(host, 'needle')
    expect(inTail).toHaveLength(1)
    expect(inTail[0]!.toString()).toBe('needle')
    expect(inTail[0]!.startContainer.parentElement?.getAttribute('data-part')).toBe('tail')
    const inHead = findRanges(host, 'project')
    expect(inHead).toHaveLength(1)
    expect(inHead[0]!.startContainer.parentElement?.getAttribute('data-part')).toBe('head')
    // A match across the split starts in the head and ends in the tail.
    const across = findRanges(host, 'src/needle')
    expect(across).toHaveLength(1)
    expect(across[0]!.startContainer.parentElement?.getAttribute('data-part')).toBe('head')
    expect(across[0]!.endContainer.parentElement?.getAttribute('data-part')).toBe('tail')
    expect(across[0]!.toString()).toBe('src/needle')
    for (const range of [...inTail, ...inHead, ...across]) {
      expect(range.startContainer.parentElement?.classList.contains('sr-only')).toBe(false)
    }
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})
