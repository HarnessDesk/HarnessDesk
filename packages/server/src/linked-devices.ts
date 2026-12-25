import { join } from 'node:path'

import { DEVICE_KINDS, DeviceRegistry } from '@harnessdesk/phone-link'
import type { HarnessDeskAccountStatus, PhoneDeviceKind } from '@harnessdesk/protocol'

/**
 * What the account links to this computer, said with what each device is.
 *
 * The account's list names every device it links here, whatever its kind, and says of none which it is. This
 * computer's own device list does: a device's kind was fixed by the button that made its code. So the kind is joined
 * here, by the device's id, before the list reaches the window. A device this computer has no record of gets no kind,
 * and the page calls it a device: never a phone.
 */
export type DeviceKinds = ReadonlyMap<string, PhoneDeviceKind>

/** The kind of each paired device, by id. A device stored with no kind is a phone, as every one paired before kinds is. */
export const deviceKindsOf = (devices: readonly { readonly id: string; readonly kind?: string }[]): DeviceKinds =>
  new Map(devices.flatMap((device): [string, PhoneDeviceKind][] => {
    const kind = DEVICE_KINDS.find(one => one === (device.kind ?? 'phone'))
    return kind ? [[device.id, kind]] : []
  }))

/**
 * The kinds in the saved device list, for while the phone link is not running and holds none in memory. It only reads.
 * A list that is missing or cannot be read names nothing, so every linked device is then a device and none a phone.
 */
export const savedDeviceKinds = async (stateDir: string): Promise<DeviceKinds> => {
  try { return deviceKindsOf((await DeviceRegistry.open(join(stateDir, 'phone-link', 'phone-devices.json'))).list()) }
  catch { return new Map() }
}

/** The account's status with each linked device's kind, where this computer knows it. Nothing else of it is touched. */
export const withDeviceKinds = (status: HarnessDeskAccountStatus, kinds: DeviceKinds): HarnessDeskAccountStatus =>
  status.phones.length === 0 ? status : {
    ...status,
    phones: status.phones.map(({ deviceId, name, lastSeenAt }) => { const kind = kinds.get(deviceId); return { deviceId, name, lastSeenAt, ...(kind ? { kind } : {}) } }),
  }
