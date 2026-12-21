/**
 * Tests for a HarnessDesk plugin, against the host it ships into.
 *
 * `startKit` starts the real plugin host; `kit.load` installs a plugin by
 * path and starts it in a process of its own behind the permission gate; a
 * scripted agent calls its tools the way an adapter does; and the test answers
 * for the person, the programs and the agents the plugin talks to. Nothing
 * here needs a network, an account or an agent of the machine's.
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
export type { ProgramCall, ProgramReply, ProgramScript } from './programs.js'
