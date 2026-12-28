import { basename } from 'node:path'

import {
  findOption, isSignInRefusal, phonePermissionValues, recommendedOptionValues, refuseOptionValue,
  type AccountStatus, type AgentRuntime, type ClientAgent, type ClientAgentDetail, type ClientAgentOption, type ClientAgentSignedIn,
  type ClientProject, type ConfigOption, type OptionValue, type RuntimeId,
} from '@harnessdesk/protocol'

import { readRuntimeAccount } from './account-reads.js'
import { projectHolding, realFolder } from './assistant-door.js'
import type { HostContext } from './methods/context.js'
import { runtimeMethods } from './methods/runtimes.js'
import { deskPhoneProjectRoots, phoneSessionValues, PhoneWorkRefusal } from './phone-work.js'
import { savedWorkspaceFolder } from './state.js'
import { assertAbsoluteCwd } from './workspace.js'

/**
 * The desk's agents and projects as another program sees them through the
 * client door, and the one change it may make: what new work on an agent
 * starts with.
 *
 * An assistant sets a model, an effort or a speed. It never sets what an agent
 * may do without asking, except to ask more: the same rule a phone is held to
 * (`phonePermissionValues`). A setting HarnessDesk cannot place is the
 * person's too, because nothing says it widens nothing.
 */

/** One slow agent must not hold up the list: what it has not said by then is unknown. */
const READ_MS = 5_000
/** The kinds of setting that say how well, how fast or how long an agent works, never what it may do. */
export const SETTABLE: ReadonlySet<string> = new Set(['model', 'thought_level', '_speed'])

const refused = (message: string): never => { throw Object.assign(new Error(message), { wireCode: 'refused' }) }

/** What a read said, or `otherwise` when it failed or took longer. The read itself is not stopped. */
export const within = <T>(read: () => T | Promise<T>, otherwise: T, ms = READ_MS): Promise<T> => new Promise(resolve => {
  const timer = setTimeout(() => resolve(otherwise), ms)
  void Promise.resolve().then(read).then(resolve, () => resolve(otherwise)).finally(() => clearTimeout(timer))
})

export const signedInOf = (status: AccountStatus | null): ClientAgentSignedIn => {
  if (!status) return 'unknown'
  if (status.accounts.length > 0) return 'yes'
  if (status.refusal) return 'no'
  if (status.unchecked) return 'unknown'
  return status.signInMethods.length > 0 ? 'no' : 'notNeeded'
}

/** A command by the name its caller has for it: an assistant's tool, or what a person types. */
export const called = (name: string, assistant: boolean): string => assistant ? name.replace(/[ -]/g, '_') : `harnessdesk ${name}`

/** Said when an agent stopped for want of a sign-in: which agent, and the step, which is the person's to take. */
export const signInFirst = (ctx: HostContext, runtime: AgentRuntime, then: string, assistant = ctx.assistant !== undefined): string => {
  const { name } = ctx.runtimes.infoOf(runtime).presentation
  const { noWindow } = ctx.assistants
  return !assistant ? `${name} is signed out. Sign in to it ${noWindow ? 'on that computer' : 'in HarnessDesk'}, then try again.`
    : `${name} is signed out. Ask the person to sign in to it ${noWindow ? 'on that computer.' : 'in HarnessDesk: agent_sign_in brings up the page.'} Then ${then}.`
}

/** The agent a program named. One the desk does not have is said with where the names are: a program types them. */
export const agentCalled = (ctx: HostContext, id: string, assistant = ctx.assistant !== undefined): AgentRuntime =>
  ctx.runtimes.get(id) ?? refused(`No agent called ${id} on this desk. ${called('agents', assistant)} lists the ones there are.`)

/** The saved choices new work on this agent starts with. Anything else in the file is not one. */
const savedDefaults = (ctx: HostContext, runtime: RuntimeId): Readonly<Record<string, OptionValue>> => {
  const all = ctx.state.state.preferences['draftValues']
  const mine = all && typeof all === 'object' && !Array.isArray(all) && Object.hasOwn(all, runtime) ? (all as Record<string, unknown>)[runtime] : null
  if (!mine || typeof mine !== 'object' || Array.isArray(mine)) return {}
  return Object.fromEntries(Object.entries(mine).filter((entry): entry is [string, OptionValue] => typeof entry[1] === 'string' || typeof entry[1] === 'boolean'))
}

