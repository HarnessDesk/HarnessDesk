import type { HostContext, MethodsUnder } from './context.js'

const simulator = (ctx: HostContext) => {
  if (!ctx.simulator) throw new Error('iOS Simulator is unavailable on this host.')
  return ctx.simulator
}

const iosDevices = async (ctx: HostContext) =>
  (await simulator(ctx).devices()).filter(device => /^iOS(?:-|$)/i.test(device.runtime))

const deviceById = async (ctx: HostContext, udid: string) => {
  const device = (await iosDevices(ctx)).find(device => device.udid.toLowerCase() === udid.toLowerCase())
  if (!device) throw new Error('This iOS simulator is no longer available. Refresh the device list.')
  return device
}

/** Settings acts through the same host engine; agents still use the gated plugin capability. */
export const simulatorMethods = {
  'simulator/state': async ctx => {
    const engine = simulator(ctx)
    const setup = await engine.diagnose()
    const defaultDevice = engine.defaultDevice()
    if (!setup.available) return { setup, defaultDevice, devices: [] }
    try {
      const devices = (await iosDevices(ctx)).map(device => ({ ...device, ...ctx.sessionIndex.simulatorStatus(device.udid) }))
      return { setup, defaultDevice, devices }
    } catch (error) {
      return { setup, defaultDevice, devices: [], inventoryError: error instanceof Error ? error.message : String(error) }
    }
  },
  'simulator/setDefault': async (ctx, { udid }) => {
    const value = udid === null ? null : (await deviceById(ctx, udid)).udid
    await ctx.state.setPreferences({ iosDefaultDevice: value })
    return value
  },
  'simulator/boot': async (ctx, { udid }) => {
    const device = await deviceById(ctx, udid)
    if (device.state === 'Booted' || device.state === 'Booting') return
    await simulator(ctx).boot(device.udid)
  },
  'simulator/remove': async (ctx, { udid }) => {
    const device = await deviceById(ctx, udid)
    const engine = simulator(ctx)
    await ctx.sessionIndex.removeSimulator(device.udid, () => engine.remove(device))
    if (engine.defaultDevice() === device.udid) await ctx.state.setPreferences({ iosDefaultDevice: null })
  },
  // The person's own actions from the desk window. They reach the host engine directly, like Settings above, so the
  // permission an agent's tools need (the plugin gate) is not asked of the person; the loopback token is the person.
  'simulator/frame': async (ctx, { udid }) => simulator(ctx).showFrame((await deviceById(ctx, udid)).udid),
  'simulator/tap': async (ctx, { udid, x, y, frameId }) => simulator(ctx).tapFrame((await deviceById(ctx, udid)).udid, x, y, frameId),
} satisfies MethodsUnder<'simulator/'>
