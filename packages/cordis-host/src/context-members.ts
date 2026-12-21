import type { HarnessContext } from './context.js'
import type { ProposedApis } from './proposals.js'

/**
 * The members of `ctx` every plugin gets, by name: what `harnessdesk plugin
 * inspect` lists as this desk's services.
 *
 * A list kept by hand would drift from `HarnessContext`, so the compiler holds
 * this one to it: a member added to the context and missing here, or named
 * here and gone from the context, fails the build. Proposals are not services
 * until they settle; they are listed by `proposals()`, with whether this desk
 * allows them.
 */
const SERVICES = {
  agents: true,
  android: true,
  browser: true,
  commands: true,
  computer: true,
  context: true,
  editor: true,
  effect: true,
  forge: true,
  fs: true,
  get: true,
  harness: true,
  hooks: true,
  http: true,
  ios: true,
  on: true,
  pictures: true,
  plugin: true,
  provide: true,
  servers: true,
  shell: true,
  team: true,
  tools: true,
  ui: true,
  workspace: true,
} as const satisfies Record<Exclude<keyof HarnessContext, keyof ProposedApis>, true>

/** The services every plugin's `ctx` offers on this desk, sorted. */
export const harnessServices = (): readonly string[] => Object.keys(SERVICES).sort()