async function agentOf(ctx: HostContext, runtime: AgentRuntime): Promise<ClientAgent> {
  const info = ctx.runtimes.infoOf(runtime)
  const health = runtime.health()
  const available = health.state !== 'unavailable'
  const [account, limits, models] = await Promise.all([
    available && info.capabilities.account ? within<AccountStatus | null>(() => readRuntimeAccount(runtime, true), null) : null,
    available && ctx.runtimes.metered().some(one => one.info.id === info.id) ? within(() => ctx.usage().limitsFor(runtime), null) : null,
    available ? within(() => runtime.listModels(), []) : [],
  ])
  const saved = savedDefaults(ctx, info.id)['model']
  return {
    id: info.id,
    name: info.presentation.name,
    state: health.state,
    ...(health.state === 'unavailable' ? { problem: [health.message, health.remediation].filter(Boolean).join(' ') } : {}),
    signedIn: signedInOf(account),
    plan: limits?.planLabel ?? limits?.planType ?? null,
    usage: (limits?.windows ?? []).map(({ label, usedPercent, resetsAt }) => ({ label, usedPercent, resetsAt })),
    model: typeof saved === 'string' ? saved : models.find(model => model.isDefault)?.id ?? null,
  }
}

export const clientAgents = (ctx: HostContext): Promise<readonly ClientAgent[]> =>
  Promise.all(ctx.runtimes.all().map(runtime => agentOf(ctx, runtime)))

/** Why an assistant cannot set this, or null when it can. */
export function refuseAssistantOption(options: readonly ConfigOption[], option: ConfigOption, value: OptionValue): string | null {
  const why = refuseOptionValue(option, value)
  if (why !== null || value === option.currentValue) return why
  if (option.category === '_permissions') {
    return typeof value === 'string' && phonePermissionValues(options, option)?.includes(value) ? null
      : 'This decides what the agent may do without asking. An assistant can only make it more careful; the person changes the rest in HarnessDesk.'
  }
  if (!SETTABLE.has(option.category ?? '')) return 'HarnessDesk leaves this setting to the person.'
  if (option.type === 'select' && option.choices.find(choice => choice.value === value)?.risk) return 'This lets the agent do more, so the person chooses it in HarnessDesk.'
  if (option.confirm && value !== false) return 'HarnessDesk asks the person before this changes. They can change it there.'
  return null
}

const optionOf = (options: readonly ConfigOption[], option: ConfigOption): ClientAgentOption => {
  const shown = {
    id: option.id, label: option.label, value: option.currentValue, type: option.type,
    ...(option.description ? { description: option.description } : {}), ...(option.category ? { category: option.category } : {}),
  }
  if (option.type === 'boolean') {
    const why = refuseAssistantOption(options, option, !option.currentValue)
    return { ...shown, ...(why ? { refused: why } : {}) }
  }
  const choices = option.choices.map(choice => {
    const why = refuseAssistantOption(options, option, choice.value)
    return { value: choice.value, label: choice.label, ...(choice.description ? { description: choice.description } : {}), ...(why ? { refused: why } : {}) }
  })
  // With nothing else to pick, the reason is the setting's and is said once.
  const others = choices.filter(choice => choice.value !== option.currentValue)
  const why = others.length > 0 && others.every(choice => choice.refused === others[0]!.refused) ? others[0]!.refused : undefined
  return { ...shown, ...(why ? { refused: why, choices: choices.map(({ refused: _, ...choice }) => choice) } : { choices }) }
}

/**
 * The switches a task keeps on because the agent's settings show them on: how
 * well and how fast it works, and nothing about what it may do. One of a kind
 * nobody can place is not among them.
 */
export const switchesKept = (options: readonly ConfigOption[]): ReadonlySet<string> => new Set(options.filter(option =>
  option.type === 'boolean' && option.currentValue &&
  (SETTABLE.has(option.category ?? '') || !option.category && ['thinking', 'fast'].includes(option.id))).map(option => option.id))

