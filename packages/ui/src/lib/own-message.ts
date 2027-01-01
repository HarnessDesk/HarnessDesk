import type { SessionKey } from '@harnessdesk/protocol'

/**
 * The person sent these conversations a message that starts a turn now, from
 * whichever box or button.
 *
 * It is the one thing that takes a transcript to its end while its reader is
 * somewhere else in it. A turn that anything else started (a queued message, a
 * schedule, an agent, the phone) leaves them where they read.
 */
const OWN_MESSAGE_EVENT = 'harnessdesk:own-message'

export const sayOwnMessage = (keys: readonly SessionKey[]): void => {
  if (keys.length > 0 && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(OWN_MESSAGE_EVENT, { detail: keys }))
}

export const onOwnMessage = (listener: (keys: readonly SessionKey[]) => void): (() => void) => {
  const heard = (event: Event) => listener((event as CustomEvent<readonly SessionKey[]>).detail)
  window.addEventListener(OWN_MESSAGE_EVENT, heard)
  return () => window.removeEventListener(OWN_MESSAGE_EVENT, heard)
}
