import type * as React from 'react'

/**
 * A rename field opens with its current name selected, so typing replaces it
 * rather than appending to it. The field already holds the name when it
 * mounts; selecting on focus covers `autoFocus` and a click back in alike.
 */
export const selectOnFocus = (event: React.FocusEvent<HTMLInputElement>): void => event.currentTarget.select()