/** Whether any control stands on a choice that lets the agent do more than it ordinarily may. */
export const standsWide = (options: readonly ConfigOption[]): boolean => options.some(option => option.type === 'boolean'
  ? option.category === '_permissions' && option.currentValue
  : option.choices.some(choice => choice.value === option.currentValue && choice.risk !== undefined))

/** Whether the agent has this choice to give: a model can lack a control, or turn it or one of its choices off. */
const takes = (options: readonly ConfigOption[], id: string, value: OptionValue): boolean => {
  const option = findOption(options, id)
  return option !== undefined && !option.disabled && (option.type === 'boolean' || option.choices.some(choice => choice.value === value && !choice.disabled))
}

/**
 * Whether what the agent may do grew on any one control, whatever the others
 * stand on. A control that could not hold the person's saved choice before is
 * compared with that choice, which a model that has it goes back to. `asked` is
 * the control being set, whose own value `refuseAssistantOption` judged against
 * what it stood on, so only that choice is left to compare. A permission that
 * moved to a value nobody ranks is not known to be as careful, so it counts.
 */
const widened = (before: readonly ConfigOption[], after: readonly ConfigOption[], asked: string, stored: Readonly<Record<string, OptionValue>>): boolean => after.some(option => {
  const saved = stored[option.id]
  const waiting = saved !== undefined && !takes(before, option.id, saved)
  if (option.id === asked && !waiting) return false
  return grew(option, waiting ? saved : findOption(before, option.id)?.currentValue)
})

/** Whether a control lets the agent do more than it did standing on `was`. */
export const grew = (option: ConfigOption, was: OptionValue | undefined): boolean => {
  if (option.currentValue === was) return false
  if (option.type === 'boolean') return option.category === '_permissions' && option.currentValue
  if (option.choices.some(choice => choice.value === option.currentValue && choice.risk !== undefined)) return true
  if (option.category !== '_permissions' || was === undefined) return false
  const order = option.carefulOrder ?? []
  const [from, to] = [order.indexOf(String(was)), order.indexOf(option.currentValue)]
  return from < 0 || to < 0 || to > from
}

const modelFirst = (values: Readonly<Record<string, OptionValue>>, options: readonly ConfigOption[]): Record<string, OptionValue> => {
  const model = (id: string) => findOption(options, id)?.category === 'model'
  const entries = Object.entries(values)
  return Object.fromEntries([...entries.filter(([id]) => model(id)), ...entries.filter(([id]) => !model(id))])
}

/** The values the agent's own answer agrees with. One that declares nothing has refused nothing. */
const agreed = (values: Readonly<Record<string, OptionValue>>, options: readonly ConfigOption[]): Record<string, OptionValue> =>
  options.length === 0 ? { ...values } : Object.fromEntries(Object.entries(values).filter(([id, value]) =>
    findOption(options, id)?.currentValue === value && takes(options, id, value)))

/** The folder a program named, as its real path. Only one in an open project is read: reading a project's settings is not opening it. */
async function folderAsked(ctx: HostContext, path: string): Promise<string> {
  const folder = await realFolder(path)
  const projects = ctx.assistant?.projects() ?? ctx.state.state.workspaces.map(workspace => savedWorkspaceFolder(workspace) ?? workspace.path)
  return folder && projectHolding(folder, projects) ? folder
    : refused(`That folder is not in a project open in HarnessDesk. ${called('projects', ctx.assistant !== undefined)} lists the ones that are.`)
}

/** Where an agent's settings are read when no folder is named: the first project open, for an assistant the first it can work in. */
async function usualFolder(ctx: HostContext): Promise<string | undefined> {
  const roots = deskPhoneProjectRoots(ctx.state), reached = ctx.assistant?.projects()
  if (!reached) return roots[0]
  for (const root of roots) {
    const opened = ctx.state.state.workspaces.find(workspace => workspace.path === root)
    const saved = (opened && savedWorkspaceFolder(opened)) ?? root
    // Read where the project was opened, never where a link of that name leads now.
    const folder = reached.includes(saved) ? await realFolder(saved) : null
    if (folder && projectHolding(folder, reached)) return folder
  }
  return undefined
}

