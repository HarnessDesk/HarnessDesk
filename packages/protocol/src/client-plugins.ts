import type { JsonSchema, PluginSource, PluginState } from './capability.js'

/**
 * What a program at the client door is told about the desk's plugins. Curated
 * views: what is stored in a plugin's settings stays in the window, and so
 * does every secret.
 */
export interface ClientPlugin {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly version?: string
  /** `builtin` ships with HarnessDesk; the others the person installed. */
  readonly source: PluginSource['kind']
  readonly enabled: boolean
  readonly state: PluginState['type']
  /** Why it is not running, when it says. */
  readonly problem?: string
  /** How many of its tools an assistant can use itself. */
  readonly tools: number
}

export interface ClientPluginTool {
  readonly name: string
  readonly title?: string
  readonly description: string
  readonly inputSchema: JsonSchema
  /** Why an assistant cannot use it itself. Absent when it can. */
  readonly refused?: string
}

/** One plugin with every tool it offers. */
export interface ClientPluginDetail extends Omit<ClientPlugin, 'tools'> {
  readonly tools: readonly ClientPluginTool[]
}

/** What a plugin's tool answered. A tool that failed is an error instead. */
export interface ClientPluginAnswer {
  readonly plugin: string
  readonly tool: string
  /** The project folder it ran in, or null when none is open. */
  readonly project: string | null
  readonly text: string
  /** Pictures it answered with, which are not passed on. */
  readonly images?: number
  /** The text was longer, and the end of it is not here. */
  readonly truncated?: true
}
