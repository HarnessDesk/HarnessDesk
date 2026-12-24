/**
 * Tests for a HarnessDesk plugin, against the host it ships into.
 *
 * `startKit` starts the real plugin host; `kit.load` installs a plugin by
 * path and starts it in a process of its own behind the permission gate; a
 * scripted agent calls its tools the way an adapter does; the test answers for
 * the person, the programs, the services and the agents the plugin talks to,
 * and presses the buttons and drives the page the plugin shows. Nothing here
 * needs a network, an account or an agent of the machine's.
 */
export { Kit, startKit, type ConsentScript, type KitConsent, type KitOptions, type LoadedPlugin } from './kit.js'
export {
  KitAgent,
  resultText,
  type AgentTape,
  type AskRecord,
  type AskScript,
  type AskTapeEntry,
  type Replay,
  type TapeExpectation,
  type TapeStep,
  type ToolCallRecord,
} from './agents.js'
export { Checkout, type CheckoutSpec } from './checkout.js'
export type { Pressed, PressOptions } from './commands.js'
export { KitPage, type DeskLook, type PageApp } from './page.js'
export type { ProgramCall, ProgramReply, ProgramScript } from './programs.js'
export type { SecretEntry } from './secrets.js'
export type { ServiceReply, ServiceRequest, ServiceScript } from './services.js'