const defaultsReader = (ctx: HostContext, runtime: RuntimeId, cwd: string | undefined) => {
  return async (values: Readonly<Record<string, OptionValue>>): Promise<readonly ConfigOption[]> => runtimeMethods['runtime/sessionDefaults'](ctx, {
    runtime, ...(cwd ? { cwd } : {}), ...(Object.keys(values).length > 0 ? { values } : {}),
  })
}

/** A read of an agent's settings that failed, said as the sign-in it wanted when that is why. */
const unread = (ctx: HostContext, runtime: AgentRuntime) => (error: unknown): never => {
  if (isSignInRefusal(error)) return refused(signInFirst(ctx, runtime, 'call again'))
  throw error
}

/** What new work starts with now: the saved choices the agent still takes, and the controls as they then read. */
async function starting(ctx: HostContext, runtime: AgentRuntime, cwd: string | undefined) {
  await ctx.runtimes.ensureStarted(runtime)
  const read = defaultsReader(ctx, runtime.info.id, cwd)
  const declared = await read({}).catch(unread(ctx, runtime))
  const stored = savedDefaults(ctx, runtime.info.id)
  const saved = modelFirst(stored, declared)
  // What the person let this agent do. A model without the control, or with it turned off, says nothing about it, and the choice is kept for the ones that have it.
  const permission = (options: readonly ConfigOption[], id: string) =>
    [options, declared].map(one => findOption(one, id)).find(Boolean)?.category === '_permissions' || !findOption(declared, id)
  const kept = (values: Readonly<Record<string, OptionValue>>, options: readonly ConfigOption[], before: readonly ConfigOption[] = declared) => ({
    ...Object.fromEntries(Object.entries(stored).filter(([id, value]) => !takes(options, id, value) && permission(before, id))), ...agreed(values, options),
  })
  if (Object.keys(saved).length === 0) return { read, stored, kept, values: saved, options: declared, whole: true }
  // A saved choice the agent no longer takes must not hide the rest, and least of all what it may do.
  const careful = Object.fromEntries(Object.entries(saved).filter(([id]) => findOption(declared, id)?.category === '_permissions'))
  const options = await read(saved).catch(() => null) ?? await read(careful).catch(() => null)
  const held = options !== null && Object.entries(careful).every(([id, value]) => !takes(options, id, value) || findOption(options, id)!.currentValue === value)
  return { read, stored, kept, values: kept(saved, options ?? declared), options: options ?? declared, whole: held }
}

/** One change at a time for each agent, so two never start from the same saved choices. */
const changing = new WeakMap<object, Map<RuntimeId, Promise<unknown>>>()
function inTurn<T>(ctx: HostContext, runtime: RuntimeId, work: () => Promise<T>): Promise<T> {
  const mine = changing.get(ctx.state) ?? new Map<RuntimeId, Promise<unknown>>()
  changing.set(ctx.state, mine)
  const next = (mine.get(runtime) ?? Promise.resolve()).then(work, work)
  mine.set(runtime, next.catch(() => {}))
  return next
}

/** The settings as they are answered, with where they were read and what stands in the way of a task there. */
async function detail(ctx: HostContext, runtime: AgentRuntime, options: readonly ConfigOption[], cwd: string | undefined): Promise<ClientAgentDetail> {
  const startRefused = await savedRefusal(ctx, runtime.info.id, cwd)
  return { ...await agentOf(ctx, runtime), options: options.map(option => optionOf(options, option)), folder: cwd ?? null, ...(startRefused ? { startRefused } : {}) }
}

/** Why a task would refuse the saved choices, worked out the way a start does. A read that fails is not a refusal. */
const savedRefusal = async (ctx: HostContext, runtime: RuntimeId, cwd: string | undefined): Promise<string | null> => {
  const all = ctx.state.state.preferences['draftValues']
  if (!all || typeof all !== 'object' || !Object.hasOwn(all, runtime)) return null
  try {
    await phoneSessionValues(runtime, cwd, ctx.state.state.preferences, async query => runtimeMethods['runtime/sessionDefaults'](ctx, query), {}, true)
    return null
  } catch (error) { return error instanceof PhoneWorkRefusal ? error.message : null }
}

