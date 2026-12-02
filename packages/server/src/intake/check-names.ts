import { FAILED_CHECK_NAME_CHARS, normalizeCheckName } from '@harnessdesk/protocol'

/** Clip after normalization so a label cannot end in half of a surrogate pair. */
export const checkDisplayName = (value: string): string => {
  const chars = Array.from(normalizeCheckName(value))
  return chars.length > FAILED_CHECK_NAME_CHARS ? chars.slice(0, FAILED_CHECK_NAME_CHARS - 1).join('') + '…' : chars.join('')
}
