import type { ComputerEngine } from '@harnessdesk/cordis-host'
import type { ComputerPermission, ComputerSettings, ComputerState } from '@harnessdesk/protocol'
import { ComputerSettingsStore } from './computer-settings.js'

const permissionPanes: Record<ComputerPermission, string> = {
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  screenRecording: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
}

/** Settings have no path to input. System Settings links are fixed host choices. */
export class ComputerControl {
  constructor(readonly engine: ComputerEngine, readonly settings: ComputerSettingsStore, private readonly openExternal?: (url: string) => Promise<void>) {}
  state(): Promise<ComputerState> { return this.engine.state() }
  async configure(settings: ComputerSettings): Promise<ComputerState> {
    // Editing any rule withdraws outstanding control before the write can yield.
    this.engine.stop()
    try { await this.settings.write(settings) }
    finally {
      // A different conversation may have acquired the lease while disk IO
      // still exposed the old choices. Revoke it before acknowledging any save.
      this.engine.stop()
    }
    return this.state()
  }
  async requestPermissions(): Promise<ComputerState> { await this.engine.requestPermissions(); return this.state() }
  async openPermissionSettings(permission: ComputerPermission): Promise<void> {
    if (!Object.hasOwn(permissionPanes, permission)) throw new Error('Unknown computer use permission.')
    if (!this.openExternal) throw new Error('Open System Settings on this Mac to change computer use permissions.')
    await this.openExternal(permissionPanes[permission])
  }
}
