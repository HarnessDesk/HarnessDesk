import type * as React from 'react'

/**
 * ⌘A selects a field's text, said by the field rather than left to the app menu's Select All: a key sent past
 * the menu never reaches that item, and the next word typed then landed inside the old text (UX round 12-15).
 * The caller's own handler goes first, and one that took the key keeps it. ⌃A stays the platform's: start of
 * line on one, select all on the others.
 */
export const selectAllOnKey = <E extends HTMLInputElement | HTMLTextAreaElement>(onKeyDown?: React.KeyboardEventHandler<E>) =>
  (event: React.KeyboardEvent<E>): void => {
    onKeyDown?.(event)
    if (event.defaultPrevented || !event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'a') return
    event.preventDefault()
    event.currentTarget.select()
  }
