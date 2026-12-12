/** Native Mac control is a host capability, shared by every agent runtime. */
export interface ComputerApp { readonly name: string; readonly bundleId: string; readonly pid: number | null; readonly frontmost: boolean }
export type ComputerTier = 'view' | 'click' | 'full'
export type ComputerPermission = 'accessibility' | 'screenRecording'
export interface ComputerPermissions { readonly accessibility: boolean; readonly screenRecording: boolean }
export interface ComputerSettings { enabled: boolean; alwaysAllow: string[]; alwaysDeny: string[] }
export interface ComputerState { readonly settings: ComputerSettings; readonly permissions: ComputerPermissions; readonly available: boolean; readonly reason?: string }
export interface ComputerFrame { readonly url: string; readonly width: number; readonly height: number; readonly scale: number; readonly app: string }
export interface ComputerPoint { readonly x: number; readonly y: number }
export type ComputerModifier = 'command' | 'shift' | 'option' | 'control'
export type ComputerAction =
  | { readonly kind: 'click'; readonly ref?: string; readonly x?: number; readonly y?: number; readonly button?: 'left' | 'right'; readonly count?: number; readonly modifiers?: readonly ComputerModifier[] }
  | { readonly kind: 'type'; readonly text: string; readonly ref?: string }
  | { readonly kind: 'key'; readonly key: string; readonly modifiers?: readonly ComputerModifier[]; readonly count?: number }
  | { readonly kind: 'scroll'; readonly deltaX: number; readonly deltaY: number; readonly x?: number; readonly y?: number }
  | { readonly kind: 'drag'; readonly from: ComputerPoint; readonly to: ComputerPoint }
export interface ComputerCapability {
  apps(): Promise<readonly ComputerApp[]>
  open(app: string): Promise<ComputerFrame>
  screenshot(app?: string): Promise<ComputerFrame>
  read(app: string, query?: string): Promise<{ outline: string }>
  interact(app: string, action: ComputerAction): Promise<ComputerFrame>
}
