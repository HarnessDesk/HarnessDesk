import { PLUGIN_OS, type PluginOs, type PluginPermissions, type PluginRequirements } from '@harnessdesk/protocol'

import { whichOnPath } from './which.js'

/**
 * What a plugin needs of the computer it runs on, and whether a computer has it.
 *
 * A manifest says `requires: { os, programs }`: the systems the plugin runs
 * on, and the programs it runs through `ctx.shell` by name. The host checks
 * it when the plugin is installed (refused, with the reason), every time it
 * starts (the failed state, with the reason), and — through
 * `machineRequirementsProblem` — before a step of it is put on a machine.
 *
 * The host does the looking, on its own PATH. Nothing here is handed to the
 * plugin: a plugin that wants to know whether a program is present asks for
 * it in its manifest and is refused until it is.
 */

/** What a manifest may write for a system, and the system it means. */
const OS_NAMES: Readonly<Record<string, PluginOs>> = {
  macos: 'macos', darwin: 'macos',
  linux: 'linux',
  windows: 'windows', win32: 'windows',
}

const OS_WORDS: Readonly<Record<PluginOs, string>> = { macos: 'macOS', linux: 'Linux', windows: 'Windows' }

const fromPlatform = (platform: NodeJS.Platform | string): PluginOs | undefined => OS_NAMES[platform]

/** A program is named the way `ctx.shell` runs it: a bare command, never a path or a shell word. */
const PROGRAM = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/

/**
 * Reads a manifest's `requires`, or says why it does not read. Absent is no
 * requirement. A system is written `macos`, `linux` or `windows` (Node's
 * `darwin` and `win32` are taken too); a program is a bare command name.
 */
export const readRequirements = (value: unknown): { requires?: PluginRequirements; problem?: string } => {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) return { problem: 'requires must be an object such as { "programs": ["git"] }' }
  const raw = value as Record<string, unknown>
  const unknown = Object.keys(raw).filter((key) => key !== 'os' && key !== 'programs')
  if (unknown.length > 0) return { problem: `requires has no field ${JSON.stringify(unknown[0])}; it takes "os" and "programs"` }
  let os: PluginOs[] | undefined
  if (raw['os'] !== undefined) {
    if (!Array.isArray(raw['os']) || raw['os'].length === 0) return { problem: 'requires.os must be a list such as ["macos"]' }
    os = []
    for (const name of raw['os']) {
      const system = typeof name === 'string' ? OS_NAMES[name.toLowerCase()] : undefined
      if (!system) return { problem: `requires.os names ${JSON.stringify(name)}; write one of ${PLUGIN_OS.map((one) => `"${one}"`).join(', ')}` }
      if (!os.includes(system)) os.push(system)
    }
  }
  let programs: string[] | undefined
  if (raw['programs'] !== undefined) {
    if (!Array.isArray(raw['programs'])) return { problem: 'requires.programs must be a list of command names such as ["git"]' }
    programs = []
    for (const name of raw['programs']) {
      if (typeof name !== 'string' || !PROGRAM.test(name)) {
        return { problem: `requires.programs names ${JSON.stringify(name)}; write a command name such as "git", not a path` }
      }
      if (!programs.includes(name)) programs.push(name)
    }
  }
  const requires: PluginRequirements = { ...(os ? { os } : {}), ...(programs?.length ? { programs } : {}) }
  return Object.keys(requires).length > 0 ? { requires } : {}
}

/** The most programs, and the most variables, one grant names: past this a person is not reading a list. */
const MOST_NAMED = 32

/** A variable a program is given. */
export const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/

/**
 * Variables that decide what code any program runs, whichever it is: where
 * programs and libraries are found, and what is loaded first. A grant that
 * names programs cannot name these, since the names would then say nothing.
 */
const DECIDES_CODE = /^(?:PATH|PATHEXT|COMSPEC|SHELL|ENV|BASH_ENV|NODE_OPTIONS|LD_.*|DYLD_.*)$/i