export async function clientAgent(ctx: HostContext, params: { readonly runtime: RuntimeId; readonly cwd?: string }): Promise<ClientAgentDetail> {
  assertAbsoluteCwd(params)
  const runtime = agentCalled(ctx, params.runtime)
  const cwd = params.cwd === undefined ? await usualFolder(ctx) : await folderAsked(ctx, params.cwd)
  if (runtime.health().state === 'unavailable') return { ...await agentOf(ctx, runtime), options: [], folder: null }
  const { options } = await starting(ctx, runtime, cwd)
  return detail(ctx, runtime, options, cwd)
}

/**
 * Changes what new work on an agent starts with, all of it or none. Each value
 * is put to the agent before it is kept, so what is saved is what the agent
 * answered it would use.
 */
export function setClientAgent(ctx: HostContext, params: { readonly runtime: RuntimeId; readonly set: Readonly<Record<string, OptionValue>> }): Promise<ClientAgentDetail> {
  const runtime = agentCalled(ctx, params.runtime)
  return inTurn(ctx, runtime.info.id, () => changeAgent(ctx, runtime, params))
}

async function changeAgent(ctx: HostContext, runtime: AgentRuntime, params: { readonly set: Readonly<Record<string, OptionValue>> }): Promise<ClientAgentDetail> {
  const id = runtime.info.id
  const name = ctx.runtimes.infoOf(runtime).presentation.name
  const folder = await usualFolder(ctx)
  const { read, stored, kept, whole, ...now } = await starting(ctx, runtime, folder)
  if (!whole) return refused(`${name} no longer takes what the person saved for what it may do. They look at its settings in HarnessDesk first.`)
  let { values, options } = now
  for (const [optionId, asked] of Object.entries(modelFirst(params.set, options))) {
    const option = findOption(options, optionId)
    if (!option) return refused(`${name} has no setting called ${optionId}.`)
    // A program that writes a command line can only spell a switch.
    const value = option.type === 'boolean' && (asked === 'true' || asked === 'false') ? asked === 'true' : asked
    const why = refuseAssistantOption(options, option, value)
    if (why !== null) return refused(`${option.label}: ${why}`)
    let wanted = modelFirst({ ...values, [optionId]: value }, options)
    let next = await read(wanted)
    // What the agent recommends for this model stands in where nothing is saved, as it does in the app.
    const profiled = next.some(one => one.category === '_profile' && Boolean(wanted[one.id]) && !one.disabled)
    const recommended = Object.fromEntries(Object.entries(recommendedOptionValues(next)).filter(([one]) =>
      !Object.hasOwn(wanted, one) && !(profiled && findOption(next, one)?.category === 'model')))
    if (Object.keys(recommended).length > 0) next = await read(modelFirst({ ...recommended, ...wanted }, next))
    if (next.length > 0 && findOption(next, optionId)?.currentValue !== value) return refused(`${name} did not take that value for ${option.label}.`)
    if (widened(options, next, option.id, stored)) return refused(`${option.label}: changing it would also let the agent do more, so the person changes it in HarnessDesk.`)
    values = kept(wanted, next, options)
    options = next
  }
  // The person's own choice, made while the agent was asked, is the newer one.
  if (JSON.stringify(savedDefaults(ctx, id)) !== JSON.stringify(stored)) return refused(`The person has just changed ${name}’s settings in HarnessDesk. Read them again first.`)
  ctx.assistant?.stillAllowed()
  const all = ctx.state.state.preferences['draftValues']
  await ctx.state.setPreferences({ draftValues: { ...(all && typeof all === 'object' && !Array.isArray(all) ? all : {}), [id]: values } })
  ctx.push({ method: 'runtime/defaultsChanged', params: { runtime: id, values } })
  return detail(ctx, runtime, options, folder)
}

export function clientProjects(ctx: HostContext): readonly ClientProject[] {
  const offered = new Set(deskPhoneProjectRoots(ctx.state))
  // An assistant is told of the ones it can work in: a home folder opened as a project is not one of them.
  const reached = ctx.assistant && new Set(ctx.assistant.projects())
  return ctx.state.state.workspaces.filter(workspace => reached ? reached.has(savedWorkspaceFolder(workspace) ?? workspace.path) : offered.has(workspace.path))
    .map(({ path, name, lastOpenedAt }) => ({ path, name: name || basename(path), lastOpenedAt }))
    .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
}
