import type { HarnessDeskPhone } from '@harnessdesk/protocol'

/**
 * What the account links to this computer, in words. The list holds phones, browsers and assistants alike. Each entry says what
 * this computer holds it as; one it has no record of says nothing, and is called a device, never a phone.
 */
export type LinkedKind = 'phone' | 'browser' | 'assistant' | 'device'

export const linkedKind = (device: Pick<HarnessDeskPhone, 'kind'>): LinkedKind => device.kind ?? 'device'

/** Whether everything in the list is a phone (or it is empty): the list then reads as it always has. */
export const onlyPhones = (devices: readonly Pick<HarnessDeskPhone, 'kind'>[]): boolean => devices.every(device => device.kind === 'phone')

/** The list's name: "Linked phones" while it holds nothing else, "Linked devices" once it does. */
export const linkedTitle = (devices: readonly Pick<HarnessDeskPhone, 'kind'>[]): string => onlyPhones(devices) ? 'Linked phones' : 'Linked devices'

/** The one word for a row's kind, shown beside its name in a list that mixes kinds. */
export const LINKED_WORD: Readonly<Record<LinkedKind, string>> = { phone: 'Phone', browser: 'Browser', assistant: 'Assistant', device: 'Device' }
