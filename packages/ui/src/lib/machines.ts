/** `ready` is a host that answered a check and has no window open yet. */
export type MachineState = 'connected' | 'ready' | 'not-connected' | 'not-running' | 'not-installed' | 'different-version' | 'connecting' | 'reconnecting'

export interface MachineStatus {
  readonly state: MachineState
  readonly detail?: string
  readonly command?: string
}

export interface MachineRow extends MachineStatus {
  readonly id: string
  readonly name: string
  readonly destination: string
}

export interface MachinesBridge {
  list(): Promise<readonly MachineRow[]>
  check(destination: string): Promise<MachineStatus>
  add(name: string, destination: string): Promise<readonly MachineRow[]>
  open(id: string): Promise<readonly MachineRow[]>
  start(id: string): Promise<readonly MachineRow[]>
  remove(id: string): Promise<readonly MachineRow[]>
  onChange(handler: (rows: readonly MachineRow[]) => void): () => void
}