/**
 * Reads a manifest's `permissions.shell`: `true` for any program, or
 * `{ "programs": [...], "env": [...] }` for the ones it names and the
 * variables it may set for them. One that does not read in full grants
 * nothing, and `problem` says why.
 */
export const readShellGrant = (value: unknown): { readonly shell: PluginPermissions['shell']; readonly problem?: string } => {
  if (typeof value !== 'object' || value === null) return { shell: value === true }
  const refused = (problem: string) => ({ shell: false, problem: `permissions.shell ${problem}` })
  const { programs, env = [], ...others } = value as Record<string, unknown>
  if (Array.isArray(value) || Object.keys(others).length > 0 || !Array.isArray(programs) || programs.length === 0 || !Array.isArray(env)) {
    return refused('must be true, or name programs as { "programs": ["ffmpeg"] }, with the variables it sets for them as "env"')
  }
  for (const name of programs) {
    if (typeof name !== 'string' || !PROGRAM.test(name)) return refused(`names ${JSON.stringify(name)}; write a command name such as "ffmpeg", not a path`)
  }
  for (const name of env) {
    if (typeof name !== 'string' || !VARIABLE.test(name)) return refused(`names ${JSON.stringify(name)}, which is not a variable`)
    if (DECIDES_CODE.test(name)) return refused(`cannot name ${name}: it decides what code a program runs, whichever program that is`)
  }
  const named = { programs: [...new Set(programs as string[])], env: [...new Set(env as string[])] }
  if (named.programs.length > MOST_NAMED || named.env.length > MOST_NAMED) return refused(`names at most ${MOST_NAMED} programs and as many variables`)
  return { shell: { programs: named.programs, ...(named.env.length > 0 ? { env: named.env } : {}) } }
}

/** The computer a requirement is checked against. Tests and a remote machine's report pass their own. */
export interface MachineFacts {
  readonly platform: NodeJS.Platform | string
  /** Whether a program is present. Absent, the host's own PATH is walked. */
  readonly hasProgram?: (name: string) => boolean
}

/** This computer: its platform, and its PATH as it is when asked. */
export const thisMachine = (): MachineFacts => ({ platform: process.platform })

/**
 * Why `machine` cannot run a plugin with these requirements, in words that
 * read on their own — "needs xcodebuild", "runs only on macOS" — or null
 * when it can. Every missing program is named, so one install fixes them all.
 */
export const machineRequirementsProblem = (requires: PluginRequirements | undefined, machine: MachineFacts = thisMachine()): string | null => {
  if (!requires) return null
  if (requires.os?.length) {
    const system = fromPlatform(machine.platform)
    if (!system || !requires.os.includes(system)) {
      return `runs only on ${requires.os.map((one) => OS_WORDS[one]).join(' or ')}`
    }
  }
  if (requires.programs?.length) {
    const has = machine.hasProgram ?? ((name: string) => whichOnPath(name, { platform: machine.platform as NodeJS.Platform }) !== null)
    const missing = requires.programs.filter((name) => !has(name))
    if (missing.length > 0) return `needs ${missing.join(', ')}, which ${missing.length === 1 ? 'is' : 'are'} not on this computer's PATH`
  }
  return null
}

/** Whether `machine` can run a plugin with these requirements: the check a Flow asks before it puts a step there. */
export const machineMeetsRequirements = (requires: PluginRequirements | undefined, machine?: MachineFacts): boolean =>
  machineRequirementsProblem(requires, machine) === null

/**
 * The sentence a plugin is refused with, at install or at start, when this
 * computer (or `machine`) cannot run it — "Release needs xcodebuild, which is
 * not on this computer's PATH." — or null when it can.
 */
export const requirementsRefusal = (name: string, requires: PluginRequirements | undefined, machine?: MachineFacts): string | null => {
  const problem = machineRequirementsProblem(requires, machine)
  return problem === null ? null : `${name} ${problem}.`
}
