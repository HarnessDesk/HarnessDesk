import { IOS_COMMAND_TIMEOUTS } from './ios-timeouts.js'
import { SIMULATOR_UDID, type SimDevice } from '@harnessdesk/protocol'
import type { runDevice } from './device-exec.js'
import { currentIosInputSignal } from './ios-invocation.js'

type Identity = Pick<SimDevice, 'udid' | 'name'>
export interface SimulatorClaims {
  created(udid: string): boolean
  recordCreated(udid: string): void
  held(): string[]
  taken(udid: string): boolean
  hold(device: Identity): void
  release?(udid: string): void
  request(device: Identity, signal?: AbortSignal): Promise<void>
}
export type DeviceSize = 'small' | 'large' | 'tablet' | 'foldable'
interface DeviceType { identifier: string; name: string; minRuntimeVersion?: number; maxRuntimeVersion?: number }
interface Runtime { identifier: string; isAvailable?: boolean; version?: string; supportedDeviceTypes?: DeviceType[] }
interface Device extends SimDevice { deviceTypeIdentifier?: string; isAvailable?: boolean }
interface Inventory { devices: Record<string, Device[]>; runtimes?: Runtime[]; devicetypes?: DeviceType[] }

const ios = (name: string) => /(?:^|\.)iOS(?:-|$)/i.test(name)
const fold = /duo|fold/i
const matches = (name: string, size?: DeviceSize) => {
  if (size === 'tablet') return /^iPad/i.test(name)
  if (size === 'foldable') return /^iPhone/i.test(name) && fold.test(name)
  if (!/^iPhone/i.test(name) || fold.test(name)) return false
  const large = /max|plus|air/i.test(name)
  return size === 'large' ? large : size === 'small' ? !large : true
}
const rank = (name: string, size?: DeviceSize) => size === 'small' && /mini|\bSE\b/i.test(name) ? 1 : 0

/** Selection and creation are serialized. Never clone another conversation's app data. */
export class SimulatorReservations {
  private tail: Promise<unknown> = Promise.resolve()

  select(run: typeof runDevice, claims: SimulatorClaims, preferred: string | null, explicit?: string, size?: DeviceSize, bootOnly = false) {
    const choose = async (): Promise<SimDevice> => {
      const { stdout } = await run('xcrun', ['simctl', 'list', '-j'], { what: 'Finding available simulator types' })
      const inventory = JSON.parse(stdout) as Inventory
      const devices = Object.entries(inventory.devices).flatMap(([runtime, rows]) => !ios(runtime) ? [] :
        rows.filter(d => d.isAvailable !== false).map(d => ({ ...d, udid: d.udid.toUpperCase(), runtime })))
      const held = claims.held()
      for (const id of held) if (!devices.some(d => d.udid === id)) claims.release?.(id)
      const configured = devices.find(d => d.udid === preferred)
      const runtimes = (inventory.runtimes ?? []).filter(r => r.isAvailable !== false && ios(r.identifier))
        .sort((a, b) => (b.version ?? b.identifier).localeCompare(a.version ?? a.identifier, 'en', { numeric: true }))
      const types = runtimes.flatMap(runtime => {
        const [major = 0, minor = 0, patch = 0] = runtime.version?.split('.').map(Number) ?? []
        const version = major * 65536 + minor * 256 + patch
        const supported = runtime.supportedDeviceTypes ?? inventory.devicetypes?.filter(type =>
          version && version >= (type.minRuntimeVersion ?? 0) && version <= (type.maxRuntimeVersion ?? Infinity)) ?? []
        return supported.map(t => ({ ...t, runtime: runtime.identifier }))
      })
      for (const d of devices) {
        if (d.deviceTypeIdentifier && !types.some(t => t.identifier === d.deviceTypeIdentifier && t.runtime === d.runtime)) {
          const type = inventory.devicetypes?.find(t => t.identifier === d.deviceTypeIdentifier)
          const model = d.deviceTypeIdentifier.split('.').at(-1)!
          const name = type?.name ?? (/^iPhone|^iPad/i.test(model) ? model.replaceAll('-', ' ') : d.name)
          types.push({ name, identifier: d.deviceTypeIdentifier, runtime: d.runtime })
        }
      }
      const typeName = (d: Device) => types.find(t => t.identifier === d.deviceTypeIdentifier)?.name ?? d.name
      const available = devices.filter(d => claims.created(d.udid) && !claims.taken(d.udid) && (!size || matches(typeName(d), size)))
      const existing = held.map(id => available.find(d => d.udid === id)).find(d => d !== undefined)
      let device = explicit ? devices.find(d => d.udid === explicit.toUpperCase()) : existing ?? available[0]
      if (explicit && !device) throw new Error('Choose an available iOS simulator from ios_devices.')
      if (!device) {
        const type = (!size && configured && types.find(t => t.identifier === configured.deviceTypeIdentifier && t.runtime === configured.runtime)) ||
          types.filter(t => matches(t.name, size)).sort((a,b) => rank(b.name, size) - rank(a.name, size))[0]
        if (!type) throw new Error('No compatible device type in the installed iOS runtimes.')
        const prefix = /^iPad/i.test(type.name) ? 'HarnessDesk iPad' : 'HarnessDesk iPhone'
        const names = new Set(devices.map(d => d.name))
        let number = 1
        while (names.has(prefix + ' ' + number)) number++
        const name = prefix + ' ' + number
        const created = await run('xcrun', ['simctl', 'create', name, type.identifier, type.runtime], { what: 'Creating a simulator', timeoutMs: IOS_COMMAND_TIMEOUTS.create })
        const udid = created.stdout.trim().toUpperCase()
        if (!SIMULATOR_UDID.test(udid)) throw new Error('Simulator creation returned no device identifier.')
        if (devices.some(d => d.udid === udid)) throw new Error('Simulator creation returned an existing device identifier.')
        claims.recordCreated(udid)
        device = { udid, name, runtime: type.runtime, state: 'Shutdown' }
      }
      currentIosInputSignal()?.throwIfAborted()
      if (explicit && !bootOnly && device.state !== 'Booted') throw new Error('This simulator is not booted. Use ios_boot first.')
      if (claims.taken(device.udid)) {
        if (!explicit || size) throw new Error('This simulator is held by another conversation.')
        await claims.request(device, currentIosInputSignal())
      } else if (!held.includes(device.udid)) claims.hold(device)
      if (!bootOnly && device.state !== 'Booted') {
        if (device.state !== 'Booting') await run('xcrun', ['simctl', 'boot', device.udid], { what: 'Booting the reserved simulator', timeoutMs: IOS_COMMAND_TIMEOUTS.boot })
        await run('xcrun', ['simctl', 'bootstatus', device.udid], { what: 'Waiting for the reserved simulator', timeoutMs: IOS_COMMAND_TIMEOUTS.bootStatus })
      }
      return { name: device.name, udid: device.udid, state: bootOnly ? device.state : 'Booted', runtime: device.runtime.split('.').at(-1)! }
    }
    // A named device is arbitrated by the unique claim itself. Never put a
    // question to the person in front of unrelated automatic allocations.
    if (explicit) return choose()
    const result = this.tail.then(choose, choose)
    this.tail = result.catch(() => {})
    return result
  }
}
